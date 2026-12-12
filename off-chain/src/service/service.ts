import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import {
  type BuiltTx,
  deserializeAddress,
  keySigner,
  type MeshWallet,
  type Payer,
  pubKeyAddress,
  serializeAddressObj,
  type Signer,
  type UtxoInput,
  YaciProvider,
} from "@meshsdk/core";

import { ed25519 } from "@noble/curves/ed25519";
import { hexToBytes } from "@noble/hashes/utils";

import { type NetworkName, type NodeProvider, topupOnDevnet } from "../node.js";
import { Buckets, type Limits, NO_LIMITS, Window } from "./limits.js";
import { addSample, dayOf, performanceOf, readSamples, type Sample, SAMPLE_EVERY_MS } from "./performance.js";
import { fromChainPrice, keyHashOf, type KeyPair, toChainPrice } from "../oracle/sign.js";
import type { Oracle } from "../oracle/source.js";
import type { Params, SignedPrice } from "../protocol/codec.js";
import {
  claimAmount,
  entryNav,
  exposureOk,
  protocolFee,
  MIN_SHARES,
  quiet,
  reserveFor,
  type Result,
  sharePrice,
  type Side,
} from "../protocol/math.js";
import { chainTime } from "../protocol/settings.js";
import {
  type AccountView,
  type DecidedView,
  outRefId,
  type PositionView,
  type RequestView,
  type SettleResult,
  type Tick,
} from "../protocol/tick.js";
import { Chain } from "./chain.js";
import { DEFAULT_SCHEDULE, type Payout, payoutOf, type PayoutSchedule, volumes, withinBand } from "./payout.js";
import {
  AVATARS,
  type FeedEvent,
  type LeaderRow,
  type LeaderWindow,
  profileMessage,
  Social,
  SocialError,
  WINDOWS,
} from "./social.js";

// The operator service: it quotes prices, builds every transaction a client
// asks for, adds the oracle's and the operator's signatures, submits, and
// settles positions when they expire. Clients only ever sign.

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export type PositionState =
  | "sending"
  | "open"
  | "settling"
  | "won"
  | "lost"
  | "tie"
  | "refunded"
  | "failed";

/** A position as the API reports it. Amounts are strings in base units. */
export type ApiPosition = {
  id: string;
  owner: string;
  feed: string;
  side: Side;
  stake: string;
  reserve: string;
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

type Tracked = ApiPosition & {
  /** The position's UTxO, once its transaction is built. */
  view?: PositionView;
  /** When its opening transaction was seen in a block. */
  confirmedAt?: number;
  /** What a submitted settlement will make of it. */
  outcome?: { state: PositionState; closePrice: number | null };
  /** How many transactions closing it did not land. */
  missed?: number;
  /** Closing it on its own failed: until then it goes through the vault again. */
  noDirectUntil?: number;
  /** The oracle has a price for its expiry: it can be settled. */
  priced?: boolean;
  /** It was reported as late. */
  alerted?: boolean;
};

export type Duration = { seconds: number; cutoff: number };

export type ServiceOptions = {
  tick: Tick;
  provider: NodeProvider;
  /** The operator wallet: pays for one-tap trades, settlements, the faucet. */
  wallet: MeshWallet;
  oracle: Oracle;
  oracleKey: KeyPair;
  networkName: NetworkName;
  durations: Duration[];
  /**
   * The keeper takes the protocol's fees out of the vault when they reach
   * this much (tUSD units), if the operator is the treasury. Left out, or 0:
   * it never does.
   */
  collectAt?: bigint;
  /**
   * How long a transaction the service submits may take to land. A trade gets
   * less: its quote may only be so old (`max_quote_age_ms`) and its round ends.
   */
  ttlMs: number;
  /** The expected time to a block, reported to the UI. */
  blockTimeMs: number;
  /** How long a quote signed by a wallet is held. */
  quoteHoldMs: number;
  /** How long a confirmed transaction stays in the overlay. */
  graceMs: number;
  /** Keep offering a refused transaction until its validity ends (public networks). */
  patient: boolean;
  /** How long a provider read of an address is shared between requests. */
  cacheMs: number;
  /** How often the chain is scanned for positions the service did not open. */
  scanMs: number;
  /**
   * A position still open this long after its expiry is closed on its own,
   * without the vault. So is one whose settlement did not land, at once.
   */
  directAfterMs: number;
  /** How long a decided position waits for a settlement to take it in before one is made for it. */
  takeInAfterMs: number;
  /** A priced position still open this long after its expiry is reported. */
  lateAfterMs: number;
  faucet: { tusd: bigint; ada: bigint[]; everyMs: number };
  /** What a win pays, by a market's volume. Left out: the default schedule. */
  payout?: PayoutSchedule;
  /** Rationing of what the operator pays for. Left out: no limits. */
  limits?: Limits;
  explorer: string | null;
  /**
   * When the instance was launched (POSIX ms). The first shares are minted one
   * for one, so the share price there is 1: the start of the vault's record.
   */
  launchedAt?: number;
  /** Where closed positions and the share price's record are kept between runs. */
  statePath: string;
  log?: (line: string) => void;
};

type Quote = {
  feed: string;
  side: Side;
  stake: bigint;
  reserve: bigint;
  strike: bigint;
  openedAt: number;
  expiry: number;
  until: number;
};

type WalletInput = { changeAddress: string; utxos?: string[] };

type Action =
  | { action: "account.fund"; amount: bigint; session: { keyHash: string; expiry: number } }
  | { action: "account.withdraw"; amount: bigint | "all" }
  /** `fromAccount` of `amount` comes out of the trading account, the rest from the wallet. */
  | { action: "vault.deposit"; amount: bigint; fromAccount: bigint }
  /** Lock shares in a withdrawal request, paid after the delay. */
  | { action: "vault.withdraw"; shares: bigint }
  /** Take a request back; `request` is its id. */
  | { action: "vault.cancel"; request: string }
  /** Take a due request's payment now, at the exit price, signed by its owner. */
  | { action: "vault.claim"; request: string }
  | { action: "trade"; quote: Quote }
  | { action: "onetap"; quote: Quote };

type Draft = {
  id: string;
  spec: Action;
  owner: string;
  /** The wallet that pays and signs; null when the operator pays (one tap). */
  wallet: { address: string; utxos?: string[] } | null;
  built: BuiltTx;
  until: number;
  expiresAt: number;
  vaultId: string | null;
  accountIds: string[];
  positionId: string | null;
  /** For a withdrawal request: from when it can be paid. */
  claimableAt?: number;
};

type Watch =
  | { kind: "open"; positionId: string }
  | { kind: "settle"; positionIds: string[] }
  | { kind: "pay"; owners: string[] }
  | { kind: "collect"; amount: bigint }
  | { kind: "other"; owner: string | null };

/** A withdrawal request as the API reports it. */
export type ApiRequest = {
  id: string;
  shares: string;
  /** What it would be paid now: its part of the vault's free funds. */
  value: string;
  claimableAt: number;
  state: "waiting" | "due";
};

export type Listener = {
  owner: string | null;
  address: string | null;
  send: (event: string, data: unknown) => void;
};

const MAX_BATCH = 6;
/** Positions closed without the vault in one round of the keeper, one transaction each. */
const MAX_DIRECT = 4;
/** After a close without the vault could not be built or sent, the vault is tried again for this long. */
const RETRY_VAULT_MS = 30_000;
/** Withdrawal requests paid in one transaction. */
const MAX_PAYMENTS = 4;
/** A request is paid in a transaction valid from this long after it is due. */
const DUE_MARGIN_MS = 1_000;
/** After this many failed payments the keeper leaves a request to its owner. */
const MAX_PAY_FAILURES = 3;
const REQUEST_ID = /^[0-9a-f]{64}#[0-9]{1,4}$/;
/** A trade's validity ends this long before its quote would be too old. */
const QUOTE_MARGIN_MS = 5_000;
/** How long a wallet has to sign a transaction that is not a trade. */
const WALLET_HOLD_MS = 95_000;
/** Closed positions kept, in memory and between runs: a few days of them. */
const HISTORY_LIMIT = 2_000;
/** A signed profile change is taken this long after it was signed, and no later. */
const PROFILE_FRESH_MS = 600_000;
/** How far back `GET /v1/prices` goes: what the chart can be dragged through. */
export const PRICE_HISTORY_SECONDS = 21_600;
/** ADA a new trading account UTxO starts with: its minimum, with room. */
const ACCOUNT_LOVELACE = 2_500_000n;

const isHex = (text: string) => /^[0-9a-f]+$/i.test(text);

/** A wallet address as bech32, with its payment key hash. Takes bech32 or hex. */
export function normalizeAddress(input: string, networkId: number): { address: string; keyHash: string } {
  const text = input.trim();
  if (isHex(text) && text.length >= 58) {
    const type = parseInt(text.slice(0, 1), 16);
    if (type !== 0 && type !== 2 && type !== 6) {
      throw new ApiError(400, "BAD_ADDRESS", "A wallet (key) address is needed");
    }
    const payment = text.slice(2, 58).toLowerCase();
    const stake = type === 6 ? undefined : text.slice(58, 114).toLowerCase();
    return {
      address: serializeAddressObj(pubKeyAddress(payment, stake, type === 2), networkId),
      keyHash: payment,
    };
  }
  try {
    const parts = deserializeAddress(text);
    if (!parts.pubKeyHash) throw new Error("no payment key");
    return { address: text, keyHash: parts.pubKeyHash };
  } catch {
    throw new ApiError(400, "BAD_ADDRESS", "A wallet (key) address is needed");
  }
}

/**
 * Until when a trade's transaction may land: as long as the protocol lets its
 * quote live (`max_quote_age_ms`), so that a slow block does not cost the
 * trade, and never past the end of its round.
 */
export function tradeUntil(now: number, expiry: number, ttlMs: number, maxQuoteAgeMs: number): number {
  return Math.min(now + Math.min(ttlMs, maxQuoteAgeMs - QUOTE_MARGIN_MS), expiry - 1_000);
}

/** The expiry a trade placed now gets: the next round end at least `cutoff` away. */
export function expiryFor(now: number, duration: Duration): number {
  const period = duration.seconds * 1000;
  return Math.ceil((now + duration.cutoff * 1000) / period) * period;
}

function amount(value: unknown, name: string): bigint {
  if (typeof value !== "string" || !/^[0-9]{1,30}$/.test(value)) {
    throw new ApiError(400, "BAD_AMOUNT", `${name} must be a whole number of base units`);
  }
  const parsed = BigInt(value);
  if (parsed <= 0n) throw new ApiError(400, "BAD_AMOUNT", `${name} must be more than zero`);
  return parsed;
}

/** tUSD units as a figure for the log: 12.50. */
function money(units: bigint): string {
  return `${units / 1_000_000n}.${(units % 1_000_000n).toString().padStart(6, "0").slice(0, 2)}`;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class Service {
  readonly chain: Chain;
  private readonly positions = new Map<string, Tracked>();
  private readonly drafts = new Map<string, Draft>();
  private readonly watching = new Map<string, Watch>();
  private readonly listeners = new Set<Listener>();
  private readonly faucetAt = new Map<string, number>();
  private readonly limits: Limits;
  private readonly faucetGrants: Window;
  private readonly faucetClients: Window;
  private readonly taps: Buckets;
  /** The wallet address last seen for an owner: balance events report it. */
  private readonly addressOf = new Map<string, string>();
  private queue: Promise<unknown> = Promise.resolve();
  private params!: Params;
  private paramsAt = 0;
  private lastScan = 0;
  private batch = MAX_BATCH;
  /** When each decided position waiting for the vault was first seen. */
  private readonly decidedSeen = new Map<string, number>();
  /** When a transaction that only takes decided positions in was last tried. */
  private lastTakeIn = 0;
  /** Whether there may be decided positions for the vault to take in. */
  private lookForDecided = true;
  private walletAddress = "";
  /** The operator's payment key hash: the treasury of an instance it launched. */
  private walletKeyHash = "";
  /** The protocol's fees this service took out of the vault, in all. */
  private feesCollected = 0n;
  /** A collection is on its way to a block: one at a time. */
  private collecting = false;
  private readonly log: (line: string) => void;
  /** The share price over time, oldest first. */
  private sharePrices: Sample[] = [];
  /** How often the keeper failed to pay a withdrawal request, by its id. */
  private readonly payFailures = new Map<string, number>();
  /** Names, the feed everybody sees, and the leaderboard. */
  social = new Social();
  private readonly profileChanges = new Window(6, 3_600_000);
  private readonly schedule: PayoutSchedule;
  /** What the open pages were last told of each market's rate. */
  private readonly payoutsSent = new Map<string, string>();

  private constructor(private readonly options: ServiceOptions) {
    this.chain = new Chain(
      options.tick,
      options.provider,
      options.graceMs,
      options.patient,
      options.cacheMs,
      (line) => this.log(line),
    );
    this.log = options.log ?? (() => {});
    this.limits = options.limits ?? NO_LIMITS;
    this.schedule = options.payout ?? DEFAULT_SCHEDULE;
    this.faucetGrants = new Window(this.limits.faucetPerHour, 3_600_000);
    this.faucetClients = new Window(this.limits.faucetPerClient, 3_600_000);
    this.taps = new Buckets(this.limits.tapBurst, this.limits.tapRefillMs);
  }

  /**
   * Has the operator's ADA run down to what it keeps for settlements and
   * refunds? Then it stops paying for anything a stranger can ask for.
   */
  private async operatorLow(): Promise<boolean> {
    if (this.limits.reserve <= 0n) return false;
    const held = (await this.chain.utxosAt(this.walletAddress)).reduce((sum, u) => sum + u.value.lovelace, 0n);
    return held < this.limits.reserve;
  }

  static async create(options: ServiceOptions): Promise<Service> {
    const service = new Service(options);
    service.walletAddress = await options.wallet.getChangeAddress();
    service.walletKeyHash = deserializeAddress(service.walletAddress).pubKeyHash;
    await options.tick.loadReferenceScripts();
    await service.refreshParams(true);
    service.loadState();
    service.anchorSharePrices();
    await service.scan();
    service.publishPayouts();
    options.oracle.onPrice((feed, point) => {
      service.broadcast("price", { feed, price: point.price, t: point.t });
    });
    return service;
  }

  private get tick(): Tick {
    return this.options.tick;
  }

  /** Run one thing at a time: every build must see the one before it. */
  private locked<T>(run: () => Promise<T>): Promise<T> {
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => {});
    return next;
  }

  private async refreshParams(force = false): Promise<void> {
    if (!force && Date.now() - this.paramsAt < 60_000) return;
    this.params = await this.tick.fetchParams(await this.chain.settings());
    this.paramsAt = Date.now();
  }

  // ------------------------------------------------------------------ state

  private loadState(): void {
    if (!existsSync(this.options.statePath)) return;
    try {
      const saved = JSON.parse(readFileSync(this.options.statePath, "utf-8")) as {
        closed?: ApiPosition[];
        sharePrices?: unknown;
        social?: unknown;
        feesCollected?: unknown;
      };
      if (typeof saved.feesCollected === "string" && /^[0-9]+$/.test(saved.feesCollected)) {
        this.feesCollected = BigInt(saved.feesCollected);
      }
      for (const position of saved.closed ?? []) this.positions.set(position.id, position);
      this.sharePrices = readSamples(saved.sharePrices);
      this.social = Social.from(saved.social);
      // A record from before there was a leaderboard: build it from the trades.
      if (saved.social === undefined) this.social.replay(saved.closed ?? []);
    } catch {
      // A broken state file only loses history.
    }
  }

  /** Start the share price's record at the launch, where the price was 1. */
  private anchorSharePrices(): void {
    const launchedAt = this.options.launchedAt;
    if (launchedAt === undefined || !Number.isFinite(launchedAt)) return;
    const first = this.sharePrices[0];
    if (first === undefined || first[0] > launchedAt) this.sharePrices.unshift([launchedAt, 1]);
  }

  /** Note the share price now and then, for the vault's APY. */
  private async sampleSharePrice(now: number): Promise<void> {
    const last = this.sharePrices[this.sharePrices.length - 1];
    if (last !== undefined && now - last[0] < SAMPLE_EVERY_MS) return;
    const vault = await this.chain.vault();
    const price = sharePrice(vault.liquid + vault.state.reserved, vault.state.shares);
    if (addSample(this.sharePrices, now, price)) this.saveState();
  }

  private saveState(): void {
    const done = [...this.positions.values()].filter((p) => ["won", "lost", "tie", "refunded"].includes(p.state));
    // The oldest go, from memory too: a service that runs for weeks keeps days.
    for (const old of done.slice(0, Math.max(0, done.length - HISTORY_LIMIT))) this.positions.delete(old.id);
    const closed = done.slice(-HISTORY_LIMIT).map((p) => this.publicPosition(p));
    try {
      mkdirSync(dirname(this.options.statePath), { recursive: true });
      writeFileSync(
        this.options.statePath,
        JSON.stringify({
          closed,
          sharePrices: this.sharePrices,
          social: this.social.toJSON(),
          feesCollected: this.feesCollected.toString(),
        }),
      );
    } catch (error) {
      this.log(`Could not save history: ${describe(error)}`);
    }
  }

  private publicPosition(p: Tracked): ApiPosition {
    const { view: _view, confirmedAt: _at, outcome: _outcome, ...rest } = p;
    return rest;
  }

  // ----------------------------------------------------------------- events

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private broadcast(event: string, data: unknown): void {
    for (const listener of this.listeners) listener.send(event, data);
  }

  /** Tell everybody what just happened. */
  private announce(event: FeedEvent | null): void {
    if (event !== null) this.broadcast("feed", event);
  }

  private changed(position: Tracked): void {
    const data = this.publicPosition(position);
    for (const listener of this.listeners) {
      if (listener.owner === position.owner) listener.send("position", data);
    }
  }

  /** Owners whose funds are being reported, and whether they moved again meanwhile. */
  private readonly reporting = new Map<string, { again: boolean }>();

  /**
   * Tell an owner's listeners their funds changed, and everyone the vault did.
   * One report at a time per owner: taps follow each other faster than a
   * report takes, and reports run side by side could arrive out of order and
   * leave an older balance on screen. A change during a report runs it again,
   * so the last one sent is always newer than the last change.
   */
  private async fundsChanged(owner: string | null): Promise<void> {
    const key = owner ?? "";
    const running = this.reporting.get(key);
    if (running !== undefined) {
      running.again = true;
      return;
    }
    const state = { again: false };
    this.reporting.set(key, state);
    try {
      do {
        state.again = false;
        for (const listener of this.listeners) {
          if (owner !== null && listener.owner === owner) {
            const address = listener.address ?? this.addressOf.get(owner);
            listener.send("balance", await this.balance(owner, address));
          }
        }
        // The owner's listeners get the vault with their share and their
        // requests; everyone else the vault alone.
        const shared = await this.vault();
        for (const listener of this.listeners) {
          const address =
            owner !== null && listener.owner === owner ? (listener.address ?? this.addressOf.get(owner)) : undefined;
          listener.send("vault", address ? await this.vault(address) : shared);
        }
      } while (state.again);
    } catch (error) {
      this.log(`Could not report funds: ${describe(error)}`);
    } finally {
      this.reporting.delete(key);
    }
  }

  // ---------------------------------------------------------------- payouts

  /**
   * What a win pays on each market now: by the stakes of its last hour (see
   * payout.ts), and never outside the band the validator holds a reserve to.
   */
  private payouts(now = Date.now()): Map<string, Payout> {
    const p = this.params;
    const band = (bps: number) => withinBand(bps, p.payoutMinBps, p.payoutMaxBps);
    const traded = volumes(this.positions.values(), now, this.schedule.windowMs);
    const all = new Map<string, Payout>();
    for (const feed of this.options.oracle.feeds) {
      const free = payoutOf(this.schedule, traded.get(feed.id) ?? 0n);
      const payoutBps = band(free.payoutBps);
      // A step the band cuts off is no step.
      const next =
        free.next !== null && band(free.next.payoutBps) > payoutBps
          ? { payoutBps: band(free.next.payoutBps), volume: free.next.volume }
          : null;
      all.set(feed.id, { payoutBps, volume: free.volume, next });
    }
    return all;
  }

  private static payoutView(payout: Payout) {
    return {
      payoutBps: payout.payoutBps,
      volume: payout.volume.toString(),
      next:
        payout.next === null ? null : { payoutBps: payout.next.payoutBps, volume: payout.next.volume.toString() },
    };
  }

  /** Tell the open pages which market's rate, or the volume behind it, changed. */
  private publishPayouts(now = Date.now()): void {
    for (const [feed, payout] of this.payouts(now)) {
      const view = Service.payoutView(payout);
      const key = JSON.stringify(view);
      const before = this.payoutsSent.get(feed);
      if (before === key) continue;
      this.payoutsSent.set(feed, key);
      if (before !== undefined) this.broadcast("payout", { feed, ...view });
    }
  }

  // ------------------------------------------------------------------ reads

  config() {
    const { tick, oracle } = this.options;
    const p = this.params;
    const payouts = this.payouts();
    const band = (bps: number) => withinBand(bps, p.payoutMinBps, p.payoutMaxBps);
    return {
      network: this.options.networkName,
      explorer: this.options.explorer,
      priceSource: oracle.source.label,
      oracle: this.options.oracleKey.publicKey,
      tusd: {
        unit: tick.scripts.tusd.unit,
        policyId: tick.scripts.tusd.policyId,
        assetName: tick.scripts.tusd.unit.slice(56),
        decimals: 6,
      },
      market: {
        address: tick.scripts.market.address,
        scriptHash: tick.scripts.market.hash,
        vaultUnit: tick.scripts.market.vaultUnit,
        shareUnit: tick.scripts.market.shareUnit,
        positionUnit: tick.scripts.market.positionUnit,
      },
      account: { address: tick.scripts.account.address, scriptHash: tick.scripts.account.hash },
      settings: {
        address: tick.settingsRef.address,
        policyId: tick.settingsRef.policyId,
        paused: p.paused,
      },
      params: {
        payoutMinBps: p.payoutMinBps,
        payoutMaxBps: p.payoutMaxBps,
        minStake: p.minStake.toString(),
        maxStake: p.maxStake.toString(),
        maxExposureBps: p.maxExposureBps,
        minLeadMs: p.minLeadMs,
        maxDurationMs: p.maxDurationMs,
        maxQuoteAgeMs: p.maxQuoteAgeMs,
        refundDelayMs: p.refundDelayMs,
        withdrawDelayMs: p.withdrawDelayMs,
        autoPayMaxBps: p.autoPayMaxBps,
        // The protocol's part of every stake, set aside in the vault when a
        // position opens, and the key that may take it out.
        protocolFeeBps: p.protocolFeeBps,
        treasury: p.treasury,
      },
      feeds: oracle.feeds.map((f) => ({
        id: f.id,
        name: f.name,
        group: f.group,
        decimals: f.decimals,
        ...Service.payoutView(payouts.get(f.id)!),
      })),
      // How a market's rate follows its volume: `quietBps` with nothing
      // traded in the window, `busyBps` from `fullVolume` on.
      payout: {
        quietBps: band(this.schedule.quietBps),
        busyBps: band(this.schedule.busyBps),
        stepBps: this.schedule.stepBps,
        fullVolume: this.schedule.fullVolume.toString(),
        windowMs: this.schedule.windowMs,
      },
      durations: this.options.durations,
      quoteHoldMs: this.options.quoteHoldMs,
      faucet: {
        tusd: this.options.faucet.tusd.toString(),
        ada:
          this.options.networkName === "devnet"
            ? "30000000"
            : this.options.faucet.ada.length > 0
              ? this.options.faucet.ada.reduce((a, b) => a + b, 0n).toString()
              : null,
      },
      blockTimeMs: this.options.blockTimeMs,
      /** The pictures a profile can wear. */
      avatars: [...AVATARS],
      // From signing a withdrawal request to its payment being due, at most:
      // the time the request has to land, then the notice.
      withdrawWaitMs: this.options.ttlMs + 2_000 + p.withdrawDelayMs,
    };
  }

  async health() {
    const block = await this.options.provider.get("blocks/latest");
    return {
      ok: true,
      network: this.options.networkName,
      tip: { slot: Number(block?.slot), time: Number(block?.time) * 1000 },
      // Priced positions waiting to be closed. `late` should be 0: more means
      // settlements are not landing.
      settlement: this.lateness(Date.now()),
    };
  }

  prices(feed: string, seconds: number) {
    if (this.options.oracle.feed(feed) === undefined) {
      throw new ApiError(404, "NO_FEED", `Unknown feed ${feed}`);
    }
    const points = this.options.oracle.series(feed, Math.min(Math.max(seconds, 1), PRICE_HISTORY_SECONDS));
    return { feed, points: points.map((p) => [p.t, p.price]) };
  }

  /** The account UTxOs of an owner, grouped by datum, the best group first. */
  private async accountGroups(owner: string): Promise<AccountView[][]> {
    const groups = new Map<string, AccountView[]>();
    for (const view of await this.chain.account(owner)) {
      groups.set(view.datum, [...(groups.get(view.datum) ?? []), view]);
    }
    const total = (group: AccountView[]) => group.reduce((sum, u) => sum + u.tusd, 0n);
    const now = Date.now();
    return [...groups.values()].sort((a, b) => {
      const liveA = a[0]!.account.sessionExpiry > now ? 1 : 0;
      const liveB = b[0]!.account.sessionExpiry > now ? 1 : 0;
      if (liveA !== liveB) return liveB - liveA;
      return total(b) > total(a) ? 1 : total(b) < total(a) ? -1 : 0;
    });
  }

  async balance(owner: string, address?: string) {
    const { tick } = this.options;
    const groups = await this.accountGroups(owner);
    const all = groups.flat();
    const current = groups[0]?.[0]?.account;
    let wallet: { tusd: string; lovelace: string } | null = null;
    let shares = 0n;
    if (address) {
      const { address: bech32, keyHash } = normalizeAddress(address, tick.networkId);
      if (keyHash === owner) this.addressOf.set(owner, bech32);
      const utxos = await this.chain.utxosAt(bech32);
      const sum = (unit: string) => utxos.reduce((total, u) => total + (u.value[unit] ?? 0n), 0n);
      wallet = { tusd: sum(tick.scripts.tusd.unit).toString(), lovelace: sum("lovelace").toString() };
      shares = sum(tick.scripts.market.shareUnit);
    }
    // Stakes of one-tap trades that are built and waiting for the trading
    // key's signature are spoken for: they do not count as available. Without
    // this, a balance reported between two quick taps would give back on
    // screen the stake the second tap has just taken.
    const now = Date.now();
    let held = 0n;
    for (const draft of this.drafts.values()) {
      if (draft.owner === owner && draft.spec.action === "onetap" && now <= draft.expiresAt) {
        held += draft.spec.quote.stake;
      }
    }
    const inAccount = all.reduce((sum, u) => sum + u.tusd, 0n);
    return {
      wallet,
      account: {
        tusd: (inAccount > held ? inAccount - held : 0n).toString(),
        lovelace: all.reduce((sum, u) => sum + u.utxo.value.lovelace, 0n).toString(),
        utxos: all.length,
        session:
          current && current.sessionExpiry > Date.now()
            ? { keyHash: current.session, expiry: current.sessionExpiry }
            : null,
      },
      shares: shares.toString(),
    };
  }

  listPositions(owner: string) {
    const mine = [...this.positions.values()].filter((p) => p.owner === owner);
    const live = (p: Tracked) => p.state === "sending" || p.state === "open" || p.state === "settling";
    return {
      open: mine.filter(live).map((p) => this.publicPosition(p)),
      closed: mine
        .filter((p) => !live(p) && p.state !== "failed")
        .sort((a, b) => b.expiry - a.expiry)
        .slice(0, 100)
        .map((p) => this.publicPosition(p)),
    };
  }

  /**
   * The vault, and with an address that wallet's share of it. Three prices:
   * what the vault reports (`sharePrice`), what a deposit pays (`entryPrice`,
   * open positions counted as won) and what a withdrawal is paid (`exitPrice`,
   * open positions counted as lost).
   */
  async vault(address?: string) {
    const { tick } = this.options;
    const vault = await this.chain.vault();
    const { liquid } = vault;
    const { shares, reserved } = vault.state;
    const nav = liquid + reserved;
    const now = Date.now();
    let bech32: string | null = null;
    let yourShares = 0n;
    let requests: ApiRequest[] = [];
    if (address) {
      const normal = normalizeAddress(address, tick.networkId);
      bech32 = normal.address;
      const utxos = await this.chain.utxosAt(bech32, tick.scripts.market.shareUnit);
      yourShares = utxos.reduce((sum, u) => sum + (u.value[tick.scripts.market.shareUnit] ?? 0n), 0n);
      requests = (await this.chain.requests())
        .filter((r) => r.withdrawal.owner === normal.keyHash)
        .sort((a, b) => a.withdrawal.claimableAt - b.withdrawal.claimableAt)
        .map((r) => ({
          id: outRefId(r.utxo),
          shares: r.withdrawal.shares.toString(),
          value: claimAmount(liquid, shares, r.withdrawal.shares).toString(),
          claimableAt: r.withdrawal.claimableAt,
          state: now >= r.withdrawal.claimableAt + DUE_MARGIN_MS ? "due" : "waiting",
        }));
    }
    const price = sharePrice(nav, shares);
    return {
      /** Whose share `yourShares`, `yourValue` and `requests` are; null: nobody's. */
      address: bech32,
      liquid: liquid.toString(),
      reserved: reserved.toString(),
      nav: nav.toString(),
      shares: shares.toString(),
      sharePrice: price,
      entryPrice: sharePrice(entryNav(liquid, reserved, this.params.payoutMinBps), shares),
      exitPrice: sharePrice(liquid, shares),
      /** Whether a due request is paid without its owner right now. */
      autoPay: quiet(liquid, reserved, this.params.autoPayMaxBps),
      // The protocol's fees: what the vault UTxO holds of them now (not the
      // providers', and in none of the figures above), and what this service
      // has taken out for the treasury so far.
      fees: vault.state.fees.toString(),
      feesCollected: this.feesCollected.toString(),
      protocolFeeBps: this.params.protocolFeeBps,
      performance: performanceOf(this.sharePrices, now, price),
      day: {
        ...dayOf(this.positions.values(), now, this.params.protocolFeeBps),
        bots: this.social.botTrades(now),
      },
      openPositions: [...this.positions.values()].filter(
        (p) => p.state === "open" || p.state === "sending" || p.state === "settling",
      ).length,
      exposureBps: nav === 0n ? 0 : Number((reserved * 10_000n) / nav),
      yourShares: yourShares.toString(),
      yourValue: claimAmount(liquid, shares, yourShares).toString(),
      requests,
    };
  }

  /** A withdrawal request of `owner`'s, by its id. */
  private async requestOf(owner: string, id: string): Promise<RequestView> {
    const found = (await this.chain.requests()).find((r) => outRefId(r.utxo) === id);
    if (found === undefined) {
      throw new ApiError(404, "NO_REQUEST", "This withdrawal is not waiting any more: it was paid or cancelled.");
    }
    if (found.withdrawal.owner !== owner) {
      throw new ApiError(403, "NOT_YOURS", "This withdrawal belongs to another wallet");
    }
    return found;
  }

  // ----------------------------------------------------------------- quotes

  private async quote(input: {
    feed: unknown;
    side: unknown;
    stake: unknown;
    duration: unknown;
    /** The least rate the caller takes: what its screen showed. */
    minPayoutBps?: unknown;
  }): Promise<Quote> {
    await this.refreshParams();
    const p = this.params;
    const feed = this.options.oracle.feed(String(input.feed));
    if (feed === undefined) throw new ApiError(404, "NO_FEED", `Unknown feed ${String(input.feed)}`);
    if (input.side !== "higher" && input.side !== "lower") {
      throw new ApiError(400, "BAD_SIDE", "side is higher or lower");
    }
    const duration = this.options.durations.find((d) => d.seconds === Number(input.duration));
    if (duration === undefined) throw new ApiError(400, "BAD_DURATION", "Unknown duration");
    const stake = amount(input.stake, "stake");
    if (stake < p.minStake || stake > p.maxStake) {
      throw new ApiError(400, "STAKE_LIMIT", "The stake is outside the allowed range");
    }
    if (p.paused) throw new ApiError(503, "PAUSED", "Trading is paused");

    const now = Date.now();
    const price = this.options.oracle.latest(feed.id, now);
    if (price === null) throw new ApiError(503, "NO_PRICE", "No fresh price for this market");
    const expiry = expiryFor(now, duration);
    const until = tradeUntil(now, expiry, this.options.ttlMs, p.maxQuoteAgeMs);
    if (until - now < 3_000) throw new ApiError(409, "TOO_LATE", "This round is closing");

    // The rate of this market at this moment. A page that showed a higher one
    // is told, and nothing is built: nobody is paid less than they saw.
    const { payoutBps } = this.payouts(now).get(feed.id)!;
    if (input.minPayoutBps !== undefined && input.minPayoutBps !== null) {
      const least = Number(input.minPayoutBps);
      if (!Number.isFinite(least) || least < 0) throw new ApiError(400, "BAD_PAYOUT", "minPayoutBps is a number");
      if (payoutBps < least) {
        throw new ApiError(409, "PAYOUT_MOVED", `This market now pays ${payoutBps / 100}% on a win. Tap again to trade at it.`);
      }
    }
    const reserve = reserveFor(stake, payoutBps);
    const vault = await this.chain.vault();
    // The vault puts up the reserve and sets the protocol's fee aside.
    const fee = protocolFee(stake, p.protocolFeeBps);
    if (reserve + fee > vault.liquid) {
      throw new ApiError(409, "VAULT_FULL", "The vault cannot cover this trade right now");
    }
    if (!exposureOk(vault.state.reserved + reserve, vault.liquid + vault.state.reserved, p.maxExposureBps)) {
      throw new ApiError(409, "VAULT_FULL", "The vault's exposure limit is reached, try a smaller amount");
    }
    return {
      feed: feed.id,
      side: input.side,
      stake,
      reserve,
      strike: toChainPrice(price.price),
      openedAt: now,
      expiry,
      until,
    };
  }

  // ----------------------------------------------------------------- builds

  /** The UTxOs a wallet-paid build may use: the wallet's own list, or ours. */
  private async payer(wallet: { address: string; utxos?: string[] }): Promise<Payer> {
    const utxos: UtxoInput[] =
      wallet.utxos && wallet.utxos.length > 0 ? wallet.utxos : await this.chain.utxosAt(wallet.address);
    return { changeAddress: wallet.address, utxos };
  }

  /**
   * As few of an owner's account UTxOs as hold `needed`. Those of the trading
   * key that lasts longest come first: what is left over goes back under the
   * first one's datum, and so stays usable for one tap.
   */
  private async accountCovering(owner: string, needed: bigint): Promise<AccountView[]> {
    const all = (await this.chain.account(owner)).sort(
      (a, b) => b.account.sessionExpiry - a.account.sessionExpiry || (b.tusd > a.tusd ? 1 : b.tusd < a.tusd ? -1 : 0),
    );
    const picked: AccountView[] = [];
    let held = 0n;
    for (const utxo of all) {
      if (held >= needed) break;
      picked.push(utxo);
      held += utxo.tusd;
    }
    if (held < needed) throw new ApiError(409, "NO_FUNDS", "The trading account does not hold that much");
    return picked;
  }

  /** Build (or build again) the transaction of a draft on the current state. */
  private async build(draft: Omit<Draft, "built" | "until" | "vaultId" | "accountIds"> & Partial<Draft>): Promise<Draft> {
    const { tick } = this.options;
    const after = this.chain.after();
    const until = Date.now() + this.options.ttlMs;
    const spec = draft.spec;
    let built: BuiltTx;
    let vaultId: string | null = null;
    let accountIds: string[] = [];
    let txUntil = until;
    let claimableAt: number | undefined;

    if (spec.action === "onetap") {
      const groups = await this.accountGroups(draft.owner);
      const now = Date.now();
      const group = groups.find(
        (g) => g[0]!.account.sessionExpiry > now && g.reduce((s, u) => s + u.tusd, 0n) >= spec.quote.stake,
      );
      if (group === undefined) {
        throw new ApiError(409, "NO_FUNDS", "The trading account does not hold enough for this trade");
      }
      const vault = await this.chain.vault();
      const opened = await tick.open({
        payer: this.walletAddress,
        after,
        source: { kind: "account", utxos: group, signer: "session" },
        ...spec.quote,
        oracleKeyHash: this.options.oracleKey.keyHash,
        vault,
        settings: await this.chain.settings(),
      });
      built = opened.built;
      vaultId = outRefId(vault.utxo);
      accountIds = group.map((u) => outRefId(u.utxo));
      txUntil = spec.quote.until;
    } else {
      const wallet = draft.wallet!;
      const payer = await this.payer(wallet);
      const common = { payer, after, until };
      if (spec.action === "account.fund") {
        built = await tick.accountFund({
          ...common,
          account: { owner: draft.owner, session: spec.session.keyHash, sessionExpiry: spec.session.expiry },
          amount: spec.amount,
          lovelace: ACCOUNT_LOVELACE,
        });
      } else if (spec.action === "account.withdraw") {
        const utxos = await this.chain.account(draft.owner);
        built = await tick.accountWithdraw({ ...common, utxos, amount: spec.amount });
        accountIds = utxos.map((u) => outRefId(u.utxo));
      } else if (spec.action === "vault.deposit") {
        const vault = await this.chain.vault();
        // Money in the trading account can go straight into the vault: the
        // same transaction takes it out, and the owner signs once.
        const utxos = spec.fromAccount > 0n ? await this.accountCovering(draft.owner, spec.fromAccount) : [];
        built = await tick.vaultDeposit({
          ...common,
          amount: spec.amount,
          vault,
          settings: await this.chain.settings(),
          ...(utxos.length > 0 ? { account: { utxos, amount: spec.fromAccount } } : {}),
        });
        vaultId = outRefId(vault.utxo);
        accountIds = utxos.map((u) => outRefId(u.utxo));
      } else if (spec.action === "vault.withdraw") {
        // Not paid now: the shares are locked in a request, and its wait
        // starts when this transaction can last land.
        const vault = await this.chain.vault();
        const requested = await tick.vaultRequest({
          ...common,
          owner: draft.owner,
          to: wallet.address,
          shares: spec.shares,
          vault,
          settings: await this.chain.settings(),
        });
        built = requested.built;
        claimableAt = requested.withdrawal.claimableAt;
        vaultId = outRefId(vault.utxo);
      } else if (spec.action === "vault.cancel") {
        const vault = await this.chain.vault();
        const request = await this.requestOf(draft.owner, spec.request);
        built = await tick.vaultCancel({ ...common, requests: [request], vault });
        vaultId = outRefId(vault.utxo);
      } else if (spec.action === "vault.claim") {
        const vault = await this.chain.vault();
        const request = await this.requestOf(draft.owner, spec.request);
        const from = request.withdrawal.claimableAt + DUE_MARGIN_MS;
        if ((await chainTime(this.options.provider)) < from) {
          throw new ApiError(409, "NOT_DUE", "This withdrawal is not due yet");
        }
        const claimed = await tick.vaultClaim({
          ...common,
          requests: [request],
          from,
          vault,
          settings: await this.chain.settings(),
        });
        built = claimed.built;
        vaultId = outRefId(vault.utxo);
      } else {
        const vault = await this.chain.vault();
        const opened = await tick.open({
          payer,
          after,
          source: { kind: "wallet", address: wallet.address, owner: draft.owner },
          ...spec.quote,
          oracleKeyHash: this.options.oracleKey.keyHash,
          vault,
          settings: await this.chain.settings(),
        });
        built = opened.built;
        vaultId = outRefId(vault.utxo);
        txUntil = spec.quote.until;
      }
    }
    return { ...(draft as Draft), built, until: txUntil, vaultId, accountIds, claimableAt };
  }

  private async wrap<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(400, "BUILD_FAILED", describe(error));
    }
  }

  /** The position a trade's transaction opens, as the API reports it. */
  private positionOf(draft: Draft, quote: Quote, oneTap: boolean): Tracked {
    const output = draft.built.outputs.find((o) => o.label === "position");
    if (output === undefined) throw new Error("The transaction has no position output");
    return {
      // The id is fixed when the trade is first built and survives a rebuild.
      id: draft.positionId ?? outRefId(output),
      owner: draft.owner,
      feed: quote.feed,
      side: quote.side,
      stake: quote.stake.toString(),
      reserve: quote.reserve.toString(),
      payout: (quote.stake + quote.reserve).toString(),
      strike: fromChainPrice(quote.strike),
      openedAt: quote.openedAt,
      expiry: quote.expiry,
      state: "sending",
      openTx: draft.built.txHash,
      closeTx: null,
      closePrice: null,
      oneTap,
      view: this.tick.positionView(output) ?? undefined,
    };
  }

  private track(draft: Draft, quote: Quote, oneTap: boolean): Tracked {
    const position = this.positionOf(draft, quote, oneTap);
    this.positions.set(position.id, position);
    return position;
  }

  private draftInfo(draft: Draft) {
    return { id: draft.id, tx: draft.built.tx, txHash: draft.built.txHash, expiresAt: draft.expiresAt };
  }

  // --------------------------------------------------------- wallet-signed

  /** Build a transaction for a wallet to sign. */
  buildWalletTx(body: { action?: unknown; params?: Record<string, unknown>; wallet?: WalletInput }) {
    return this.locked(() =>
      this.wrap(async () => {
        const params = body.params ?? {};
        if (!body.wallet?.changeAddress) throw new ApiError(400, "BAD_WALLET", "wallet.changeAddress is needed");
        const { address, keyHash } = normalizeAddress(body.wallet.changeAddress, this.tick.networkId);
        let spec: Action;
        // The wallet has this long to sign; what is left is for the block.
        let hold = Math.min(this.options.ttlMs - 5_000, WALLET_HOLD_MS);
        switch (body.action) {
          case "account.fund": {
            const session = params.session as { keyHash?: unknown; expiry?: unknown } | undefined;
            if (typeof session?.keyHash !== "string" || !/^[0-9a-f]{56}$/.test(session.keyHash)) {
              throw new ApiError(400, "BAD_SESSION", "session.keyHash is a 28-byte key hash");
            }
            const expiry = Number(session.expiry);
            if (!Number.isSafeInteger(expiry) || expiry <= Date.now()) {
              throw new ApiError(400, "BAD_SESSION", "session.expiry must be in the future");
            }
            spec = {
              action: "account.fund",
              amount: amount(params.amount, "amount"),
              session: { keyHash: session.keyHash, expiry },
            };
            break;
          }
          case "account.withdraw":
            spec = {
              action: "account.withdraw",
              amount: params.amount === "all" ? "all" : amount(params.amount, "amount"),
            };
            break;
          case "vault.deposit": {
            const total = amount(params.amount, "amount");
            const fromAccount = params.fromAccount === undefined ? 0n : amount(params.fromAccount, "fromAccount");
            if (fromAccount > total) throw new ApiError(400, "BAD_AMOUNT", "fromAccount is at most amount");
            spec = { action: "vault.deposit", amount: total, fromAccount };
            break;
          }
          case "vault.withdraw": {
            const shares = amount(params.shares, "shares");
            if (shares < MIN_SHARES) {
              throw new ApiError(400, "BAD_AMOUNT", "A withdrawal is at least 1 share");
            }
            spec = { action: "vault.withdraw", shares };
            break;
          }
          case "vault.cancel":
          case "vault.claim": {
            const request = String(params.request ?? "");
            if (!REQUEST_ID.test(request)) throw new ApiError(400, "BAD_REQUEST", "request is a withdrawal's id");
            spec = { action: body.action, request };
            break;
          }
          case "trade": {
            const quote = await this.quote(params as never);
            spec = { action: "trade", quote };
            hold = Math.min(this.options.quoteHoldMs, quote.until - quote.openedAt - 2_000);
            break;
          }
          default:
            throw new ApiError(400, "BAD_ACTION", `Unknown action ${String(body.action)}`);
        }
        const draft = await this.build({
          id: randomUUID(),
          spec,
          owner: keyHash,
          wallet: { address, utxos: body.wallet.utxos },
          expiresAt: Date.now() + hold,
          positionId: null,
        });
        this.drafts.set(draft.id, draft);
        this.addressOf.set(keyHash, address);
        const summary: Record<string, unknown> = { action: spec.action, fee: draft.built.fee.toString() };
        if (draft.claimableAt !== undefined) summary.claimableAt = draft.claimableAt;
        if (spec.action !== "trade") return { ...this.draftInfo(draft), summary };
        // The position as it will open, at the price held for this draft. It
        // is tracked once the wallet has signed.
        const preview = this.positionOf(draft, spec.quote, false);
        draft.positionId = preview.id;
        return { ...this.draftInfo(draft), summary, position: this.publicPosition(preview) };
      }),
    );
  }

  /** Add the wallet's signature to a draft and submit it. */
  submitWalletTx(body: { id?: unknown; witnessSet?: unknown; signatures?: unknown }) {
    return this.locked(async () => {
      const draft = this.drafts.get(String(body.id));
      if (draft === undefined || draft.spec.action === "onetap") {
        throw new ApiError(404, "NO_DRAFT", "Unknown or finished transaction");
      }
      const position = await this.finish(draft, body);
      return { txHash: draft.built.txHash, ...(position ? { position } : {}) };
    });
  }

  // ---------------------------------------------------------------- one tap

  /** Quote and build a trade from the owner's trading account. */
  tradeOneTap(body: {
    owner?: unknown;
    feed?: unknown;
    side?: unknown;
    stake?: unknown;
    duration?: unknown;
    minPayoutBps?: unknown;
  }) {
    return this.locked(() =>
      this.wrap(async () => {
        const owner = String(body.owner ?? "");
        if (!/^[0-9a-f]{56}$/.test(owner)) throw new ApiError(400, "BAD_OWNER", "owner is a 28-byte key hash");
        const pending = [...this.drafts.values()].filter((d) => d.owner === owner).length;
        if (pending > 20) throw new ApiError(429, "TOO_MANY", "Too many trades waiting for a signature");
        // The steps below read the operator's UTxOs, the vault and the account
        // one after the other. Asked for together, the three reads cost one
        // round trip to the provider: each later step finds its answer waiting.
        if (this.options.cacheMs > 0) {
          void Promise.allSettled([
            this.chain.utxosAt(this.walletAddress),
            this.chain.vault(),
            this.accountGroups(owner),
          ]);
        }
        // The operator pays the fee of a one-tap trade: ration them per owner.
        if (await this.operatorLow()) {
          throw new ApiError(
            503,
            "OPERATOR_LOW",
            "One tap is paused: the operator is low on ADA for fees. Turn one tap off to trade from your wallet.",
          );
        }
        if (!this.taps.take(owner)) {
          throw new ApiError(429, "SLOW_DOWN", "That is a lot of trades at once. Wait a few seconds and tap again.");
        }
        const quote = await this.quote(body as never);
        const draft = await this.build({
          id: randomUUID(),
          spec: { action: "onetap", quote },
          owner,
          wallet: null,
          // The trading key signs at once; a draft left alone dies quickly.
          expiresAt: Date.now() + 15_000,
          positionId: null,
        });
        const position = this.track(draft, quote, true);
        draft.positionId = position.id;
        this.drafts.set(draft.id, draft);
        this.changed(position);
        return { id: draft.id, txHash: draft.built.txHash, position: this.publicPosition(position) };
      }),
    );
  }

  /** Add the trading key's signature to a one-tap draft and submit it. */
  signOneTap(body: { id?: unknown; vkey?: unknown; signature?: unknown }) {
    return this.locked(async () => {
      const draft = this.drafts.get(String(body.id));
      if (draft === undefined || draft.spec.action !== "onetap") {
        throw new ApiError(404, "NO_DRAFT", "Unknown or finished trade");
      }
      const position = await this.finish(draft, {
        signatures: [{ vkey: body.vkey, signature: body.signature }],
      });
      return { position };
    });
  }

  // ----------------------------------------------------------------- submit

  private dropDraft(draft: Draft): void {
    this.drafts.delete(draft.id);
    const position = draft.positionId ? this.positions.get(draft.positionId) : undefined;
    if (position !== undefined && position.state === "sending") {
      position.state = "failed";
      this.changed(position);
      this.positions.delete(position.id);
    }
  }

  private async stale(draft: Draft): Promise<boolean> {
    if (draft.built.inputs.some((input) => this.chain.isSpent(outRefId(input)))) return true;
    if (draft.vaultId !== null && outRefId((await this.chain.vault()).utxo) !== draft.vaultId) return true;
    return false;
  }

  /** Sign a draft with what the client sent and what the service holds, and submit. */
  private async finish(
    draft: Draft,
    body: { witnessSet?: unknown; signatures?: unknown },
  ): Promise<ApiPosition | null> {
    if (Date.now() > draft.expiresAt) {
      this.dropDraft(draft);
      throw new ApiError(410, "QUOTE_EXPIRED", "The quote ran out. Ask for a new one.");
    }
    if (await this.stale(draft)) {
      try {
        const rebuilt = await this.build(draft);
        draft.built = rebuilt.built;
        draft.until = rebuilt.until;
        draft.vaultId = rebuilt.vaultId;
        draft.accountIds = rebuilt.accountIds;
        draft.claimableAt = rebuilt.claimableAt;
      } catch (error) {
        this.dropDraft(draft);
        throw error instanceof ApiError ? error : new ApiError(409, "BUILD_FAILED", describe(error));
      }
      const position = draft.positionId ? this.positions.get(draft.positionId) : undefined;
      if (position !== undefined) {
        const output = draft.built.outputs.find((o) => o.label === "position");
        position.openTx = draft.built.txHash;
        position.view = output ? (this.tick.positionView(output) ?? undefined) : undefined;
      }
      throw new ApiError(409, "REBUILD", "The vault moved. Sign again.", { draft: this.draftInfo(draft) });
    }

    const signers: Signer[] = [];
    const spec = draft.spec;
    if (spec.action === "onetap") signers.push(this.options.wallet);
    if (spec.action === "onetap" || spec.action === "trade") {
      signers.push(keySigner(this.options.oracleKey.secretKey));
    }
    const given = Array.isArray(body.signatures) ? body.signatures : [];
    const signatures = given
      .filter((s): s is { vkey: string; signature: string } =>
        typeof s?.vkey === "string" && typeof s?.signature === "string",
      )
      .map((s) => ({ vkey: s.vkey.toLowerCase(), signature: s.signature.toLowerCase() }));
    if (signatures.length > 0) signers.push(async () => signatures);

    try {
      if (typeof body.witnessSet === "string" && body.witnessSet.length > 0) {
        await draft.built.addWitnesses(body.witnessSet);
      }
      if (signers.length > 0) await draft.built.sign({ signers, partial: true });
    } catch (error) {
      throw new ApiError(400, "BAD_SIGNATURE", `The signature was not accepted: ${describe(error)}`);
    }
    if (draft.built.missing.length > 0) {
      throw new ApiError(400, "MISSING_SIGNATURE", "A required signature is missing");
    }

    try {
      await this.chain.submit(draft.built, draft.until);
    } catch (error) {
      this.dropDraft(draft);
      throw new ApiError(502, "SUBMIT_FAILED", `The network refused the transaction: ${describe(error)}`);
    }
    this.drafts.delete(draft.id);

    let position: Tracked | undefined;
    if (spec.action === "trade") {
      position = this.track(draft, spec.quote, false);
    } else if (draft.positionId !== null) {
      position = this.positions.get(draft.positionId);
    }
    if (position !== undefined) {
      position.openTx = draft.built.txHash;
      this.watching.set(draft.built.txHash, { kind: "open", positionId: position.id });
      this.changed(position);
      this.announce(this.social.opened(position, Date.now()));
    } else {
      this.watching.set(draft.built.txHash, { kind: "other", owner: draft.owner });
      if (spec.action === "vault.deposit") {
        this.announce(this.social.deposited(draft.owner, spec.amount, draft.built.txHash, Date.now()));
      }
    }
    void this.fundsChanged(draft.owner);
    return position ? this.publicPosition(position) : null;
  }

  // ----------------------------------------------------------------- faucet

  /** Operator-paid: test tUSD, and test ADA where there is some to give. */
  faucet(body: { address?: unknown }, client = "local") {
    return this.locked(() =>
      this.wrap(async () => {
        const { address, keyHash } = normalizeAddress(String(body.address ?? ""), this.tick.networkId);
        const last = this.faucetAt.get(address) ?? 0;
        if (Date.now() - last < this.options.faucet.everyMs) {
          throw new ApiError(429, "FAUCET_WAIT", "This address was funded a moment ago. Try again later.");
        }
        // New addresses cost nothing to make, so the address alone is no limit:
        // ration by who is asking, and overall.
        if (!this.faucetClients.allows(client) || !this.faucetGrants.allows("all")) {
          throw new ApiError(429, "FAUCET_BUSY", "The faucet has given out its share for this hour. Try again later.");
        }
        if (await this.operatorLow()) {
          throw new ApiError(503, "OPERATOR_LOW", "The faucet is paused: the operator is low on ADA.");
        }
        this.faucetClients.record(client);
        this.faucetGrants.record("all");
        this.faucetAt.set(address, Date.now());
        const given = await this.give(address, keyHash, this.options.faucet.tusd, true);
        return { ...given, tusd: this.options.faucet.tusd.toString() };
      }),
    );
  }

  /**
   * Test funds for the service's own bots: the faucet's transaction without
   * its ration, since the bots' pace is the operator's own choice. There is no
   * HTTP route to this.
   */
  grant(address: string, tusd: bigint) {
    return this.locked(() =>
      this.wrap(async () => {
        const normal = normalizeAddress(address, this.tick.networkId);
        return this.give(normal.address, normal.keyHash, tusd, false);
      }),
    );
  }

  /**
   * Mint test tUSD to an address, with test ADA when it holds next to none.
   * A devnet's own ADA faucet costs nothing, so there a person always gets
   * some (`freely`); a bot only when it is short.
   */
  private async give(
    address: string,
    keyHash: string,
    tusd: bigint,
    freely: boolean,
  ): Promise<{ txHash: string; ada: string | null }> {
    let ada: string | null = null;
    const sendAda: bigint[] = [];
    const { provider } = this.options;
    if (provider instanceof YaciProvider) {
      // The devnet has its own ADA faucet: one output for fees, one that
      // can serve as collateral.
      const short =
        freely || (await this.chain.utxosAt(address)).reduce((s, u) => s + u.value.lovelace, 0n) < 20_000_000n;
      if (short) {
        await topupOnDevnet(provider, address, "20");
        await topupOnDevnet(provider, address, "10");
        ada = "30000000";
      }
    } else if (this.options.faucet.ada.length > 0) {
      const held = (await this.chain.utxosAt(address)).reduce((s, u) => s + u.value.lovelace, 0n);
      if (held < 5_000_000n) {
        sendAda.push(...this.options.faucet.ada);
        ada = sendAda.reduce((a, b) => a + b, 0n).toString();
      }
    }
    const until = Date.now() + this.options.ttlMs;
    const built = await this.tick.faucet({
      payer: this.walletAddress,
      after: this.chain.after(),
      until,
      to: address,
      amount: tusd,
      ada: sendAda,
    });
    await built.sign({ signers: [this.options.wallet] });
    await this.chain.submit(built, until);
    this.watching.set(built.txHash, { kind: "other", owner: keyHash });
    void this.fundsChanged(keyHash);
    return { txHash: built.txHash, ada };
  }

  // ----------------------------------------------------------------- social

  /** The ADA the operator holds: what pays for one-tap trades and settlements. */
  async operatorLovelace(): Promise<bigint> {
    return (await this.chain.utxosAt(this.walletAddress)).reduce((sum, u) => sum + u.value.lovelace, 0n);
  }

  /** What is open on each side of each market, everybody's stakes together. */
  book(): Record<string, { higher: bigint; lower: bigint }> {
    const book: Record<string, { higher: bigint; lower: bigint }> = {};
    for (const p of this.positions.values()) {
      if (p.state !== "open" && p.state !== "sending") continue;
      const sides = (book[p.feed] ??= { higher: 0n, lower: 0n });
      sides[p.side] += BigInt(p.stake);
    }
    return book;
  }

  /**
   * What everybody sees: the latest events and the leaderboard. With an owner,
   * also their profile and their own rows, wherever they rank.
   */
  socialOf(owner?: string) {
    const now = Date.now();
    const per = <T>(read: (window: LeaderWindow) => T) =>
      Object.fromEntries(WINDOWS.map((window) => [window, read(window)])) as Record<LeaderWindow, T>;
    return {
      feed: this.social.recent(),
      leaders: per<LeaderRow[]>((window) => this.social.leaders(window, now)),
      you:
        owner === undefined
          ? null
          : {
              ...this.social.profile(owner),
              rows: per<LeaderRow | null>((window) => this.social.rowOf(owner, window, now)),
            },
      /** Apps listening right now. */
      online: this.listeners.size,
      /** Owners with a trade on record. */
      players: this.social.players,
      /** How many of the names are the service's own bots. */
      bots: this.social.botCount,
    };
  }

  /**
   * Change an owner's name and picture. The change is signed, over
   * `profileMessage`, by the owner's own key or by the trading key the
   * owner's account names on chain: either shows the owner is asking.
   */
  async setProfile(body: {
    owner?: unknown;
    name?: unknown;
    avatar?: unknown;
    issuedAt?: unknown;
    vkey?: unknown;
    signature?: unknown;
  }) {
    const owner = String(body.owner ?? "");
    if (!/^[0-9a-f]{56}$/.test(owner)) throw new ApiError(400, "BAD_OWNER", "owner is a 28-byte key hash");
    const vkey = String(body.vkey ?? "").toLowerCase();
    const signature = String(body.signature ?? "").toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(vkey) || !/^[0-9a-f]{128}$/.test(signature)) {
      throw new ApiError(400, "BAD_SIGNATURE", "vkey and signature are an Ed25519 key and signature in hex");
    }
    const issuedAt = Number(body.issuedAt);
    const now = Date.now();
    if (!Number.isSafeInteger(issuedAt) || Math.abs(now - issuedAt) > PROFILE_FRESH_MS) {
      throw new ApiError(400, "STALE", "This change was signed too long ago. Try again.");
    }
    if (issuedAt <= this.social.profileAt(owner)) {
      throw new ApiError(409, "STALE", "A newer change is already in place");
    }
    const message = new TextEncoder().encode(
      profileMessage(owner, issuedAt, String(body.avatar ?? ""), String(body.name ?? "")),
    );
    let valid = false;
    try {
      valid = ed25519.verify(hexToBytes(signature), message, hexToBytes(vkey));
    } catch {
      valid = false;
    }
    if (!valid) throw new ApiError(400, "BAD_SIGNATURE", "The signature does not match");
    const signer = keyHashOf(vkey);
    if (signer !== owner) {
      const session = (await this.accountGroups(owner))[0]?.[0]?.account;
      if (session === undefined || session.session !== signer || session.sessionExpiry <= now) {
        throw new ApiError(403, "NOT_YOURS", "Sign with this wallet's key or its trading key");
      }
    }
    if (!this.profileChanges.allows(owner)) {
      throw new ApiError(429, "SLOW_DOWN", "That is a lot of changes. Try again later.");
    }
    try {
      const profile = this.social.setProfile(owner, body.name, body.avatar, issuedAt);
      this.profileChanges.record(owner);
      this.saveState();
      this.broadcast("profile", profile);
      return { profile };
    } catch (error) {
      if (error instanceof SocialError) throw new ApiError(400, error.code, error.message);
      throw error;
    }
  }

  // ----------------------------------------------------------------- keeper

  /** One round of housekeeping. Call it on a timer. */
  async keep(): Promise<void> {
    await this.locked(async () => {
      const now = Date.now();
      const { confirmed, failed, outrun, gone } = await this.chain.poll();
      const owners = new Set<string | null>();

      for (const pending of confirmed) {
        const watch = this.watching.get(pending.built.txHash);
        this.watching.delete(pending.built.txHash);
        if (watch === undefined) continue;
        if (watch.kind === "open") {
          const position = this.positions.get(watch.positionId);
          if (position !== undefined && position.state === "sending") {
            position.state = "open";
            position.confirmedAt = now;
            this.changed(position);
            owners.add(position.owner);
          }
        } else if (watch.kind === "settle") {
          for (const id of watch.positionIds) {
            const position = this.positions.get(id);
            if (position === undefined || position.outcome === undefined) continue;
            position.state = position.outcome.state;
            position.closePrice = position.outcome.closePrice;
            position.closeTx = pending.built.txHash;
            position.view = undefined;
            this.changed(position);
            this.announce(this.social.closed(position, now));
            owners.add(position.owner);
          }
          this.saveState();
        } else if (watch.kind === "pay") {
          for (const owner of watch.owners) owners.add(owner);
        } else if (watch.kind === "collect") {
          this.collecting = false;
          this.feesCollected += watch.amount;
          this.saveState();
          this.log(`Collected ${money(watch.amount)} tUSD of protocol fees in ${pending.built.txHash}`);
        } else {
          owners.add(watch.owner);
        }
      }

      for (const pending of failed) {
        const watch = this.watching.get(pending.built.txHash);
        this.watching.delete(pending.built.txHash);
        const waited = Math.round((now - pending.submittedAt) / 1000);
        const lost = gone.has(pending.built.txHash);
        this.log(
          outrun.has(pending.built.txHash)
            ? `Outrun: someone else spent the vault under ${watch?.kind ?? "a"} transaction` +
                ` ${pending.built.txHash}, given up after ${waited} s`
            : lost
              ? `Spent by someone else: what ${watch?.kind ?? "a"} transaction` +
                ` ${pending.built.txHash} takes from the market is no longer there, given up after ${waited} s`
              : `No block in time for ${watch?.kind ?? "a"} transaction ${pending.built.txHash}` +
                ` (${pending.delivered ? "waited" : "never accepted by a node,"} ${waited} s)`,
        );
        if (watch === undefined) continue;
        if (watch.kind === "open") {
          const position = this.positions.get(watch.positionId);
          if (position !== undefined) {
            position.state = "failed";
            this.changed(position);
            this.positions.delete(position.id);
            owners.add(position.owner);
          }
        } else if (watch.kind === "settle") {
          // The settlement did not land: the positions are still open, and
          // from now on each is closed on its own, without the vault. Unless
          // one of them was closed by someone else's transaction: then the
          // rest go through the vault again, and nothing was missed.
          for (const id of watch.positionIds) {
            const position = this.positions.get(id);
            if (position !== undefined && position.state === "settling") {
              position.state = "open";
              position.outcome = undefined;
              if (!lost) position.missed = (position.missed ?? 0) + 1;
              this.changed(position);
            }
          }
          // Before any of them is tried again, look at the chain: a position
          // that is no longer there is closed, not late.
          this.lastScan = 0;
        } else if (watch.kind === "pay") {
          // The payment did not land: the requests are still there, and due.
          for (const owner of watch.owners) owners.add(owner);
        } else if (watch.kind === "collect") {
          // The fees are still in the vault: the next round takes them.
          this.collecting = false;
        } else {
          owners.add(watch.owner);
        }
      }

      for (const draft of [...this.drafts.values()]) {
        if (now > draft.expiresAt + 2_000) this.dropDraft(draft);
      }

      // A market's rate follows the stakes of its last hour: tell the open
      // pages when a trade landing, or an old one ageing out, moved it.
      this.publishPayouts(now);

      if (now - this.lastScan > this.options.scanMs) await this.scan();
      await this.sampleSharePrice(now).catch(() => {});
      await this.refreshParams().catch(() => {});
      await this.closeDue(now).catch((error) => {
        this.log(`Settlement failed: ${describe(error)}`);
        this.batch = 1;
      });
      this.reportLate(now);
      await this.payDue(now).catch((error) => {
        this.log(`Paying withdrawals failed: ${describe(error)}`);
      });
      await this.collectDue(now).catch((error) => {
        this.log(`Collecting the protocol's fees failed: ${describe(error)}`);
      });
      for (const owner of owners) void this.fundsChanged(owner);
    });
  }

  /**
   * Pay the withdrawal requests that are due, oldest first, a few per
   * transaction. Only while little of the vault is at stake: above that the
   * validator wants each owner's signature, so that nobody is paid out at a
   * price somebody else pushed down. The operator pays the fee.
   */
  private async payDue(now: number): Promise<void> {
    const waiting = (await this.chain.requests())
      .filter((r) => r.withdrawal.claimableAt + DUE_MARGIN_MS <= now)
      .filter((r) => (this.payFailures.get(outRefId(r.utxo)) ?? 0) < MAX_PAY_FAILURES)
      .sort((a, b) => a.withdrawal.claimableAt - b.withdrawal.claimableAt);
    if (waiting.length === 0) return;
    const vault = await this.chain.vault();
    const { shares, reserved } = vault.state;
    if (!quiet(vault.liquid, reserved, this.params.autoPayMaxBps)) return;
    // The chain's clock decides, not ours: the transaction is valid from the
    // moment the last of its requests is due.
    const tip = await chainTime(this.options.provider);
    const picked: RequestView[] = [];
    let left = shares;
    for (const request of waiting) {
      if (picked.length >= MAX_PAYMENTS) break;
      if (request.withdrawal.claimableAt + DUE_MARGIN_MS > tip) continue;
      const after = left - request.withdrawal.shares;
      // A payment leaves at least one share, or none with nothing at stake.
      const allowed = after >= MIN_SHARES || (after === 0n && reserved === 0n);
      if (!allowed || claimAmount(vault.liquid, shares, request.withdrawal.shares) <= 0n) continue;
      picked.push(request);
      left = after;
    }
    if (picked.length === 0) return;

    const until = now + this.options.ttlMs;
    const ids = picked.map((r) => outRefId(r.utxo));
    try {
      const { built, paid } = await this.tick.vaultClaim({
        payer: this.walletAddress,
        after: this.chain.after(),
        until,
        requests: picked,
        from: Math.max(...picked.map((r) => r.withdrawal.claimableAt)) + DUE_MARGIN_MS,
        vault,
        settings: await this.chain.settings(),
      });
      await built.sign({ signers: [this.options.wallet] });
      await this.chain.submit(built, until);
      const owners = [...new Set(picked.map((r) => r.withdrawal.owner))];
      this.watching.set(built.txHash, { kind: "pay", owners });
      this.log(`Paying ${picked.length} withdrawal(s) in ${built.txHash}`);
      for (const request of picked) {
        const amount = paid.find((p) => p.id === outRefId(request.utxo))?.amount ?? 0n;
        const data = {
          id: outRefId(request.utxo),
          shares: request.withdrawal.shares.toString(),
          amount: amount.toString(),
          txHash: built.txHash,
        };
        for (const listener of this.listeners) {
          if (listener.owner === request.withdrawal.owner) listener.send("withdrawal", data);
        }
      }
      for (const owner of owners) void this.fundsChanged(owner);
    } catch (error) {
      for (const id of ids) this.payFailures.set(id, (this.payFailures.get(id) ?? 0) + 1);
      throw error;
    }
  }

  /**
   * Take the protocol's fees out of the vault once they are worth a
   * transaction (`collectAt`), into the operator's wallet. Only when the
   * operator's key is the treasury of the Settings: another treasury collects
   * for itself, with its own signature.
   */
  private async collectDue(now: number, least = this.options.collectAt ?? 0n): Promise<boolean> {
    if (least <= 0n || this.collecting) return false;
    if (this.params.treasury !== this.walletKeyHash) return false;
    const vault = await this.chain.vault();
    if (vault.state.fees < least) return false;
    const until = now + this.options.ttlMs;
    const { built, amount } = await this.tick.collect({
      payer: this.walletAddress,
      after: this.chain.after(),
      until,
      vault,
      settings: await this.chain.settings(),
    });
    await built.sign({ signers: [this.options.wallet] });
    await this.chain.submit(built, until);
    this.collecting = true;
    this.watching.set(built.txHash, { kind: "collect", amount });
    this.log(`Collecting ${money(amount)} tUSD of protocol fees in ${built.txHash}`);
    return true;
  }

  /**
   * Collect the protocol's fees now, however little the vault holds of them.
   * Says whether a transaction was sent: not when there is nothing to take,
   * one is already on its way, or the operator is not the treasury.
   */
  collectFees(): Promise<boolean> {
    return this.locked(() => this.collectDue(Date.now(), 1n));
  }

  /** Find positions on chain the service does not know, and ones that are gone. */
  private async scan(): Promise<void> {
    const now = Date.now();
    this.lastScan = now;
    this.lookForDecided = true;
    const onChain = await this.chain.positions();
    const ids = new Set(onChain.map((p) => outRefId(p.utxo)));
    const known = new Set(
      [...this.positions.values()].map((p) => (p.view ? outRefId(p.view.utxo) : p.id)),
    );
    for (const view of onChain) {
      const id = outRefId(view.utxo);
      if (known.has(id)) continue;
      const { position } = view;
      this.positions.set(id, {
        id,
        owner: position.owner,
        feed: position.feed,
        side: position.side,
        stake: position.stake.toString(),
        reserve: position.reserve.toString(),
        payout: (position.stake + position.reserve).toString(),
        strike: fromChainPrice(position.strike),
        openedAt: position.openedAt,
        expiry: position.expiry,
        state: "open",
        openTx: view.utxo.txHash,
        closeTx: null,
        closePrice: null,
        oneTap: position.payout.datum !== null,
        view,
        confirmedAt: now,
      });
    }
    // An open position whose UTxO is gone was closed by someone else.
    for (const position of this.positions.values()) {
      if (position.state !== "open" || position.view === undefined) continue;
      if (position.confirmedAt === undefined || now - position.confirmedAt < this.options.graceMs * 2) continue;
      if (ids.has(outRefId(position.view.utxo))) continue;
      const price = await this.options.oracle.priceAt(position.feed, position.expiry);
      if (price === null) {
        position.state = "refunded";
      } else {
        const strike = toChainPrice(position.strike);
        const close = toChainPrice(price);
        const wins = position.side === "higher" ? close > strike : close < strike;
        position.state = close === strike ? "tie" : wins ? "won" : "lost";
        position.closePrice = price;
      }
      position.view = undefined;
      this.changed(position);
      this.announce(this.social.closed(position, now));
      this.saveState();
    }
  }

  /**
   * Settle what has expired and is priced; refund what never will be.
   *
   * A settlement goes through the vault, several positions at a time, and the
   * vault is the one thing in it that anyone can get in the way of: a single
   * UTxO, spent by a deposit of a few cents. So a position whose settlement
   * did not land, or that is still open `directAfterMs` after its expiry, is
   * closed on its own (`decide`): a transaction that spends the position and
   * the operator's ADA, and nothing anybody else can touch. What such a
   * position leaves for the vault is taken in by the next settlement, or by
   * one made for it.
   */
  private async closeDue(now: number): Promise<void> {
    const due = [...this.positions.values()]
      .filter((p) => p.state === "open" && p.view !== undefined && p.expiry <= now)
      .sort((a, b) => a.expiry - b.expiry);

    type Due = { position: Tracked; view: PositionView };
    const { oracle, wallet } = this.options;
    const prices = new Map<string, SignedPrice>();
    const priceOf = (position: Tracked) => prices.get(`${position.feed}@${position.expiry}`)!;
    const direct: Due[] = [];
    const batch: Due[] = [];
    const stale: Due[] = [];
    for (const position of due) {
      const view = position.view!;
      const key = `${position.feed}@${position.expiry}`;
      const signed = prices.get(key) ?? (await oracle.signedAt(position.feed, position.expiry));
      if (signed !== null) {
        prices.set(key, signed);
        position.priced = true;
        const alone =
          ((position.missed ?? 0) > 0 || now - position.expiry >= this.options.directAfterMs) &&
          now >= (position.noDirectUntil ?? 0);
        if (alone) {
          if (direct.length < MAX_DIRECT) direct.push({ position, view });
        } else if (batch.length < this.batch) {
          batch.push({ position, view });
        }
      } else if (now > position.expiry + this.params.refundDelayMs + 10_000) {
        if (stale.length < this.batch) stale.push({ position, view });
      }
    }

    const until = now + this.options.ttlMs;
    const states: Record<Result, PositionState> = { won: "won", lost: "lost", tie: "tie" };
    const settling = (position: Tracked, result: SettleResult) => {
      position.state = "settling";
      position.outcome = { state: states[result.result], closePrice: fromChainPrice(result.price) };
      this.changed(position);
    };

    // Without the vault, one position per transaction.
    for (const { position, view } of direct) {
      try {
        const { built, result } = await this.tick.decide({
          payer: this.walletAddress,
          after: this.chain.after(),
          until,
          position: view,
          price: priceOf(position),
          settings: await this.chain.settings(),
        });
        await built.sign({ signers: [wallet] });
        await this.chain.submit(built, until);
        settling(position, result);
        this.watching.set(built.txHash, { kind: "settle", positionIds: [position.id] });
        this.lookForDecided = true;
        this.log(`Closing position ${position.id} without the vault in ${built.txHash}`);
      } catch (error) {
        // Neither path is given up for the other: the next rounds try the
        // vault again, and a miss there brings it back here.
        position.missed = 0;
        position.noDirectUntil = now + RETRY_VAULT_MS;
        // It may be gone: the next round looks before it builds again.
        this.lastScan = 0;
        this.log(`Closing position ${position.id} without the vault failed: ${describe(error)}`);
      }
    }

    // Through the vault: the batch, and with it what decided positions left.
    const waiting = await this.decidedWaiting(now);
    if (batch.length > 0) {
      const take = waiting.all.slice(0, Math.max(0, this.batch - batch.length));
      try {
        const { built, results } = await this.tick.settle({
          payer: this.walletAddress,
          after: this.chain.after(),
          until,
          positions: batch.map((p) => p.view),
          decided: take,
          prices: [...new Set(batch.map((p) => priceOf(p.position)))],
          vault: await this.chain.vault(),
          settings: await this.chain.settings(),
        });
        await built.sign({ signers: [wallet] });
        await this.chain.submit(built, until);
        for (const { position, view } of batch) {
          const result = results.find((r) => r.id === outRefId(view.utxo));
          if (result !== undefined) settling(position, result);
        }
        this.watching.set(built.txHash, { kind: "settle", positionIds: batch.map((p) => p.position.id) });
        this.batch = MAX_BATCH;
        this.log(
          `Settling ${batch.length} position(s) in ${built.txHash}` +
            (take.length > 0 ? `, taking in ${take.length} closed without the vault` : ""),
        );
      } catch (error) {
        // Not through the vault, then: each on its own, next round.
        for (const { position } of batch) position.missed = (position.missed ?? 0) + 1;
        throw error;
      }
      return;
    }

    if (waiting.old.length > 0 && now - this.lastTakeIn >= this.options.takeInAfterMs) {
      this.lastTakeIn = now;
      const take = waiting.old.slice(0, MAX_BATCH);
      try {
        const { built } = await this.tick.settle({
          payer: this.walletAddress,
          after: this.chain.after(),
          until,
          positions: [],
          decided: take,
          prices: [],
          vault: await this.chain.vault(),
          settings: await this.chain.settings(),
        });
        await built.sign({ signers: [wallet] });
        await this.chain.submit(built, until);
        this.watching.set(built.txHash, { kind: "other", owner: null });
        this.log(`Taking in ${take.length} position(s) closed without the vault, in ${built.txHash}`);
      } catch (error) {
        // Nothing is owed to anyone: the vault takes it in a little later.
        this.log(`Taking in closed positions failed: ${describe(error)}`);
      }
      return;
    }

    if (stale.length > 0) {
      const tip = await chainTime(this.options.provider);
      const from = Math.max(...stale.map((p) => p.position.expiry)) + this.params.refundDelayMs + 1_000;
      if (tip < from) return;
      const built = await this.tick.refund({
        payer: this.walletAddress,
        after: this.chain.after(),
        until,
        positions: stale.map((p) => p.view),
        from,
        vault: await this.chain.vault(),
        settings: await this.chain.settings(),
      });
      await built.sign({ signers: [wallet] });
      await this.chain.submit(built, until);
      for (const { position } of stale) {
        position.state = "settling";
        position.outcome = { state: "refunded", closePrice: null };
        this.changed(position);
      }
      this.watching.set(built.txHash, { kind: "settle", positionIds: stale.map((p) => p.position.id) });
      this.log(`Refunding ${stale.length} position(s) in ${built.txHash}`);
    }
  }

  /**
   * What positions closed without the vault left for it: all of it, oldest
   * first, and the part that has waited `takeInAfterMs` for a settlement to
   * carry it in.
   */
  private async decidedWaiting(now: number): Promise<{ all: DecidedView[]; old: DecidedView[] }> {
    // Looked for after the keeper has decided a position, and at every scan
    // (anyone holding a signed price may have decided one); not otherwise.
    if (!this.lookForDecided) return { all: [], old: [] };
    const found = await this.chain.decided();
    if (found.length === 0) this.lookForDecided = false;
    const ids = new Set(found.map((d) => outRefId(d.utxo)));
    for (const id of this.decidedSeen.keys()) if (!ids.has(id)) this.decidedSeen.delete(id);
    for (const id of ids) if (!this.decidedSeen.has(id)) this.decidedSeen.set(id, now);
    const seen = (d: DecidedView) => this.decidedSeen.get(outRefId(d.utxo)) ?? now;
    const all = [...found].sort((a, b) => seen(a) - seen(b));
    return { all, old: all.filter((d) => now - seen(d) >= this.options.takeInAfterMs) };
  }

  /**
   * The positions that have a price and are not closed yet: how many, how
   * many of them for longer than `lateAfterMs`, and how long the oldest has
   * waited. A late position means settlements are not landing: with the
   * unsigned refund hours away there is time to act, and this is the signal.
   */
  private lateness(now: number): { due: number; late: number; oldestMs: number } {
    let due = 0;
    let late = 0;
    let oldestMs = 0;
    for (const position of this.waitingForClose(now)) {
      due += 1;
      if (now - position.expiry > this.options.lateAfterMs) late += 1;
      oldestMs = Math.max(oldestMs, now - position.expiry);
    }
    return { due, late, oldestMs };
  }

  private *waitingForClose(now: number): Generator<Tracked> {
    for (const position of this.positions.values()) {
      if (position.expiry > now) continue;
      const open = position.state === "open" && position.priced === true;
      const sent = position.state === "settling" && position.outcome?.state !== "refunded";
      if (open || sent) yield position;
    }
  }

  /** Say so, once for each, when a priced position has stayed open for minutes. */
  private reportLate(now: number): void {
    for (const position of this.waitingForClose(now)) {
      if (position.alerted === true || now - position.expiry <= this.options.lateAfterMs) continue;
      position.alerted = true;
      this.log(
        `ALERT: position ${position.id} has a price and is still open` +
          ` ${Math.round((now - position.expiry) / 1000)} s after its expiry` +
          ` (${position.missed ?? 0} closing transaction(s) did not land)`,
      );
    }
  }
}
