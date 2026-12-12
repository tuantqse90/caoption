import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { resolve } from "node:path";

import type { MeshWallet, NetworkInput } from "@meshsdk/core";

import { deployProtocol } from "../deploy.js";
import {
  createProvider,
  createWallet,
  defaultParams,
  type DeploymentFile,
  loadDeployment,
  lovelaceAt,
  type NodeProvider,
  PACKAGE_DIR,
  protocolFeeFromEnv,
  resolveNetwork,
  saveDeployment,
  signSubmitWait,
  type TickEnv,
  topupOnDevnet,
  treasuryOf,
} from "../node.js";
import { keyPairFrom } from "../oracle/sign.js";
import { BinanceSource, FEEDS, Oracle, type PriceSource, SimSource } from "../oracle/source.js";
import { Tick } from "../protocol/tick.js";
import { createApi } from "./api.js";
import { Bots, PERSONAS } from "./bots.js";
import { NO_LIMITS, PUBLIC_LIMITS } from "./limits.js";
import { type PayoutSchedule, scheduleFromEnv } from "./payout.js";
import { type Duration, PRICE_HISTORY_SECONDS, Service } from "./service.js";
import { createSetupApi, Setup } from "./setup.js";

// Starting the operator service: connect, make sure an instance is deployed
// (a devnet gets one on first start), then serve the API and keep the market.

const TUSD = 1_000_000n;

/**
 * The option lengths, and how long before a round ends buying into it closes.
 * A trade has to be in a block before its round ends, and blocks do not come
 * evenly: about 20 s apart on average, but one wait in eight is over 45 s and
 * one in sixty over 90 s. So buying closes 90 s ahead, not 45.
 */
export const DEFAULT_DURATIONS: Duration[] = [
  { seconds: 180, cutoff: 90 },
  { seconds: 300, cutoff: 90 },
  { seconds: 900, cutoff: 120 },
];

const EXPLORERS: Record<string, string | null> = {
  devnet: null,
  preprod: "https://preprod.cardanoscan.io/transaction/",
  preview: "https://preview.cardanoscan.io/transaction/",
  mainnet: "https://cardanoscan.io/transaction/",
};

/** `TICK_DURATIONS="60:15,180:45"`: seconds and cutoff of each duration. */
export function parseDurations(text: string | undefined): Duration[] {
  if (!text?.trim()) return DEFAULT_DURATIONS;
  const parsed = text.split(",").map((part) => {
    const [seconds, cutoff] = part.split(":").map((n) => Number(n.trim()));
    return { seconds: seconds ?? NaN, cutoff: cutoff ?? NaN };
  });
  const ok = parsed.every(
    (d) => Number.isInteger(d.seconds) && Number.isInteger(d.cutoff) && d.cutoff > 0 && d.seconds > d.cutoff,
  );
  if (!ok) throw new Error("TICK_DURATIONS is a list like 180:45,300:60");
  return parsed;
}

/** Mint tUSD from the faucet and put it in the vault as the first liquidity. */
export async function seedVault(input: {
  tick: Tick;
  provider: NodeProvider;
  wallet: MeshWallet;
  amount: bigint;
  log?: (line: string) => void;
}): Promise<void> {
  const { tick, provider, wallet } = input;
  const address = await wallet.getChangeAddress();
  const limit = 10_000n * TUSD;
  for (let minted = 0n; minted < input.amount; minted += limit) {
    const part = input.amount - minted < limit ? input.amount - minted : limit;
    await signSubmitWait(provider, await tick.faucet({ payer: wallet, to: address, amount: part }), address);
  }
  const deposit = await tick.vaultDeposit({ payer: wallet, amount: input.amount });
  const txHash = await signSubmitWait(provider, deposit, address);
  input.log?.(`Vault seeded with ${input.amount / TUSD} tUSD in ${txHash}`);
}

export type Connection = {
  env: TickEnv;
  provider: NodeProvider;
  wallet: MeshWallet;
  network: NetworkInput;
};

export async function connect(env: TickEnv): Promise<Connection> {
  const provider = createProvider(env.provider);
  const wallet = await createWallet(env, provider);
  const network = await resolveNetwork(env, provider);
  return { env, provider, wallet, network };
}

/** On a devnet: fund the operator from the faucet when it is short. */
export async function fundOperatorOnDevnet(connection: Connection): Promise<void> {
  const { provider, wallet } = connection;
  const address = await wallet.getChangeAddress();
  const lovelace = (await provider.fetchAddressUTxOs(address)).reduce(
    (sum, u) => sum + BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? 0),
    0n,
  );
  if (lovelace >= 2_000_000_000n) return;
  // A small UTxO to serve as collateral, then funds to work with.
  if (!(await topupOnDevnet(provider, address, "10"))) return;
  for (let i = 0; i < 3; i++) await topupOnDevnet(provider, address, "5000");
  for (let i = 0; i < 60; i++) {
    if ((await provider.fetchAddressUTxOs(address)).length >= 4) return;
    await new Promise((r) => setTimeout(r, 1000));
  }
}

/** How long a devnet that has just been started may take to answer. */
const DEVNET_START_MS = 180_000;

/**
 * Connect to a local devnet and fund the operator. A devnet publishes its
 * address before its node, indexer and faucet answer, so a service started
 * right after it waits instead of failing on the first refused request.
 */
async function connectToDevnet(env: TickEnv, log: (line: string) => void): Promise<Connection> {
  const deadline = Date.now() + DEVNET_START_MS;
  for (let told = false; ; ) {
    try {
      const connection = await connect(env);
      await fundOperatorOnDevnet(connection);
      return connection;
    } catch (error) {
      if (Date.now() > deadline) {
        throw new Error(
          `The devnet does not answer (${error instanceof Error ? error.message : String(error)}). ` +
            "Is it running?  just -f devnet/Justfile dev",
        );
      }
      if (!told) log("Waiting for the devnet to come up ...");
      told = true;
      await new Promise((r) => setTimeout(r, 3_000));
    }
  }
}

/** Is the recorded deployment on this chain? A devnet forgets it on restart. */
async function isLive(connection: Connection, file: DeploymentFile): Promise<boolean> {
  try {
    const tick = new Tick({ provider: connection.provider, network: connection.network, deployment: file });
    await tick.fetchSettings();
    await tick.fetchVault();
    return true;
  } catch {
    return false;
  }
}

/** Deploy a new instance, seed its vault and record it. */
export async function deploy(
  connection: Connection,
  options: { liquidity: bigint; applyDelay?: number; log?: (line: string) => void },
): Promise<{ file: DeploymentFile; path: string }> {
  const { env, provider, wallet, network } = connection;
  const oracle = keyPairFrom(env.oracleKey);
  const file = await deployProtocol({
    provider,
    network,
    networkName: env.networkName,
    wallet,
    params: {
      ...defaultParams(oracle.publicKey, env.networkName, treasuryOf(await wallet.getChangeAddress())),
      protocolFeeBps: protocolFeeFromEnv(),
    },
    applyDelay: options.applyDelay,
    log: options.log,
  });
  const path = saveDeployment(file);
  if (options.liquidity > 0n) {
    const tick = new Tick({ provider, network, deployment: file });
    await tick.loadReferenceScripts();
    await seedVault({ tick, provider, wallet, amount: options.liquidity, log: options.log });
  }
  return { file, path };
}

/** What deploying an instance needs in the operator wallet, with room for fees. */
const DEPLOY_LOVELACE = 150_000_000n;
const FAUCET_URL = "https://docs.cardano.org/cardano-testnets/tools/faucet";

/** On a public network: wait until the operator wallet can pay for a deployment. */
async function waitForFunds(
  connection: Connection,
  log: (line: string) => void,
  onHeld: (lovelace: bigint) => void = () => {},
): Promise<void> {
  const address = await connection.wallet.getChangeAddress();
  let told = 0;
  for (;;) {
    const held = await lovelaceAt(connection.provider, address).catch(() => 0n);
    onHeld(held);
    if (held >= DEPLOY_LOVELACE) {
      if (told > 0) log(`${held / 1_000_000n} ADA arrived.`);
      return;
    }
    if (Date.now() - told > 60_000) {
      told = Date.now();
      log(`The operator wallet holds ${held / 1_000_000n} ADA and needs ${DEPLOY_LOVELACE / 1_000_000n} to deploy.`);
      log(`Send test ADA (${connection.env.networkName}) to:`);
      log(`  ${address}`);
      log(`from the faucet: ${FAUCET_URL}`);
      log("Waiting for it to arrive ...");
    }
    await new Promise((r) => setTimeout(r, 10_000));
  }
}

async function choosePriceSource(name: string, log: (line: string) => void): Promise<PriceSource> {
  const wanted = (process.env.PRICE_SOURCE ?? "").trim().toLowerCase();
  if (wanted === "sim") return new SimSource(FEEDS);
  const live = new BinanceSource(FEEDS);
  if (wanted === "binance") return live;
  // Not chosen: live prices when they can be reached, else the simulation on
  // a devnet. A public network never runs on simulated prices by accident.
  try {
    if ((await live.poll()).size === FEEDS.length) return live;
  } catch {
    // unreachable
  }
  if (name !== "devnet") throw new Error("The price source is unreachable. Set PRICE_SOURCE=sim to simulate.");
  log("Live prices are unreachable: using simulated prices.");
  return new SimSource(FEEDS);
}

/** The API's port: `API_PORT`, else 8787. */
const apiPort = (): number => Number(process.env.API_PORT || 8787);

/**
 * Listen on the API's interface. This machine only, unless told otherwise:
 * the faucet spends the operator's funds. A hosted service sets
 * API_HOST=0.0.0.0. Returns the port taken and the address clients on this
 * machine use: the IPv4 loopback by number, since `localhost` may resolve to
 * ::1 first.
 */
async function listen(server: Server, port: number): Promise<{ url: string; port: number }> {
  const host = (process.env.API_HOST ?? "").trim() || "127.0.0.1";
  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(port, host, () => done());
  });
  const address = server.address();
  const actual = typeof address === "object" && address !== null ? address.port : port;
  return { url: `http://${host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host}:${actual}`, port: actual };
}

/** Write (or with null values, blank) keys in the project's shared ../.env. */
export function publishEnv(values: Record<string, string>): void {
  const path = resolve(PACKAGE_DIR, "..", ".env");
  const lines = existsSync(path) ? readFileSync(path, "utf-8").split("\n") : [];
  const pending = new Set(Object.keys(values));
  const out = lines.map((line) => {
    const key = /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(line)?.[1];
    if (key !== undefined && pending.has(key)) {
      pending.delete(key);
      return `${key}=${values[key]}`;
    }
    return line;
  });
  for (const key of pending) out.push(`${key}=${values[key]}`);
  const text = out.join("\n").replace(/\n+$/, "");
  writeFileSync(path, text.length > 0 ? `${text}\n` : "");
}

/** The house bots a service runs. Left out, or a count of 0 and no target: none. */
export type BotsConfig = {
  /** How many of the traders run. */
  count: number;
  /** One trade about this often, all bots together. */
  everyMs: number;
  /** The liquidity bot deposits until the vault holds this much; 0: no liquidity bot. */
  vaultTarget: bigint;
  /** The bots stand still while the operator holds less ADA than this. */
  minOperatorLovelace: bigint;
};

/**
 * The bots asked for in the environment: `BOTS` (how many trade, up to
 * eight), `BOTS_EVERY_SECONDS` (one trade about this often, default 180),
 * `BOTS_VAULT_TARGET` (tUSD the liquidity bot fills the vault to) and
 * `BOTS_MIN_OPERATOR_ADA` (default 1500). Nothing set: no bots.
 */
export function botsFromEnv(env: NodeJS.ProcessEnv = process.env): BotsConfig | undefined {
  const number = (key: string, fallback: number): number => {
    const text = (env[key] ?? "").trim();
    if (text === "") return fallback;
    const value = Number(text);
    if (!Number.isFinite(value) || value < 0) throw new Error(`${key} is a number, 0 or more`);
    return value;
  };
  const count = Math.min(PERSONAS.length, Math.floor(number("BOTS", 0)));
  const vaultTarget = BigInt(Math.floor(number("BOTS_VAULT_TARGET", 0))) * TUSD;
  if (count === 0 && vaultTarget === 0n) return undefined;
  return {
    count,
    everyMs: Math.max(5, number("BOTS_EVERY_SECONDS", 180)) * 1000,
    vaultTarget,
    minOperatorLovelace: BigInt(Math.floor(number("BOTS_MIN_OPERATOR_ADA", 1_500))) * 1_000_000n,
  };
}

export type Running = {
  service: Service;
  oracle: Oracle;
  server: Server;
  url: string;
  stop: () => Promise<void>;
};

export type ServeOptions = {
  port?: number;
  log?: (line: string) => void;
  /** Write API_URL / API_PORT to the shared ../.env while running. */
  publish?: boolean;
  durations?: Duration[];
  priceSource?: PriceSource;
  /**
   * On a public network with no instance under this operator's oracle key:
   * deploy one (after waiting for the operator wallet to be funded) instead
   * of failing.
   */
  autoDeploy?: boolean;
  /** The house bots to run. Left out: none. */
  bots?: BotsConfig;
  /** What a win pays, by volume. Left out: from the environment, else the default. */
  payout?: PayoutSchedule;
  /**
   * How long after its expiry a position still open is closed on its own,
   * without the vault. 0 closes every position that way. Left out: 15 s on a
   * devnet, 90 s on a public network.
   */
  directAfterMs?: number;
  /**
   * The keeper collects the protocol's fees when the vault holds this much of
   * them (tUSD units). Left out: `COLLECT_FEES_AT` (whole tUSD), else 100.
   */
  collectAt?: bigint;
};

/** `COLLECT_FEES_AT`: whole tUSD of fees worth a collecting transaction; 0 is never. */
export function collectAtFromEnv(env: NodeJS.ProcessEnv = process.env): bigint {
  const text = (env.COLLECT_FEES_AT ?? "").trim();
  if (text === "") return 100n * TUSD;
  if (!/^[0-9]{1,12}$/.test(text)) throw new Error("COLLECT_FEES_AT is a whole number of tUSD");
  return BigInt(text) * TUSD;
}

/** Start the service on a deployed instance: API, price feed and keeper. */
export async function startService(
  connection: Connection,
  file: DeploymentFile,
  options: ServeOptions = {},
  /** Runs when the API is ready to listen, right before it does: whatever held its port lets go here. */
  beforeListen: () => Promise<void> = async () => {},
): Promise<Running> {
  const { env } = connection;
  const log = options.log ?? (() => {});
  const devnet = env.networkName === "devnet";
  const tick = new Tick({ provider: connection.provider, network: connection.network, deployment: file });
  const oracleKey = keyPairFrom(env.oracleKey);
  const params = await tick.fetchParams();
  if (params.oracle !== oracleKey.publicKey) {
    throw new Error("ORACLE_KEY is not the oracle key this instance was deployed with.");
  }
  const source = options.priceSource ?? (await choosePriceSource(env.networkName, log));
  const oracle = new Oracle(source, oracleKey.secretKey, FEEDS);

  const service = await Service.create({
    tick,
    provider: connection.provider,
    wallet: connection.wallet,
    oracle,
    oracleKey,
    networkName: env.networkName,
    durations: options.durations ?? parseDurations(process.env.TICK_DURATIONS),
    // Five minutes on a public network: a wait of 100 s for a block happens
    // about once in a hundred, and a settlement that runs out takes with it
    // every trade built on it. A trade itself lives as long as its quote may.
    ttlMs: devnet ? 20_000 : 300_000,
    blockTimeMs: devnet ? 2_000 : 20_000,
    quoteHoldMs: 20_000,
    graceMs: devnet ? 5_000 : 40_000,
    patient: !devnet,
    cacheMs: devnet ? 0 : 4_000,
    scanMs: devnet ? 15_000 : 60_000,
    // A settlement lands in the block after the expiry, or the one after. One
    // that has not, a few blocks on, is not waited for: the position is closed
    // without the vault. A settlement known to have missed is not waited for
    // at all.
    directAfterMs: options.directAfterMs ?? (devnet ? 15_000 : 90_000),
    collectAt: options.collectAt ?? collectAtFromEnv(),
    takeInAfterMs: devnet ? 3_000 : 60_000,
    lateAfterMs: devnet ? 30_000 : 180_000,
    faucet: {
      tusd: 1_000n * TUSD,
      ada: devnet ? [] : [10_000_000n, 5_000_000n],
      everyMs: devnet ? 5_000 : 600_000,
    },
    limits: devnet ? NO_LIMITS : PUBLIC_LIMITS,
    payout: options.payout ?? scheduleFromEnv(),
    explorer: EXPLORERS[env.networkName] ?? null,
    launchedAt: Date.parse(file.deployedAt),
    statePath: resolve(
      PACKAGE_DIR,
      ".tick",
      `history-${env.networkName}-${tick.scripts.market.hash.slice(0, 8)}.json`,
    ),
    log,
  });

  oracle.start(devnet ? 1_000 : 1_500, (error) => log(`Price source: ${String(error)}`));
  // The chart can be dragged back through six hours; a service that has just
  // started fills them in from the source, where the source keeps a history.
  void oracle.backfill(PRICE_HISTORY_SECONDS).then((count) => {
    if (count > 0) log(`Price history: ${count} past prices from ${source.label}, for the chart.`);
  });
  let keeping = false;
  const keeper = setInterval(
    () => {
      if (keeping) return;
      keeping = true;
      service
        .keep()
        .catch((error) => log(`Keeper: ${error instanceof Error ? error.message : String(error)}`))
        .finally(() => (keeping = false));
    },
    devnet ? 1_000 : 5_000,
  );

  // The house bots, when asked for: players like any other, marked as bots.
  let botsTimer: ReturnType<typeof setInterval> | undefined;
  if (options.bots !== undefined) {
    const bots = new Bots({
      host: service,
      // Their keys come from the oracle's secret, hashed: the same bots after
      // every restart, and no further secret to keep.
      seed: env.oracleKey,
      networkId: env.networkId,
      ...options.bots,
      waitMs: devnet ? 4_000 : 45_000,
      log,
    });
    const profiles = bots.profiles();
    service.social.setBots(profiles);
    botsTimer = setInterval(
      () => void bots.step().catch((error) => log(`Bots: ${error instanceof Error ? error.message : String(error)}`)),
      devnet ? 1_000 : 5_000,
    );
    log(`House bots: ${profiles.map((p) => p.name).join(", ")}`);
  }

  // TRUST_PROXY=1: the service sits behind a reverse proxy or a tunnel, and the
  // caller's address is the one the proxy reports.
  const server = createApi(service, log, { trustProxy: (process.env.TRUST_PROXY ?? "").trim() === "1" });
  await beforeListen();
  const { url, port: actual } = await listen(server, options.port ?? apiPort());
  if (options.publish) publishEnv({ API_URL: url, API_PORT: String(actual) });
  log(`CAOPTION operator service on ${url} (${env.networkName}, prices: ${source.label})`);
  log(`  market  ${tick.scripts.market.address}`);
  log(`  account ${tick.scripts.account.address}`);

  return {
    service,
    oracle,
    server,
    url,
    stop: async () => {
      clearInterval(keeper);
      clearInterval(botsTimer);
      oracle.stop();
      if (options.publish) publishEnv({ API_URL: "", API_PORT: "" });
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    },
  };
}

/**
 * Start the service from the environment. It serves the recorded instance
 * when that instance is on chain and its oracle key is this operator's. A
 * devnet otherwise gets an instance deployed (on first start, and again after
 * the devnet was reset); so does a public network with `autoDeploy`, as an
 * instance of your own next to the project's record.
 */
export async function serve(env: TickEnv, options: ServeOptions = {}): Promise<Running> {
  const log = options.log ?? (() => {});
  const devnet = env.networkName === "devnet";
  const connection = devnet ? await connectToDevnet(env, log) : await connect(env);

  const oracle = keyPairFrom(env.oracleKey).publicKey;
  let file = loadDeployment(env.networkName);
  let why = "";
  if (file === null) why = "No instance is recorded for this network.";
  else if (file.oracle !== oracle) why = "The recorded instance belongs to another oracle key.";
  else if (!(await isLive(connection, file))) why = "The recorded instance is not on this chain.";

  if (why !== "") {
    if (!devnet && !options.autoDeploy) {
      throw new Error(`${why} Deploy one of your own first: just deploy`);
    }
    log(
      devnet
        ? "No instance on this devnet yet: deploying one (about a minute)."
        : `${why} Deploying an instance of the same validators under your keys (about 5 minutes).`,
    );
    // The API is minutes away. Until it is there a stand-in answers on its
    // port and says what the service is waiting for (setup.ts), so the web
    // app can open now and show the address to fund.
    const setup = new Setup({
      network: env.networkName,
      address: await connection.wallet.getChangeAddress(),
      needed: devnet ? 0n : DEPLOY_LOVELACE,
      faucet: devnet ? null : FAUCET_URL,
      phase: devnet ? "deploying" : "funding",
    });
    const standIn = createSetupApi(setup);
    const at = await listen(standIn, options.port ?? apiPort());
    if (options.publish) publishEnv({ API_URL: at.url, API_PORT: String(at.port) });
    const letGo = async () => {
      standIn.closeAllConnections();
      await new Promise<void>((done) => standIn.close(() => done()));
    };
    try {
      if (!devnet) await waitForFunds(connection, log, (held) => (setup.held = held));
      setup.deploy();
      const deployed = await deploy(connection, {
        liquidity: 50_000n * TUSD,
        log: (line) => {
          setup.note(line);
          log(line);
        },
      });
      if (!devnet) log(`Recorded in ${deployed.path}`);
      // The API takes the stand-in's place on the same port, the moment it is
      // ready to listen.
      return await startService(connection, deployed.file, { ...options, port: at.port }, letGo);
    } catch (error) {
      await letGo();
      if (options.publish) publishEnv({ API_URL: "", API_PORT: "" });
      throw error;
    }
  }
  return startService(connection, file!, options);
}
