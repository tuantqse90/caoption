import type { MeshWallet, NetworkInput } from "@meshsdk/core";

import {
  type DeploymentFile,
  type NetworkName,
  type NodeProvider,
  signSubmitWait,
} from "./node.js";
import type { Params } from "./protocol/codec.js";
import { launchSettings } from "./protocol/settings.js";
import { type Deployment, launchMarket, Tick } from "./protocol/tick.js";

// Launching an instance: the Settings UTxO, then the market bound to it, then
// the reference scripts. Each step waits for its transaction, since the next
// one reads what it created.

export type DeployInput = {
  provider: NodeProvider;
  network: NetworkInput;
  networkName: NetworkName;
  /** The operator wallet: it pays, and its key becomes the Settings key. */
  wallet: MeshWallet;
  params: Params;
  /** Milliseconds a Settings change waits between propose and apply. */
  applyDelay?: number;
  referenceScripts?: boolean;
  log?: (line: string) => void;
};

export async function deployProtocol(input: DeployInput): Promise<DeploymentFile> {
  const { provider, network, wallet } = input;
  const log = input.log ?? (() => {});
  const address = await wallet.getChangeAddress();

  const launch = await launchSettings({
    provider,
    wallet,
    network,
    applyDelay: input.applyDelay ?? 0,
    params: input.params,
  });
  log(`Settings launched in ${await signSubmitWait(provider, launch.built, address)}`);

  const market = await launchMarket({
    provider,
    network,
    payer: wallet,
    settings: launch.deployment,
  });
  log(`Market created in ${await signSubmitWait(provider, market.built, address)}`);

  const deployment: Deployment = { settings: launch.deployment, market: market.market };
  const tick = new Tick({ provider, network, deployment });

  if (input.referenceScripts !== false) {
    const built = await tick.deployReferenceScripts({ payer: wallet });
    const txHash = await signSubmitWait(provider, built, address);
    const index = (label: string) => {
      const found = built.outputs.find((o) => o.label === label);
      if (found === undefined) throw new Error(`No ${label} output in the deploy transaction`);
      return found.outputIndex;
    };
    deployment.referenceScripts = {
      market: { txHash, outputIndex: index("market-script") },
      account: { txHash, outputIndex: index("account-script") },
    };
    log(`Reference scripts stored in ${txHash}`);
  }

  return {
    ...deployment,
    network: input.networkName,
    oracle: input.params.oracle,
    deployedAt: new Date().toISOString(),
    addresses: {
      settings: tick.settingsRef.address,
      settingsPolicy: tick.settingsRef.policyId,
      market: tick.scripts.market.address,
      marketPolicy: tick.scripts.market.hash,
      account: tick.scripts.account.address,
      accountScriptHash: tick.scripts.account.hash,
      tusdPolicy: tick.scripts.tusd.policyId,
    },
  };
}
