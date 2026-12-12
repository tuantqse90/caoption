import type { SignedPrice } from "../protocol/codec.js";
import { signPrice, toChainPrice } from "./sign.js";

// Where prices come from, and the oracle that signs them. A price source is
// polled; the oracle keeps what it saw, so it can say what the price was at
// any recent moment and sign it.

export type Feed = {
  /** The id on chain and in the API, e.g. "ADA/USD". */
  id: string;
  name: string;
  group: string;
  /**
   * Decimals of the feed's prices. A source rounds to them, so the price a
   * trader sees is exactly the one the oracle signs.
   */
  decimals: number;
  /** What a win pays on top of the stake, in basis points. */
  payoutBps: number;
  /** The symbol of the pair on Binance spot. */
  binance: string;
  /** Start price and per-step volatility of the simulated feed. */
  sim: { start: number; volatility: number };
};

export const FEEDS: Feed[] = [
  {
    id: "ADA/USD",
    name: "Cardano",
    group: "Crypto",
    decimals: 5,
    payoutBps: 8_000,
    binance: "ADAUSDT",
    sim: { start: 0.4521, volatility: 0.0005 },
  },
  {
    id: "BTC/USD",
    name: "Bitcoin",
    group: "Crypto",
    decimals: 2,
    payoutBps: 8_400,
    binance: "BTCUSDT",
    sim: { start: 97_250, volatility: 0.0003 },
  },
  {
    id: "ETH/USD",
    name: "Ethereum",
    group: "Crypto",
    decimals: 2,
    payoutBps: 8_200,
    binance: "ETHUSDT",
    sim: { start: 3_420, volatility: 0.0004 },
  },
  {
    id: "SOL/USD",
    name: "Solana",
    group: "Crypto",
    decimals: 2,
    payoutBps: 8_000,
    binance: "SOLUSDT",
    sim: { start: 188.4, volatility: 0.0005 },
  },
];

/** Round a price to a number of decimals (half up), free of binary dust. */
export function roundTo(price: number, decimals: number): number {
  return Number(`${Math.round(Number(`${price}e${decimals}`))}e-${decimals}`);
}

export interface PriceSource {
  /** Shown in the UI: where the prices come from. */
  readonly label: string;
  /** The current price of every feed it has one for. */
  poll(): Promise<Map<string, number>>;
  /** The price of a feed at a past time, when the source can look it up. */
  historical?(feed: Feed, time: number): Promise<number | null>;
}

/** A random walk, for a devnet and for tests: no network, always available. */
export class SimSource implements PriceSource {
  readonly label = "Simulated";
  private readonly prices = new Map<string, number>();
  private state: number;

  constructor(
    private readonly feeds: Feed[] = FEEDS,
    seed = 0x5eed,
  ) {
    this.state = seed >>> 0;
    for (const feed of feeds) this.prices.set(feed.id, feed.sim.start);
  }

  /** A small deterministic generator (mulberry32): the same seed, the same walk. */
  private random(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  async poll(): Promise<Map<string, number>> {
    for (const feed of this.feeds) {
      const last = this.prices.get(feed.id)!;
      const step = (this.random() + this.random() + this.random() - 1.5) * 2 * feed.sim.volatility;
      this.prices.set(feed.id, roundTo(last * (1 + step), feed.decimals));
    }
    return new Map(this.prices);
  }
}

/**
 * Binance spot, the middle of the best bid and ask: public, no key. Used on
 * public networks. The oracle signs what it reads; the chain trusts the
 * oracle key, not this endpoint.
 */
export class BinanceSource implements PriceSource {
  readonly label = "Binance spot";

  constructor(
    private readonly feeds: Feed[] = FEEDS,
    private readonly baseUrl = "https://data-api.binance.vision",
  ) {}

  async poll(): Promise<Map<string, number>> {
    const symbols = encodeURIComponent(JSON.stringify(this.feeds.map((f) => f.binance)));
    const response = await fetch(`${this.baseUrl}/api/v3/ticker/bookTicker?symbols=${symbols}`, {
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) throw new Error(`Price source answered HTTP ${response.status}`);
    const rows = (await response.json()) as { symbol: string; bidPrice: string; askPrice: string }[];
    const out = new Map<string, number>();
    for (const feed of this.feeds) {
      const row = rows.find((r) => r.symbol === feed.binance);
      const mid = row ? (Number(row.bidPrice) + Number(row.askPrice)) / 2 : NaN;
      if (Number.isFinite(mid) && mid > 0) out.set(feed.id, roundTo(mid, feed.decimals));
    }
    return out;
  }

  /** The close of the one-second candle that contains `time`. */
  async historical(feed: Feed, time: number): Promise<number | null> {
    const start = Math.floor(time / 1000) * 1000;
    const response = await fetch(
      `${this.baseUrl}/api/v3/klines?symbol=${feed.binance}&interval=1s&startTime=${start}&limit=1`,
      { signal: AbortSignal.timeout(5_000) },
    );
    if (!response.ok) return null;
    const rows = (await response.json()) as unknown[][];
    const close = Number(rows[0]?.[4]);
    return Number.isFinite(close) && close > 0 ? roundTo(close, feed.decimals) : null;
  }
}

export type PricePoint = { t: number; price: number };

/** How long prices are kept: the longest option, the refund delay, and slack. */
const KEEP_MS = 3 * 3_600_000;
/** A price older than this is not quoted. */
const FRESH_MS = 10_000;
/** The price "at" a time is the last one seen within this long before it. */
const GAP_MS = 20_000;

export class Oracle {
  private readonly history = new Map<string, PricePoint[]>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly listeners = new Set<(feed: string, point: PricePoint) => void>();

  constructor(
    readonly source: PriceSource,
    private readonly secretKey: string,
    readonly feeds: Feed[] = FEEDS,
  ) {
    for (const feed of feeds) this.history.set(feed.id, []);
  }

  feed(id: string): Feed | undefined {
    return this.feeds.find((f) => f.id === id);
  }

  onPrice(listener: (feed: string, point: PricePoint) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Read the source once and record what it says. */
  async tick(now = Date.now()): Promise<void> {
    const prices = await this.source.poll();
    for (const [feed, price] of prices) this.record(feed, { t: now, price });
  }

  /** Record a price. Public so a test can script the market. */
  record(feed: string, point: PricePoint): void {
    const points = this.history.get(feed);
    if (points === undefined) return;
    points.push(point);
    while (points.length > 0 && points[0]!.t < point.t - KEEP_MS) points.shift();
    for (const listener of this.listeners) listener(feed, point);
  }

  start(intervalMs: number, onError: (error: unknown) => void = () => {}): void {
    if (this.timer !== null) return;
    const run = () => void this.tick().catch(onError);
    run();
    this.timer = setInterval(run, intervalMs);
  }

  stop(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  /** The latest price of a feed, if it is fresh enough to quote. */
  latest(feed: string, now = Date.now()): PricePoint | null {
    const points = this.history.get(feed);
    const last = points?.[points.length - 1];
    return last !== undefined && now - last.t <= FRESH_MS ? last : null;
  }

  /** The recorded prices of the last `seconds`. */
  series(feed: string, seconds: number, now = Date.now()): PricePoint[] {
    const from = now - seconds * 1000;
    return (this.history.get(feed) ?? []).filter((p) => p.t >= from);
  }

  /**
   * The price at a past moment: the last one recorded at or before it. Null
   * while the moment is not yet behind us (no later price seen), or when
   * nothing was recorded shortly before it; the source's own history is then
   * asked, if it has one.
   */
  async priceAt(feed: string, time: number): Promise<number | null> {
    const points = this.history.get(feed) ?? [];
    let found: PricePoint | undefined;
    let later = false;
    for (let i = points.length - 1; i >= 0; i--) {
      const point = points[i]!;
      if (point.t > time) {
        later = true;
      } else {
        found = point;
        break;
      }
    }
    if (!later) return null;
    if (found !== undefined && time - found.t <= GAP_MS) return found.price;
    const feedInfo = this.feed(feed);
    if (feedInfo === undefined || this.source.historical === undefined) return null;
    try {
      return await this.source.historical(feedInfo, time);
    } catch {
      return null;
    }
  }

  /** The signed price of a feed at a past moment, for settlement. */
  async signedAt(feed: string, time: number): Promise<SignedPrice | null> {
    const price = await this.priceAt(feed, time);
    return price === null ? null : signPrice(this.secretKey, feed, time, toChainPrice(price));
  }
}
