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
import { FEEDS, Oracle, type PriceSource, roundTo, SimSource } from "./source.js";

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

  it("quotes only fresh prices", () => {
    const oracle = make();
    oracle.record("ADA/USD", { t: 1_000, price: 0.45 });
    expect(oracle.latest("ADA/USD", 5_000)?.price).toBe(0.45);
    expect(oracle.latest("ADA/USD", 20_000)).toBeNull();
    expect(oracle.latest("DOGE/USD", 1_000)).toBeNull();
  });
});
