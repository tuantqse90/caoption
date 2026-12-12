import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { parse as parseDotenv } from "dotenv";
import {
  BlockfrostProvider,
  type BuiltTx,
  customNetwork,
  deserializeAddress,
  MeshWallet,
  type NetworkInput,
  YaciProvider,
} from "@meshsdk/core";

import { generateKeyPair, keyPairFrom } from "./oracle/sign.js";
import type { Params } from "./protocol/codec.js";
import { chainTime } from "./protocol/settings.js";
import type { Deployment } from "./protocol/tick.js";

// Node-only helpers: the environment, the deployment files and the operator
// wallet. Kept out of the root entry point, which stays free of `fs`.
//
// Connection details follow the project's `.env` seam:
//
//   ../.env         project root: CARDANO_NETWORK, and INDEXER_URL when a
//                   devnet component has started a local chain.
//   .env.local      off-chain secrets (gitignored): MNEMONIC, ORACLE_KEY and a
//                   provider key (BLOCKFROST_PROJECT_ID or DEMETER_API_KEY).
//
// A local devnet (INDEXER_URL set) wins over a public provider. On a devnet
// no secret is needed: keys are generated and funded from its faucet.

/** This package's directory, whatever the working directory is. */
export const PACKAGE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const NETWORK_IDS = { preview: 0, preprod: 0, mainnet: 1 } as const;
export type Network = keyof typeof NETWORK_IDS;

/** The name deployments and the API report: "devnet" for a local chain. */
export type NetworkName = Network | "devnet";

const demeterUrl = (network: Network, apiKey: string) =>
  `https://${apiKey}.cardano-${network}.blockfrost-m1.demeter.run/api/v0`;

/** The chain providers this project uses: both fetch and submit. */
export type NodeProvider = BlockfrostProvider | YaciProvider;

export type ProviderConfig =
  | { kind: "yaci"; url: string; adminUrl?: string }
  | { kind: "blockfrost"; urlOrProjectId: string };

export type TickEnv = {
  network: Network;
  networkName: NetworkName;
  networkId: 0 | 1;
  provider: ProviderConfig;
  /** The operator wallet: pays fees, deploys, owns the Settings key. */
  mnemonic: string[];
  /** The oracle's Ed25519 secret key, 32 bytes hex. */
  oracleKey: string;
};

export type EnvResult = { ok: true; env: TickEnv } | { ok: false; missing: string[] };

const DEVNET_KEYS = resolve(PACKAGE_DIR, ".tick", "devnet-keys.json");

/** Keys for a local devnet, made once and kept out of git. */
function devnetKeys(): { mnemonic: string[]; oracleKey: string } {
  if (existsSync(DEVNET_KEYS)) return JSON.parse(readFileSync(DEVNET_KEYS, "utf-8"));
  const brewed = MeshWallet.brew();
  const keys = {
    mnemonic: Array.isArray(brewed) ? brewed : String(brewed).split(" "),
    oracleKey: generateKeyPair().secretKey,
  };
  mkdirSync(dirname(DEVNET_KEYS), { recursive: true });
  writeFileSync(DEVNET_KEYS, `${JSON.stringify(keys, null, 2)}\n`, { mode: 0o600 });
  return keys;
}

/** Give `env` the values it has none for. A blank value counts as none. */
export function fillEnv(env: NodeJS.ProcessEnv, values: Record<string, string>): void {
  for (const [key, value] of Object.entries(values)) {
    if ((env[key] ?? "") === "") env[key] = value;
  }
}

/**
 * Read the environment. Never throws: reports what is missing so callers can
 * degrade to guidance.
 */
export function loadEnv(): EnvResult {
  // The process environment first, then the shared ../.env (connection
  // details), this component's .env.local, and a .env.local in the project
  // root (made from ../.env.example). The first to give a key a value wins. A
  // blank `KEY=` gives none (the examples are full of them), so a key left
  // blank in one file can still be filled in by the next.
  for (const file of ["../.env", ".env.local", "../.env.local", ".env"]) {
    const path = resolve(PACKAGE_DIR, file);
    if (!existsSync(path)) continue;
    fillEnv(process.env, parseDotenv(readFileSync(path)));
  }

  const network = (process.env.CARDANO_NETWORK ?? "preprod") as Network;
  const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
  let mnemonic = (process.env.MNEMONIC ?? "").trim().split(/\s+/).filter(Boolean);
  let oracleKey = (process.env.ORACLE_KEY ?? "").trim();

  const missing: string[] = [];
  if (!(network in NETWORK_IDS)) {
    missing.push("CARDANO_NETWORK (one of preview|preprod|mainnet)");
  }

  let provider: ProviderConfig;
  if (indexerUrl) {
    const adminUrl = (process.env.YACI_ADMIN_URL ?? "").trim();
    provider = { kind: "yaci", url: indexerUrl, adminUrl: adminUrl || undefined };
    if (mnemonic.length === 0 || !oracleKey) {
      const keys = devnetKeys();
      if (mnemonic.length === 0) mnemonic = keys.mnemonic;
      if (!oracleKey) oracleKey = keys.oracleKey;
    }
  } else {
    const projectId = (process.env.BLOCKFROST_PROJECT_ID ?? "").trim();
    const demeterKey = (process.env.DEMETER_API_KEY ?? "").trim();
    if (!projectId && !demeterKey) {
      missing.push("BLOCKFROST_PROJECT_ID or DEMETER_API_KEY (or start a local devnet)");
    }
    provider = {
      kind: "blockfrost",
      urlOrProjectId:
        projectId || demeterUrl(network in NETWORK_IDS ? network : "preprod", demeterKey),
    };
    if (mnemonic.length === 0) missing.push("MNEMONIC (run `just keygen` to make one)");
    if (!oracleKey) missing.push("ORACLE_KEY (run `just keygen` to make one)");
  }
  if (oracleKey && !/^[0-9a-f]{64}$/i.test(oracleKey)) missing.push("ORACLE_KEY (32 bytes hex)");
  if (missing.length > 0) return { ok: false, missing };

  return {
    ok: true,
    env: {
      network,
      networkName: indexerUrl ? "devnet" : network,
      networkId: indexerUrl ? 0 : NETWORK_IDS[network],
      provider,
      mnemonic,
      oracleKey: oracleKey.toLowerCase(),
    },
  };
}

/** Construct the chain provider described by the resolved environment. */
export function createProvider(config: ProviderConfig): NodeProvider {
  if (config.kind === "yaci") {
    // Two-arg form wires up the faucet/topup admin API when available.
    return config.adminUrl
      ? new YaciProvider(config.url, config.adminUrl)
      : new YaciProvider(config.url);
  }
  // A project id selects Blockfrost itself; a URL a compatible endpoint.
  return new BlockfrostProvider(config.urlOrProjectId);
}

/**
 * The network to build for. A public network is known by name. A local
 * devnet is described as a `customNetwork` with its own slot clock (it
 * restarts with a new genesis): its slot length and epoch length from the
 * indexer's `/genesis` when it serves one (else 1 s slots), and its start from
 * the latest block's time and slot.
 */
export async function resolveNetwork(
  env: Pick<TickEnv, "network" | "provider">,
  provider: NodeProvider,
): Promise<NetworkInput> {
  if (env.provider.kind !== "yaci") return env.network;

  let slotLengthMs = 1000;
  let epochLength = 432000;
  let magic: number | undefined;
  try {
    const genesis = await provider.get("genesis");
    if (Number(genesis?.slot_length) > 0) slotLengthMs = Number(genesis.slot_length) * 1000;
    if (Number(genesis?.epoch_length) > 0) epochLength = Number(genesis.epoch_length);
    if (Number.isSafeInteger(genesis?.network_magic)) magic = genesis.network_magic;
  } catch {
    // No genesis endpoint (Yaci Store): keep the devnet default of 1 s slots.
  }
  const block = await provider.get("blocks/latest");
  const slot = Number(block?.slot);
  const time = Number(block?.time);
  if (!Number.isFinite(slot) || !Number.isFinite(time)) {
    throw new Error("The devnet returned no latest block to derive its slot timing");
  }
  return customNetwork({
    name: "devnet",
    magic,
    systemStart: time * 1000 - slot * slotLengthMs,
    slotLengthMs,
    epochLength,
  });
}

/** The operator wallet. It shares the provider object, so a submit clears its UTxO cache. */
export async function createWallet(
  env: Pick<TickEnv, "networkId" | "mnemonic">,
  provider: NodeProvider,
): Promise<MeshWallet> {
  const wallet = new MeshWallet({
    networkId: env.networkId,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words: env.mnemonic },
  });
  await wallet.init();
  return wallet;
}

// -------------------------------------------------------------- deployments

/**
 * Where a network's deployment is recorded. Public data. `<network>.json` is
 * the project's instance and is committed for public networks;
 * `<network>.local.json` (gitignored) is an instance of your own, used in its
 * place when it exists.
 */
export function deploymentPath(name: NetworkName, local = false): string {
  return resolve(PACKAGE_DIR, "deployments", `${name}${local ? ".local" : ""}.json`);
}

/** What a deployment file holds beside the deployment: public facts about it. */
export type DeploymentFile = Deployment & {
  network: NetworkName;
  /** The oracle's public key the Settings were launched with. */
  oracle: string;
  deployedAt: string;
  addresses?: Record<string, string>;
};

function readDeployment(path: string): DeploymentFile | null {
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, "utf-8")) as DeploymentFile;
}

export function loadDeployment(name: NetworkName): DeploymentFile | null {
  return readDeployment(deploymentPath(name, true)) ?? readDeployment(deploymentPath(name));
}

/**
 * Record a deployment and return where. An instance under another oracle key
 * than the recorded project instance is yours: it goes to the local file and
 * leaves the project's record as it is.
 */
export function saveDeployment(file: DeploymentFile): string {
  const project = readDeployment(deploymentPath(file.network));
  // A devnet has one record: the chain it describes is thrown away with it.
  const local = file.network !== "devnet" && project !== null && project.oracle !== file.oracle;
  const path = deploymentPath(file.network, local);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(file, null, 2)}\n`);
  return path;
}

// --------------------------------------------------------------------- keys

/**
 * Make the operator's keys once, in the gitignored `.env.local`: a wallet
 * mnemonic and the oracle's secret key. Keys already there are kept. Returns
 * what was added and the public facts of both keys.
 */
export async function ensureOperatorKeys(): Promise<{
  path: string;
  added: string[];
  address: string;
  oraclePublicKey: string;
}> {
  const path = resolve(PACKAGE_DIR, ".env.local");
  const existing = existsSync(path) ? readFileSync(path, "utf-8") : "";
  const valueOf = (key: string) => existing.match(new RegExp(`^${key}=(.+)$`, "m"))?.[1]?.trim() ?? "";
  const added: string[] = [];
  let text = "";
  let words = valueOf("MNEMONIC").split(/\s+/).filter(Boolean);
  if (words.length === 0) {
    const brewed = MeshWallet.brew();
    words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
    text += `MNEMONIC=${words.join(" ")}\n`;
    added.push("MNEMONIC");
  }
  let oracleKey = valueOf("ORACLE_KEY");
  if (!oracleKey) {
    oracleKey = generateKeyPair().secretKey;
    text += `ORACLE_KEY=${oracleKey}\n`;
    added.push("ORACLE_KEY");
  }
  if (text) {
    // Blank `KEY=` lines copied from .env.example stay; the last value wins.
    const kept = existing
      .split("\n")
      .filter((line) => !added.some((key) => new RegExp(`^${key}=\\s*$`).test(line)))
      .join("\n");
    writeFileSync(path, `${kept}${kept && !kept.endsWith("\n") ? "\n" : ""}${text}`, { mode: 0o600 });
    chmodSync(path, 0o600);
    // The process may have loaded the file before the keys were in it.
    if (added.includes("MNEMONIC")) process.env.MNEMONIC = words.join(" ");
    if (added.includes("ORACLE_KEY")) process.env.ORACLE_KEY = oracleKey;
  }
  const networkId = (process.env.CARDANO_NETWORK ?? "preprod") === "mainnet" ? 1 : 0;
  const wallet = new MeshWallet({ networkId, key: { type: "mnemonic", words } });
  await wallet.init();
  return {
    path,
    added,
    address: await wallet.getChangeAddress(),
    oraclePublicKey: keyPairFrom(oracleKey).publicKey,
  };
}

/** The ADA (in lovelace) at an address. */
export async function lovelaceAt(provider: NodeProvider, address: string): Promise<bigint> {
  return (await provider.fetchAddressUTxOs(address)).reduce(
    (sum, u) => sum + BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? 0),
    0n,
  );
}

// ------------------------------------------------------------------ waiting

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Poll until the provider has indexed a transaction's outputs: a submit
 * returns before the transaction is in a block. With `address`, also wait
 * until that address's UTxO list shows the transaction (some indexers update
 * the two views at different moments).
 */
export async function waitForTx(
  provider: NodeProvider,
  txHash: string,
  address?: string,
  timeoutMs = 300_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (
        (await provider.fetchUTxOs(txHash)).length > 0 &&
        (address === undefined ||
          (await provider.fetchAddressUTxOs(address)).some((u) => u.input.txHash === txHash))
      )
        return;
    } catch {
      // not indexed yet
    }
    await wait(1000);
  }
  throw new Error(`tx ${txHash} was not confirmed in time`);
}

/** Wait until the chain's latest block is at or past `time` (POSIX ms). */
export async function waitUntil(
  provider: NodeProvider,
  time: number,
  timeoutMs = 600_000,
): Promise<void> {
  const ms = time - Date.now();
  if (ms > 0) await wait(ms);
  const deadline = Date.now() + timeoutMs;
  while ((await chainTime(provider)) < time) {
    if (Date.now() > deadline) throw new Error("the chain did not advance in time");
    await wait(1000);
  }
}

/** Sign a built transaction with its payer, submit it and wait for it. */
export async function signSubmitWait(
  provider: NodeProvider,
  built: BuiltTx,
  address?: string,
): Promise<string> {
  await built.sign();
  await built.submit();
  await waitForTx(provider, built.txHash, address);
  return built.txHash;
}

/**
 * Fund `address` from the devnet faucet. A no-op returning false on a public
 * network, which has no programmatic faucet. `ada` is in ADA, not lovelace.
 */
export async function topupOnDevnet(
  provider: NodeProvider,
  address: string,
  ada: string,
): Promise<boolean> {
  if (!(provider instanceof YaciProvider)) return false;
  // The devnet faucet pays from one wallet: two requests at the same moment
  // spend the same UTxO and one of them is refused ("Topup failed"). Ask again.
  for (let attempt = 1; ; attempt++) {
    try {
      await provider.addressTopup(address, ada);
      return true;
    } catch (error) {
      if (attempt >= 10) throw error;
      await new Promise((done) => setTimeout(done, 400 + Math.random() * 1600));
    }
  }
}

/** The protocol's fee a new instance starts with: 0.5% of every stake. */
export const PROTOCOL_FEE_BPS = 50;

/**
 * The key that collects the protocol's fees: `TREASURY` (a payment key hash,
 * or an address with one), else the operator's own key.
 */
export function treasuryOf(operatorAddress: string): string {
  const given = (process.env.TREASURY ?? "").trim();
  if (given === "") return deserializeAddress(operatorAddress).pubKeyHash;
  if (/^[0-9a-f]{56}$/i.test(given)) return given.toLowerCase();
  const hash = deserializeAddress(given).pubKeyHash;
  if (!hash) throw new Error("TREASURY is a payment key hash (56 hex) or an address of a key");
  return hash;
}

/** `PROTOCOL_FEE_BPS` from the environment (0 to 200), else the default. */
export function protocolFeeFromEnv(): number {
  const given = (process.env.PROTOCOL_FEE_BPS ?? "").trim();
  if (given === "") return PROTOCOL_FEE_BPS;
  const bps = Number(given);
  if (!Number.isInteger(bps) || bps < 0 || bps > 200) {
    throw new Error("PROTOCOL_FEE_BPS is a whole number of basis points, 0 to 200");
  }
  return bps;
}

/**
 * The parameters a new instance starts with. `treasury`: the payment key hash
 * that may collect the protocol's fees.
 */
export function defaultParams(oracle: string, name: NetworkName, treasury: string): Params {
  return {
    paused: false,
    oracle,
    payoutMinBps: 7_000,
    payoutMaxBps: 9_500,
    minStake: 1_000_000n,
    maxStake: 1_000_000_000n,
    maxExposureBps: 2_500,
    minLeadMs: 20_000,
    // The longest option. On a public network it is shorter than the notice
    // a withdrawal gives, so every position that was open when a liquidity
    // provider asked to leave has ended before they are paid.
    maxDurationMs: name === "devnet" ? 3_600_000 : 1_200_000,
    maxQuoteAgeMs: 150_000,
    // A position the oracle never priced is refunded without a signature, so
    // the wait before that is what the oracle and the keeper are given to
    // close it properly: six hours on a public network, as far back as the
    // price history the service keeps. On a devnet one minute is enough to
    // try the refund path.
    refundDelayMs: name === "devnet" ? 60_000 : 21_600_000,
    // Leaving the vault takes half an hour's notice; on a devnet, long enough
    // to try paying early.
    withdrawDelayMs: name === "devnet" ? 20_000 : 1_800_000,
    autoPayMaxBps: 100,
    protocolFeeBps: PROTOCOL_FEE_BPS,
    treasury,
  };
}
