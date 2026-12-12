import { describe, expect, it } from "vitest";

import {
  fromChainPrice,
  generateKeyPair,
  keyHashOf,
  keyPairFrom,
  priceMessage,
  signPrice,
  signTxHash,
  toChainPrice,
  verifyPrice,
} from "./sign.js";
import { BinanceSource, FEEDS, KEEP_MS, Oracle, type PriceSource, roundTo, SimSource } from "./source.js";

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

// The same vectors as on-chain/lib/tick/fixtures.ak and oracle_test.ak: what
// this signer produces is what the validator verifies.
const SEED = "07".repeat(32);
const PUBLIC_KEY = "ea4a6c63e29c520abef5507b132ec5f9954776aebebe7b92421eea691446d22c";
const EXPIRY = 1_800_000_180_000;

describe("the oracle's signatures", () => {
  it("builds the message the validator builds", () => {
    expect(hex(priceMessage("ADA/USD", EXPIRY, 45_300_000n))).toBe(
      "5449434b074144412f555344000001a3185f0f200000000002b33920",
    );
  });

  it("derives the key the Aiken fixtures use", () => {
    const pair = keyPairFrom(SEED);
    expect(pair.publicKey).toBe(PUBLIC_KEY);
    expect(pair.keyHash).toBe(keyHashOf(PUBLIC_KEY));
    expect(pair.keyHash).toHaveLength(56);
  });

  it("signs the prices the Aiken tests settle with", () => {
    expect(signPrice(SEED, "ADA/USD", EXPIRY, 45_300_000n).signature).toBe(
      "6ab5dd3725b1c68cc9a342ab07fe58f8c87854f285fa513f4fe0de2fc9cb236bb3f5de82a84db290782124ebe38e315ff375ac76332a2e39a92cb8d9c4b7fc0a",
    );
    expect(signPrice(SEED, "ADA/USD", EXPIRY, 45_100_000n).signature).toBe(
      "c61227e06f696f3139287c804b1f897055392130a5abd0f2de20f4b561bd7d846e09bc4c1201d0b77933e24a4b29d65bc6b788d82e5db8798f5da30e37196c09",
    );
  });

  it("verifies its own prices and nothing else", () => {
    const signed = signPrice(SEED, "BTC/USD", EXPIRY, 9_725_000_000_000n);
    expect(verifyPrice(PUBLIC_KEY, signed)).toBe(true);
    expect(verifyPrice(PUBLIC_KEY, { ...signed, price: signed.price + 1n })).toBe(false);
    expect(verifyPrice(PUBLIC_KEY, { ...signed, time: signed.time + 1 })).toBe(false);
    expect(verifyPrice(PUBLIC_KEY, { ...signed, feed: "ETH/USD" })).toBe(false);
    expect(verifyPrice(generateKeyPair().publicKey, signed)).toBe(false);
  });

  it("refuses feed names the validator refuses", () => {
    expect(() => priceMessage("", EXPIRY, 1n)).toThrow();
    expect(() => priceMessage("x".repeat(33), EXPIRY, 1n)).toThrow();
  });

  it("signs a transaction hash as a vkey witness needs", () => {
    const pair = keyPairFrom(SEED);
    const witness = signTxHash(SEED, "ab".repeat(32));
    expect(witness.vkey).toBe(pair.publicKey);
    expect(witness.signature).toHaveLength(128);
  });

  it("scales prices to eight decimals", () => {
    expect(toChainPrice(0.4521)).toBe(45_210_000n);
    expect(toChainPrice(97_250.12)).toBe(9_725_012_000_000n);
    expect(fromChainPrice(45_210_000n)).toBe(0.4521);
  });
});

describe("price rounding", () => {
  it("rounds half up to the feed's decimals, without binary dust", () => {
    expect(roundTo(0.124649999999, 5)).toBe(0.12465);
    expect(roundTo(46695.085, 2)).toBe(46695.09);
    expect(roundTo(1443.2349999, 2)).toBe(1443.23);
    expect(roundTo(1.005, 2)).toBe(1.01);
    expect(toChainPrice(roundTo(0.12465000000000001, 5))).toBe(12_465_000n);
  });

  it("keeps a simulated price on the feed's grid", async () => {
    const source = new SimSource(FEEDS, 3);
    for (let i = 0; i < 50; i++) {
      for (const feed of FEEDS) {
        const price = (await source.poll()).get(feed.id)!;
        expect(roundTo(price, feed.decimals)).toBe(price);
      }
    }
  });
});

describe("the simulated price source", () => {
  it("is the same walk for the same seed", async () => {
    const a = new SimSource(FEEDS, 7);
    const b = new SimSource(FEEDS, 7);
    for (let i = 0; i < 20; i++) expect(await a.poll()).toEqual(await b.poll());
  });

  it("moves every feed, and keeps prices positive", async () => {
    const source = new SimSource(FEEDS, 1);
    const first = await source.poll();
    let moved = 0;
    for (let i = 0; i < 200; i++) {
      const next = await source.poll();
      for (const feed of FEEDS) {
        expect(next.get(feed.id)!).toBeGreaterThan(0);
        if (next.get(feed.id) !== first.get(feed.id)) moved++;
      }
    }
    expect(moved).toBeGreaterThan(600);
  });
});

describe("the exchange's price history", () => {
  const ADA = FEEDS.find((f) => f.id === "ADA/USD")!;
  /** One-second candles as the exchange lists them: open time first, close fifth. */
  const rows = (from: number, to: number) => {
    const out: unknown[][] = [];
    for (let t = from; t <= to; t += 1000) out.push([t, "0", "0", "0", String(0.4 + t / 1e9), "0"]);
    return out;
  };
  const withFetch = async <T>(answer: (url: URL) => Response | Promise<Response>, run: () => Promise<T>): Promise<T> => {
    const real = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => answer(new URL(String(input)))) as typeof fetch;
    try {
      return await run();
    } finally {
      globalThis.fetch = real;
    }
  };

  it("reads a stretch a thousand candles at a time, from the newest back, and returns it oldest first", async () => {
    const asked: number[] = [];
    const points = await withFetch(
      (url) => {
        const end = Number(url.searchParams.get("endTime"));
        asked.push(end);
        expect(url.searchParams.get("symbol")).toBe("ADAUSDT");
        expect(url.searchParams.get("interval")).toBe("1s");
        const last = Math.floor(end / 1000) * 1000;
        return Response.json(rows(last - 999_000, last));
      },
      () => new BinanceSource().series(ADA, 7_500_000, 10_000_000),
    );
    expect(asked).toEqual([10_000_000, 9_000_999, 8_000_999]);
    expect(points).toHaveLength(2_501);
    expect(points[0]).toEqual({ t: 7_500_000, price: roundTo(0.4 + 0.0075, ADA.decimals) });
    expect(points.at(-1)!.t).toBe(10_000_000);
    expect(points.every((p, i) => i === 0 || p.t === points[i - 1]!.t + 1000)).toBe(true);
  });

  it("keeps the unbroken newest part when a page fails", async () => {
    let calls = 0;
    const points = await withFetch(
      (url) => {
        calls += 1;
        if (calls > 1) return new Response("busy", { status: 429 });
        const last = Math.floor(Number(url.searchParams.get("endTime")) / 1000) * 1000;
        return Response.json(rows(last - 999_000, last));
      },
      () => new BinanceSource().series(ADA, 0, 10_000_000),
    );
    expect(calls).toBe(2);
    expect(points).toHaveLength(1_000);
    expect(points.at(-1)!.t).toBe(10_000_000);
  });
});

describe("the oracle's memory of prices", () => {
  const source: PriceSource = { label: "none", poll: async () => new Map() };
  const make = (history?: PriceSource["historical"]) =>
    new Oracle({ ...source, historical: history }, SEED, FEEDS);

  it("says nothing about a moment that is not behind it yet", async () => {
    const oracle = make();
    oracle.record("ADA/USD", { t: 1_000, price: 0.45 });
    // No later price seen: the price at 2,000 could still be another one.
    expect(await oracle.priceAt("ADA/USD", 2_000)).toBeNull();
    expect(await oracle.signedAt("ADA/USD", 2_000)).toBeNull();
  });

  it("gives the last price at or before the moment", async () => {
    const oracle = make();
    oracle.record("ADA/USD", { t: 1_000, price: 0.45 });
    oracle.record("ADA/USD", { t: 2_000, price: 0.46 });
    oracle.record("ADA/USD", { t: 3_000, price: 0.47 });
    expect(await oracle.priceAt("ADA/USD", 2_000)).toBe(0.46);
    expect(await oracle.priceAt("ADA/USD", 2_999)).toBe(0.46);
    expect(await oracle.priceAt("ADA/USD", 1_500)).toBe(0.45);
  });

  it("signs that price for that moment", async () => {
    const oracle = make();
    oracle.record("ADA/USD", { t: 1_000, price: 0.453 });
    oracle.record("ADA/USD", { t: 5_000, price: 0.46 });
    const signed = await oracle.signedAt("ADA/USD", 4_000);
    expect(signed).toMatchObject({ feed: "ADA/USD", time: 4_000, price: 45_300_000n });
    expect(verifyPrice(PUBLIC_KEY, signed!)).toBe(true);
  });

  it("asks the source's history across a gap, and gives up without one", async () => {
    const asked: number[] = [];
    const withHistory = make(async (_feed, time) => {
      asked.push(time);
      return 0.5;
    });
    for (const oracle of [withHistory, make()]) {
      oracle.record("ADA/USD", { t: 1_000, price: 0.45 });
      oracle.record("ADA/USD", { t: 100_000, price: 0.46 });
    }
    // 60 s after the last price before it: the service was not watching.
    expect(await withHistory.priceAt("ADA/USD", 61_000)).toBe(0.5);
    expect(asked).toEqual([61_000]);
    const without = make();
    without.record("ADA/USD", { t: 1_000, price: 0.45 });
    without.record("ADA/USD", { t: 100_000, price: 0.46 });
    expect(await without.priceAt("ADA/USD", 61_000)).toBeNull();
  });

  it("puts the source's history in front of what it saw, for the chart", async () => {
    const asked: [string, number, number][] = [];
    const oracle = new Oracle(
      {
        ...source,
        series: async (feed, from, to) => {
          asked.push([feed.id, from, to]);
          return feed.id === "ADA/USD"
            ? [
                { t: 400_000, price: 0.41 },
                { t: 700_000, price: 0.42 },
                { t: 990_000, price: 0.43 },
              ]
            : [];
        },
      },
      SEED,
      FEEDS,
    );
    oracle.record("ADA/USD", { t: 900_000, price: 0.45 });
    oracle.record("ADA/USD", { t: 1_000_000, price: 0.46 });
    expect(oracle.series("ADA/USD", 3_600, 1_000_000).map((p) => p.t)).toEqual([900_000, 1_000_000]);

    expect(await oracle.backfill(3_600, 1_000_000)).toBe(3);
    expect(asked).toHaveLength(FEEDS.length);
    expect(asked[0]).toEqual([FEEDS[0]!.id, 1_000_000 - 3_600_000, 1_000_000]);
    // Only what is older than the oracle's own first price is taken from the source.
    expect(oracle.series("ADA/USD", 3_600, 1_000_000)).toEqual([
      { t: 400_000, price: 0.41 },
      { t: 700_000, price: 0.42 },
      { t: 900_000, price: 0.45 },
      { t: 1_000_000, price: 0.46 },
    ]);
    expect(oracle.series("ADA/USD", 500, 1_000_000).map((p) => p.t)).toEqual([700_000, 900_000, 1_000_000]);
    // A trade is never settled on it: the oracle was not watching at 800,000.
    expect(await oracle.priceAt("ADA/USD", 800_000)).toBeNull();
    // Once it is older than anything kept, it is dropped, with the oracle's own prices of that age.
    oracle.record("ADA/USD", { t: 990_000 + KEEP_MS + 1, price: 0.47 });
    expect(oracle.series("ADA/USD", 1e9, 990_000 + KEEP_MS + 1).map((p) => p.price)).toEqual([0.46, 0.47]);
  });

  it("has no history to fetch from a source without one, and survives one that fails", async () => {
    expect(await make().backfill(3_600, 1_000_000)).toBe(0);
    const broken = new Oracle(
      {
        ...source,
        series: async () => {
          throw new Error("down");
        },
      },
      SEED,
      FEEDS,
    );
    expect(await broken.backfill(3_600, 1_000_000)).toBe(0);
    expect(broken.series("ADA/USD", 3_600, 1_000_000)).toEqual([]);
  });

  it("quotes only fresh prices", () => {
    const oracle = make();
    oracle.record("ADA/USD", { t: 1_000, price: 0.45 });
    expect(oracle.latest("ADA/USD", 5_000)?.price).toBe(0.45);
    expect(oracle.latest("ADA/USD", 20_000)).toBeNull();
    expect(oracle.latest("DOGE/USD", 1_000)).toBeNull();
  });
});
