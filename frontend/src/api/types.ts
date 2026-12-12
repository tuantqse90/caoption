// The operator service's HTTP API, as docs/init-prompt.md section 5.5 states
// it. Amounts are decimal strings in base units (tUSD 6 decimals, lovelace),
// prices are numbers in USD, times are POSIX milliseconds.

export type Network = "devnet" | "preprod" | "preview" | "mainnet";
export type Side = "higher" | "lower";

export type Health = { ok: true; network: Network; tip: { slot: number; time: number } };

export type Feed = {
  /** "ADA/USD" */
  id: string;
  /** "Cardano" */
  name: string;
  group: string;
  /** Decimals a price of this market is shown with. */
  decimals: number;
  /** What a win adds to the stake, in basis points of it. */
  payoutBps: number;
};

export type Duration = { seconds: number; cutoff: number };

export type Config = {
  network: Network;
  /** Transaction URL prefix of a block explorer; null on a devnet. */
  explorer: string | null;
  tusd: { unit: string; policyId: string; assetName: string; decimals: 6 };
  market: { address: string; scriptHash: string; vaultUnit: string; shareUnit: string; positionUnit: string };
  account: { address: string; scriptHash: string };
  settings: { address: string; policyId: string; paused: boolean };
  params: {
    payoutMinBps: number;
    payoutMaxBps: number;
    minStake: string;
    maxStake: string;
    maxExposureBps: number;
    minLeadMs: number;
    maxDurationMs: number;
    maxQuoteAgeMs: number;
    refundDelayMs: number;
  };
  feeds: Feed[];
  durations: Duration[];
  /** Where the prices come from, to show as it is: "Binance spot", "Simulated". */
  priceSource: string;
  /** How long the price of a wallet-signed trade is held. */
  quoteHoldMs: number;
  faucet: { tusd: string; ada: string | null };
  /** Expected time to a block. */
  blockTimeMs: number;
};

export type PositionState =
  | "sending"
  | "open"
  | "settling"
  | "won"
  | "lost"
  | "tie"
  | "refunded"
  | "failed";

export type Position = {
  /** Opaque and stable for the life of the position. Never parsed: the transactions are `openTx` and `closeTx`. */
  id: string;
  owner: string;
  feed: string;
  side: Side;
  stake: string;
  reserve: string;
  /** stake + reserve: what a win pays. */
  payout: string;
  strike: number;
  openedAt: number;
  expiry: number;
  state: PositionState;
  openTx: string;
  closeTx: string | null;
  closePrice: number | null;
  oneTap: boolean;
};

export type Session = { keyHash: string; expiry: number };

export type Balance = {
  /** Of the address asked about; null when none was given. */
  wallet: { tusd: string; lovelace: string } | null;
  account: { tusd: string; lovelace: string; utxos: number; session: Session | null };
  /** LP shares the address holds. */
  shares: string;
};

export type Vault = {
  liquid: string;
  reserved: string;
  nav: string;
  shares: string;
  sharePrice: number;
  openPositions: number;
  exposureBps: number;
  yourShares: string;
  yourValue: string;
};

export type PricePoint = [t: number, price: number];
export type PriceEvent = { feed: string; price: number; t: number };

export type WalletSnapshot = {
  /** bech32 or hex. */
  changeAddress: string;
  /** CIP-30 `getUtxos()`: CBOR hex. Left out, the service reads the address. */
  utxos?: string[];
  collateral?: string[];
};

export type BuildAction =
  | { action: "account.fund"; params: { amount: string; session: Session } }
  /** `amount`: a decimal string in base units, or "all". */
  | { action: "account.withdraw"; params: { amount: string } }
  /** `fromAccount` of `amount` comes out of the trading account, the rest from the wallet. */
  | { action: "vault.deposit"; params: { amount: string; fromAccount?: string } }
  | { action: "vault.withdraw"; params: { shares: string } }
  | { action: "trade"; params: { feed: string; side: Side; stake: string; duration: number } };

export type BuildRequest = BuildAction & { wallet: WalletSnapshot };

export type BuildResponse = {
  id: string;
  /** The unsigned transaction, CBOR hex. */
  tx: string;
  txHash: string;
  /** After this the service no longer accepts the signature. */
  expiresAt: number;
  summary: unknown;
  /** For `trade`: the position as it will open, with the held entry price. */
  position?: Position;
};

export type TxSignature = { vkey: string; signature: string };

/**
 * The same request, built again: what an answer of 409 `REBUILD` carries when
 * the vault moved between build and submit. The new `txHash` (or `tx`) is
 * signed and submitted under the same `id`.
 */
export type Draft = { id: string; tx: string; txHash: string; expiresAt: number };

export type SubmitRequest = { id: string; witnessSet?: string; signatures?: TxSignature[] };
export type SubmitResponse = { txHash: string; position?: Position };

export type TradeRequest = { owner: string; feed: string; side: Side; stake: string; duration: number };
export type TradeResponse = { id: string; txHash: string; position: Position };
export type TradeSignRequest = { id: string; vkey: string; signature: string };

export type FaucetResponse = { txHash: string; tusd: string; ada: string | null };

export type StreamHandlers = {
  price?: (event: PriceEvent) => void;
  position?: (position: Position) => void;
  balance?: (balance: Balance) => void;
  vault?: (vault: Vault) => void;
  /** The connection opened (true) or dropped (false). */
  status?: (connected: boolean) => void;
};

/**
 * An error the service answered with: `{ error: { code, message } }`.
 *
 * Two codes ask for something other than giving up:
 * - 409 `REBUILD`, with a `draft`: sign the draft and submit again.
 * - 410 `QUOTE_EXPIRED`: the build is gone, ask for a new one.
 */
export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly draft?: Draft;
  constructor(code: string, message: string, status = 400, draft?: Draft) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
    this.draft = draft;
  }
}

/** The draft to sign again, when the service asked for exactly that. */
export function rebuildOf(err: unknown): Draft | null {
  return err instanceof ApiError && err.code === "REBUILD" && err.draft ? err.draft : null;
}

export function isQuoteExpired(err: unknown): boolean {
  return err instanceof ApiError && err.code === "QUOTE_EXPIRED";
}

/** Everything the app asks of the operator service. */
export interface ApiClient {
  /** "http": a real service. "sim": the built-in simulation, no chain. */
  readonly kind: "http" | "sim";
  health(): Promise<Health>;
  config(): Promise<Config>;
  /** Open the event stream; the returned function closes it. */
  stream(owner: string | null, handlers: StreamHandlers): () => void;
  prices(feed: string, seconds: number): Promise<{ feed: string; points: PricePoint[] }>;
  balance(owner: string, address?: string): Promise<Balance>;
  positions(owner: string): Promise<{ open: Position[]; closed: Position[] }>;
  vault(address?: string): Promise<Vault>;
  faucet(address: string): Promise<FaucetResponse>;
  buildTx(request: BuildRequest): Promise<BuildResponse>;
  submitTx(request: SubmitRequest): Promise<SubmitResponse>;
  trade(request: TradeRequest): Promise<TradeResponse>;
  tradeSign(request: TradeSignRequest): Promise<{ position: Position }>;
}
