import { deserializeAddress } from "@meshsdk/core";

import { ensureOperatorKeys, loadDeployment, loadEnv, signSubmitWait, waitUntil } from "./node.js";
import type { Params } from "./protocol/codec.js";
import { hasBundledBlueprint, tusdScript } from "./protocol/scripts.js";
import { ProtocolSettings } from "./protocol/settings.js";
import { Tick } from "./protocol/tick.js";
import { botsFromEnv, connect, deploy, fundOperatorOnDevnet, publishEnv, type Running, serve } from "./service/run.js";
import { smoke } from "./smoke.js";

// Commands of the off-chain component. They submit real transactions when the
// blueprint is bundled and the environment is complete, and degrade to
// guidance otherwise. The blueprint is bundled from ../blueprint/plutus.json
// before this runs (the npm "pre" hooks call scripts/bundle-blueprint.mjs).
//
//   npx tsx src/cli.ts status            what is bundled, configured, deployed
//   npx tsx src/cli.ts keygen            make operator keys in .env.local
//   npx tsx src/cli.ts deploy [tUSD]     launch an instance, seed its vault
//   npx tsx src/cli.ts pause | unpause   propose + apply the pause switch
//   npx tsx src/cli.ts set <name> <value>   propose + apply one numeric parameter
//   npx tsx src/cli.ts collect [tUSD]    take the protocol's fees out of the vault
//   npx tsx src/cli.ts serve             run the operator service
//   npx tsx src/cli.ts smoke [url] [n] [wait]   play a session against a running service

const TUSD = 1_000_000n;
const log = (line: string) => console.log(line);

function requireEnv() {
  const env = loadEnv();
  if (!env.ok) {
    console.error("Missing configuration (see .env.example):");
    for (const key of env.missing) console.error(`  - ${key}`);
    process.exit(1);
  }
  return env.env;
}

async function status(): Promise<void> {
  if (!hasBundledBlueprint()) {
    log("No blueprint bundled.");
    log("Build the on-chain component first:  just -f ../on-chain/Justfile build");
    return;
  }
  log(`Blueprint bundled. tUSD policy: ${tusdScript().policyId}`);

  const env = loadEnv();
  if (!env.ok) {
    log("");
    log("To reach a chain, set the following (see .env.example):");
    for (const key of env.missing) log(`  - ${key}`);
    return;
  }
  const file = loadDeployment(env.env.networkName);
  if (file === null) {
    log(`Environment ready (${env.env.networkName}). No deployment yet:  just deploy`);
    return;
  }
  const connection = await connect(env.env);
  const tick = new Tick({ provider: connection.provider, network: connection.network, deployment: file });
  log(`Network:  ${env.env.networkName}`);
  log(`Operator: ${await connection.wallet.getChangeAddress()}`);
  log(`Market:   ${tick.scripts.market.address}`);
  log(`  policy  ${tick.scripts.market.hash}`);
  log(`Account:  ${tick.scripts.account.address}`);
  log(`Settings: ${tick.settingsRef.address}`);
  log(`  policy  ${tick.settingsRef.policyId}`);
  try {
    const params = await tick.fetchParams();
    const vault = await tick.fetchVault();
    log(`Paused:   ${params.paused}`);
    log(`Oracle:   ${params.oracle}`);
    log(
      `Vault:    ${vault.liquid / TUSD} tUSD liquid, ${vault.state.reserved / TUSD} reserved, ` +
        `${vault.state.shares / TUSD} shares`,
    );
    log(
      `Fee:      ${params.protocolFeeBps / 100}% of every stake, ${vault.state.fees / TUSD} tUSD waiting ` +
        `in the vault for the treasury ${params.treasury}`,
    );
  } catch (error) {
    log(`Not found on chain: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Make the operator's keys once, into the gitignored .env.local. */
async function keygen(): Promise<void> {
  const keys = await ensureOperatorKeys();
  if (keys.added.length > 0) {
    log(`Wrote ${keys.added.join(" and ")} to ${keys.path} (never commit this file).`);
  } else {
    log(`${keys.path} already has MNEMONIC and ORACLE_KEY.`);
  }
  log(`Operator address: ${keys.address}`);
  log(`Oracle public key: ${keys.oraclePublicKey}`);
  log("Fund the operator address with test ADA, then run:  just deploy");
}

async function deployCommand(liquidity: string | undefined): Promise<void> {
  const env = requireEnv();
  const connection = await connect(env);
  if (env.networkName === "devnet") await fundOperatorOnDevnet(connection);
  const amount = BigInt(liquidity ?? "50000") * TUSD;
  const { file, path } = await deploy(connection, { liquidity: amount, log });
  log("");
  log(`Deployed on ${env.networkName}. Recorded in ${path}:`);
  for (const [name, value] of Object.entries(file.addresses ?? {})) log(`  ${name.padEnd(18)} ${value}`);
}

/** The parameters `set` changes: the numeric ones. The oracle key is fixed at launch. */
const NUMERIC = [
  "payoutMinBps",
  "payoutMaxBps",
  "minStake",
  "maxStake",
  "maxExposureBps",
  "minLeadMs",
  "maxDurationMs",
  "maxQuoteAgeMs",
  "refundDelayMs",
  "withdrawDelayMs",
  "autoPayMaxBps",
  "protocolFeeBps",
] as const satisfies readonly (keyof Params)[];

/** Propose a change of one parameter in Settings, wait out the notice, apply it. */
async function change<K extends keyof Params>(name: K, value: Params[K]): Promise<void> {
  const env = requireEnv();
  const file = loadDeployment(env.networkName);
  if (file === null) throw new Error("No deployment for this network. Run `just deploy` first.");
  const { provider, wallet, network } = await connect(env);
  const settings = new ProtocolSettings({ provider, wallet, network, deployment: file.settings });
  const state = await settings.read();
  if (state.params[name] === value && state.pending === null) {
    log(`${name} is already ${value}.`);
    return;
  }
  const address = await wallet.getChangeAddress();
  let applyAfter = state.pending?.applyAfter;
  if (state.pending === null || state.pending.params[name] !== value) {
    const proposal = await settings.propose({ ...state.params, [name]: value });
    log(`Proposed ${name} = ${value} in ${await signSubmitWait(provider, proposal.built, address)}`);
    applyAfter = proposal.applyAfter;
  }
  log(`Waiting until ${new Date(applyAfter!).toISOString()} to apply ...`);
  await waitUntil(provider, applyAfter!);
  log(`Applied in ${await signSubmitWait(provider, await settings.apply(), address)}`);
  log(`${name} = ${(await settings.read()).params[name]}`);
}

async function setCommand(name: string | undefined, value: string | undefined): Promise<void> {
  const key = NUMERIC.find((k) => k === name);
  if (key === undefined || value === undefined || !/^[0-9]{1,18}$/.test(value)) {
    console.error(`Usage: set <name> <whole number>, where <name> is one of: ${NUMERIC.join(", ")}`);
    process.exit(1);
  }
  if (key === "minStake" || key === "maxStake") return change(key, BigInt(value));
  return change(key, Number(value));
}

/**
 * Take the protocol's fees out of the vault into this wallet, which has to be
 * the treasury of the Settings. A running operator service does this by
 * itself (COLLECT_FEES_AT): do not run both on one wallet at the same time.
 */
async function collectCommand(amount: string | undefined): Promise<void> {
  if (amount !== undefined && !/^[0-9]{1,12}$/.test(amount)) {
    console.error("Usage: collect [whole tUSD]; with no amount, all the fees the vault holds");
    process.exit(1);
  }
  const env = requireEnv();
  const file = loadDeployment(env.networkName);
  if (file === null) throw new Error("No deployment for this network. Run `just deploy` first.");
  const { provider, wallet, network } = await connect(env);
  const tick = new Tick({ provider, network, deployment: file });
  await tick.loadReferenceScripts();
  const address = await wallet.getChangeAddress();
  const params = await tick.fetchParams();
  const vault = await tick.fetchVault();
  const money = (units: bigint) => `${units / TUSD}.${(units % TUSD).toString().padStart(6, "0").slice(0, 2)}`;
  log(`The vault holds ${money(vault.state.fees)} tUSD of protocol fees (${params.protocolFeeBps / 100}% of every stake).`);
  if (vault.state.fees === 0n) return;
  if (params.treasury !== deserializeAddress(address).pubKeyHash) {
    log(`The treasury is the key ${params.treasury}, not this wallet's: its holder collects.`);
    return;
  }
  const { built, amount: taken } = await tick.collect({
    payer: wallet,
    amount: amount === undefined ? undefined : BigInt(amount) * TUSD,
  });
  log(`Collected ${money(taken)} tUSD in ${await signSubmitWait(provider, built, address)}`);
}

async function serveCommand(): Promise<void> {
  if (!hasBundledBlueprint()) {
    log("No blueprint bundled: nothing to serve.");
    log("Build the on-chain component first:  just -f ../on-chain/Justfile build");
    return;
  }
  let env = loadEnv();
  // A public network with a provider key but no operator yet: make its keys.
  // What is still missing after that is for the user to supply.
  const keysOnly = (missing: string[]) =>
    missing.every((item) => item.startsWith("MNEMONIC") || item.startsWith("ORACLE_KEY"));
  if (!env.ok && keysOnly(env.missing)) {
    const keys = await ensureOperatorKeys();
    log(`No operator keys yet: wrote ${keys.added.join(" and ")} to ${keys.path} (never commit this file).`);
    env = loadEnv();
  }
  if (!env.ok) {
    log("The operator service needs a chain to talk to. Either start a local devnet:");
    log("  just -f ../devnet/Justfile dev");
    log("or, for a public network, set in .env.local (see .env.example):");
    for (const key of env.missing) if (!keysOnly([key])) log(`  - ${key}`);
    log("The operator wallet and the oracle key are made for you on the first run.");
    return;
  }
  let running: Running | undefined;
  const stop = () => {
    if (running === undefined) {
      // Stopped while still setting up: all there is to take back is the
      // address the stand-in published.
      publishEnv({ API_URL: "", API_PORT: "" });
      process.exit(0);
    }
    void running.stop().finally(() => process.exit(0));
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  running = await serve(env.env, { log, publish: true, autoDeploy: true, bots: botsFromEnv() });
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  switch (command) {
    case undefined:
    case "status":
      return status();
    case "keygen":
      return keygen();
    case "deploy":
      return deployCommand(args[0]);
    case "pause":
      return change("paused", true);
    case "unpause":
      return change("paused", false);
    case "set":
      return setCommand(args[0], args[1]);
    case "collect":
      return collectCommand(args[0]);
    case "serve":
      return serveCommand();
    case "smoke": {
      loadEnv(); // for API_URL in the shared ../.env
      const url = (args[0] || process.env.API_URL || "").trim() || "http://127.0.0.1:8787";
      return smoke(url.replace(/\/+$/, ""), {
        trades: args[1] ? Number(args[1]) : undefined,
        wait: args[2] === "wait" ? true : undefined,
      });
    }
    default:
      console.error(`Unknown command: ${command}`);
      console.error(
        "Commands: status | keygen | deploy [tUSD] | pause | unpause | set <name> <value> | collect [tUSD] | serve | smoke [url] [trades] [wait]",
      );
      process.exit(1);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
