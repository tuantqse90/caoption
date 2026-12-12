import { addressNetwork, paymentKeyHash, toBech32Address } from "../lib/keys";
import { WalletDeclined, type WalletConnection } from "./types";

// CIP-30 wallets (Lace, Eternl, Vespr and the rest): extensions that put an
// entry under window.cardano. The app asks one for its change address and its
// UTxOs, hands a transaction the service built to `signTx(tx, true)`, and
// sends the witness set back.

type Cip30Api = {
  getNetworkId(): Promise<number>;
  getChangeAddress(): Promise<string>;
  getUtxos(): Promise<string[] | null | undefined>;
  getCollateral?: (params?: { amount?: string }) => Promise<string[] | null | undefined>;
  experimental?: { getCollateral?: () => Promise<string[] | null | undefined> };
  signTx(tx: string, partialSign?: boolean): Promise<string>;
};

type Cip30Entry = {
  name?: string;
  icon?: string;
  apiVersion?: string;
  enable(): Promise<Cip30Api>;
  isEnabled?: () => Promise<boolean>;
};

export type InstalledWallet = { id: string; name: string; icon?: string };

/** Wallets shown first, and offered (as not installed) when missing. */
export const FEATURED: readonly { id: string; name: string }[] = [
  { id: "lace", name: "Lace" },
  { id: "eternl", name: "Eternl" },
  { id: "vespr", name: "Vespr" },
];

function registry(): Record<string, Cip30Entry> {
  const cardano = (globalThis as { cardano?: unknown }).cardano;
  return cardano && typeof cardano === "object" ? (cardano as Record<string, Cip30Entry>) : {};
}

/** The CIP-30 wallets this browser has, featured ones first. */
export function installedWallets(): InstalledWallet[] {
  const found: InstalledWallet[] = [];
  const entries = registry();
  for (const id of Object.keys(entries)) {
    const entry = entries[id];
    if (!entry || typeof entry !== "object" || typeof entry.enable !== "function") continue;
    const featured = FEATURED.find((f) => f.id === id);
    found.push({ id, name: featured?.name ?? entry.name ?? id, icon: typeof entry.icon === "string" ? entry.icon : undefined });
  }
  const rank = (id: string) => {
    const i = FEATURED.findIndex((f) => f.id === id);
    return i < 0 ? FEATURED.length : i;
  };
  return found.sort((a, b) => rank(a.id) - rank(b.id) || a.name.localeCompare(b.name));
}

/** A wallet's refusal, in whichever of the shapes wallets use. */
function isRefusal(err: unknown): boolean {
  const e = err as { code?: unknown; info?: unknown; message?: unknown } | null;
  const text = `${typeof e?.info === "string" ? e.info : ""} ${typeof e?.message === "string" ? e.message : ""}`.toLowerCase();
  // CIP-30: APIError Refused is -3, TxSignError UserDeclined is 2.
  return e?.code === -3 || e?.code === 2 || /declin|reject|refus|cancel|denied/.test(text);
}

/**
 * Connect a CIP-30 wallet. `mainnet` is the network the app runs on: a wallet
 * on the other one is refused, since its funds are not on this chain.
 */
export async function connectCip30(id: string, mainnet = false): Promise<WalletConnection> {
  const entry = registry()[id];
  if (!entry || typeof entry.enable !== "function") throw new Error("That wallet is not installed in this browser.");
  let api: Cip30Api;
  try {
    api = await entry.enable();
  } catch (err) {
    if (isRefusal(err)) throw new WalletDeclined("You did not let the wallet connect.");
    throw new Error("The wallet could not be opened. Unlock it and try again.");
  }
  const networkId = await api.getNetworkId();
  if ((networkId === 1) !== mainnet) {
    throw new Error(
      mainnet
        ? "This wallet is on a test network. Switch it to mainnet and connect again."
        : "This wallet is on mainnet. Switch it to the Preprod test network and connect again.",
    );
  }
  const hex = await api.getChangeAddress();
  if (addressNetwork(hex) !== networkId) throw new Error("The wallet gave an address of another network.");
  // Throws for a script address: it has no key to own a trading account.
  const keyHash = paymentKeyHash(hex);
  const address = toBech32Address(hex);
  const featured = FEATURED.find((f) => f.id === id);

  return {
    kind: "cip30",
    id,
    name: featured?.name ?? entry.name ?? id,
    icon: typeof entry.icon === "string" ? entry.icon : undefined,
    address,
    keyHash,
    snapshot: async () => {
      const utxos = (await api.getUtxos()) ?? [];
      let collateral: string[] | null | undefined;
      try {
        collateral = api.getCollateral
          ? await api.getCollateral()
          : api.experimental?.getCollateral
            ? await api.experimental.getCollateral()
            : undefined;
      } catch {
        collateral = undefined;
      }
      return { changeAddress: address, utxos, ...(collateral && collateral.length > 0 ? { collateral } : {}) };
    },
    sign: async (tx) => {
      try {
        // partialSign: the service adds the operator's and the oracle's signatures.
        return { witnessSet: await api.signTx(tx, true) };
      } catch (err) {
        if (isRefusal(err)) throw new WalletDeclined();
        throw new Error("The wallet could not sign the transaction.");
      }
    },
  };
}
