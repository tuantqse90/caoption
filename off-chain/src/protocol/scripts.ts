import {
  applyParamsToScript,
  builtinByteString,
  type NetworkInput,
  networkConfig,
  outputReference,
  resolveScriptHash,
  serializeAddressObj,
  scriptAddress,
  stringToHex,
} from "@meshsdk/core";

import { bundledBlueprint } from "../blueprint.generated.js";

// The protocol's scripts, derived from the blueprint the on-chain build
// writes to ../blueprint/plutus.json (inlined at build time by
// scripts/bundle-blueprint.mjs). Everything here is pure: no chain access.

/** Plutus language version the validators are compiled to. */
export const LANGUAGE_VERSION = "V3" as const;

/**
 * Shape of the CIP-57 blueprint. Only the fields this library reads are
 * named; the index signatures tolerate the rest.
 */
export type Blueprint = {
  validators: { title: string; compiledCode: string; [key: string]: unknown }[];
  [key: string]: unknown;
};

/** The blueprint inlined at build time, or null if none was bundled. */
export { bundledBlueprint };

/** Whether a blueprint was bundled into this build. */
export function hasBundledBlueprint(): boolean {
  return bundledBlueprint !== null;
}

// Aiken prefixes validator titles with their module name, e.g.
// "market.market.spend". Match on the "<validator>.<purpose>" suffix so the
// lookup does not depend on the file name.
export function findValidator(blueprint: Blueprint, suffix: string): string {
  const validator = blueprint.validators.find(
    (v) => v.title === suffix || v.title.endsWith(`.${suffix}`),
  );
  if (!validator) {
    const known = blueprint.validators.map((v) => v.title).join(", ");
    throw new Error(`Validator "${suffix}" not found in blueprint. Available: ${known}`);
  }
  return validator.compiledCode;
}

function requireBlueprint(): Blueprint {
  if (bundledBlueprint === null) {
    throw new Error(
      "No blueprint was bundled into this build. Build the on-chain component " +
        "(its `just build` writes ../blueprint/plutus.json), then run the " +
        "off-chain `just build`.",
    );
  }
  return bundledBlueprint;
}

/** Asset names under the market policy, and of the stablecoin. */
export const NAMES = {
  stable: stringToHex("tUSD"),
  vault: stringToHex("VAULT"),
  share: stringToHex("TICK-LP"),
  position: stringToHex("POS"),
  request: stringToHex("WDR"),
} as const;

/** Decimals of the stablecoin and of an LP share. */
export const STABLE_DECIMALS = 6;

/** Prices on chain are integers: the price times 10^8. */
export const PRICE_SCALE = 100_000_000;

/** What a market instance is bound to: its one-shot seed and its Settings. */
export type MarketParams = {
  seed: { txHash: string; outputIndex: number };
  settingsPolicy: string;
  settingsTokenName: string;
};

export type Script = { code: string; version: typeof LANGUAGE_VERSION };

/** Every script, hash, address and asset unit of one protocol instance. */
export type ProtocolScripts = {
  tusd: { script: Script; policyId: string; unit: string };
  market: {
    script: Script;
    hash: string;
    address: string;
    vaultUnit: string;
    shareUnit: string;
    positionUnit: string;
    /** The marker of a withdrawal request. */
    requestUnit: string;
  };
  account: { script: Script; hash: string; address: string };
};

/** The tUSD faucet policy: the same for every instance on a network. */
export function tusdScript(): { script: Script; policyId: string; unit: string } {
  const code = applyParamsToScript(
    findValidator(requireBlueprint(), "tusd.mint"),
    [builtinByteString(NAMES.stable)],
    "JSON",
  );
  const policyId = resolveScriptHash(code, LANGUAGE_VERSION);
  return { script: { code, version: LANGUAGE_VERSION }, policyId, unit: policyId + NAMES.stable };
}

/** Derive the instance's scripts from its parameters. */
export function protocolScripts(params: MarketParams, network: NetworkInput): ProtocolScripts {
  const networkId = networkConfig(network).networkId === 1 ? 1 : 0;
  const blueprint = requireBlueprint();
  const tusd = tusdScript();

  const marketCode = applyParamsToScript(
    findValidator(blueprint, "market.spend"),
    [
      outputReference(params.seed.txHash, params.seed.outputIndex),
      builtinByteString(tusd.policyId),
      builtinByteString(NAMES.stable),
      builtinByteString(params.settingsPolicy),
      builtinByteString(params.settingsTokenName),
    ],
    "JSON",
  );
  const marketHash = resolveScriptHash(marketCode, LANGUAGE_VERSION);

  const accountCode = applyParamsToScript(
    findValidator(blueprint, "account.spend"),
    [
      builtinByteString(marketHash),
      builtinByteString(tusd.policyId),
      builtinByteString(NAMES.stable),
    ],
    "JSON",
  );
  const accountHash = resolveScriptHash(accountCode, LANGUAGE_VERSION);

  return {
    tusd,
    market: {
      script: { code: marketCode, version: LANGUAGE_VERSION },
      hash: marketHash,
      address: serializeAddressObj(scriptAddress(marketHash), networkId),
      vaultUnit: marketHash + NAMES.vault,
      shareUnit: marketHash + NAMES.share,
      positionUnit: marketHash + NAMES.position,
      requestUnit: marketHash + NAMES.request,
    },
    account: {
      script: { code: accountCode, version: LANGUAGE_VERSION },
      hash: accountHash,
      address: serializeAddressObj(scriptAddress(accountHash), networkId),
    },
  };
}
