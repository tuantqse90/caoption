import { enterpriseAddress, keyHash, newKey, publicKey, signText, signTxHash } from "../lib/keys";
import { isHex } from "../lib/hex";
import type { KeyStore } from "../lib/storage";
import type { Session } from "../api/types";
import type { WalletConnection } from "./types";

// The wallet in this browser: one Ed25519 key in localStorage. Its address is
// an enterprise address (payment key only). It signs the hash of a transaction
// the service built and sends the bare signature; it never sees a seed phrase
// and nothing leaves the browser but signatures.
//
// The trading key is a second key of the same kind, one per owner. On chain it
// can only place trades from that owner's trading account, until it expires.

const WALLET_KEY = "tick.wallet.v1";
const TRADING_PREFIX = "tick.trading.v1.";

export function hasBrowserWallet(store: KeyStore): boolean {
  const key = store.get(WALLET_KEY);
  return key !== null && isHex(key, 32);
}

/** The wallet in this browser; made on first use. */
export function browserWallet(store: KeyStore, mainnet = false): WalletConnection {
  let key = store.get(WALLET_KEY);
  if (key === null || !isHex(key, 32)) {
    key = newKey();
    store.set(WALLET_KEY, key);
  }
  const privateKey = key;
  const vkey = publicKey(privateKey);
  const hash = keyHash(vkey);
  const address = enterpriseAddress(hash, mainnet);
  return {
    kind: "browser",
    id: "browser",
    name: "Wallet in this browser",
    address,
    keyHash: hash,
    // The service reads this address's UTxOs itself.
    snapshot: async () => ({ changeAddress: address }),
    sign: async (_tx, txHash) => ({ signatures: [{ vkey, signature: signTxHash(privateKey, txHash) }] }),
    signText: (text) => ({ vkey, signature: signText(privateKey, text) }),
  };
}

export type TradingKey = {
  /** Public key, hex. */
  vkey: string;
  keyHash: string;
  /** When the key stops working on chain (POSIX ms). */
  expiry: number;
  sign(txHash: string): string;
  /** Sign a line of text: for what the service takes on this key's word. */
  signText(text: string): string;
};

type StoredTradingKey = { key: string; expiry: number };

function read(store: KeyStore, owner: string): StoredTradingKey | null {
  const raw = store.get(TRADING_PREFIX + owner);
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<StoredTradingKey>;
    if (typeof parsed.key === "string" && isHex(parsed.key, 32) && typeof parsed.expiry === "number") {
      return { key: parsed.key, expiry: parsed.expiry };
    }
  } catch {
    // fall through
  }
  return null;
}

function wrap(stored: StoredTradingKey): TradingKey {
  const vkey = publicKey(stored.key);
  return {
    vkey,
    keyHash: keyHash(vkey),
    expiry: stored.expiry,
    sign: (txHash) => signTxHash(stored.key, txHash),
    signText: (text) => signText(stored.key, text),
  };
}

/** The trading key this browser holds for an owner, if any. */
export function loadTradingKey(store: KeyStore, owner: string): TradingKey | null {
  const stored = read(store, owner);
  return stored ? wrap(stored) : null;
}

/** Make a new trading key for an owner. It replaces the one held before. */
export function createTradingKey(store: KeyStore, owner: string, expiry: number): TradingKey {
  const stored = { key: newKey(), expiry };
  store.set(TRADING_PREFIX + owner, JSON.stringify(stored));
  return wrap(stored);
}

export function forgetTradingKey(store: KeyStore, owner: string): void {
  store.remove(TRADING_PREFIX + owner);
}

/**
 * Whether this browser can place one-tap trades for an account: it holds the
 * key the account names, and the key has not expired.
 */
export function usableTradingKey(key: TradingKey | null, session: Session | null, now: number): TradingKey | null {
  if (key === null || session === null) return null;
  if (key.keyHash !== session.keyHash || session.expiry <= now) return null;
  return key;
}
