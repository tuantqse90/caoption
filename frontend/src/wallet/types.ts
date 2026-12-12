import type { TxSignature, WalletSnapshot } from "../api/types";

/** What signing a transaction gives back, in the two forms the service takes. */
export type Signed = { witnessSet?: string; signatures?: TxSignature[] };

/** A connected wallet: the owner key of the trader's funds. */
export interface WalletConnection {
  readonly kind: "browser" | "cip30";
  /** "browser", or the wallet's key under window.cardano. */
  readonly id: string;
  /** What to call it on screen. */
  readonly name: string;
  readonly icon?: string;
  /** bech32. */
  readonly address: string;
  /** Payment key hash: the `owner` of everything the service keeps for it. */
  readonly keyHash: string;
  /** What `POST /v1/tx/build` needs to know about the wallet. */
  snapshot(): Promise<WalletSnapshot>;
  /** Sign a transaction the service built. */
  sign(tx: string, txHash: string): Promise<Signed>;
  /**
   * Sign a line of text with the wallet's own key, where the wallet can do
   * that without a transaction: the wallet in this browser.
   */
  signText?(text: string): TxSignature;
}

/** A person said no in their wallet. */
export class WalletDeclined extends Error {
  constructor(message = "You declined in your wallet.") {
    super(message);
    this.name = "WalletDeclined";
  }
}
