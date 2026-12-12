import { deserializeAddress } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { Buckets, Window } from "./limits.js";
import { DEFAULT_DURATIONS, parseDurations } from "./run.js";
import { ApiError, expiryFor, normalizeAddress, tradeUntil } from "./service.js";

const BASE =
  "addr_test1qrz7qx6ax4pglvegzwxsau9whzle30emnra3x9xehwq36k9d309zjg6xv5c23dp4jzc2rvqemc49pyf2zrxgrj64lkys765avg";

describe("the expiry grid", () => {
  const three = { seconds: 180, cutoff: 45 };

  it("puts a trade in the round that ends next", () => {
    // 12:00:10 → the round ending 12:03:00.
    const now = Date.UTC(2026, 11, 12, 12, 0, 10);
    expect(expiryFor(now, three)).toBe(Date.UTC(2026, 11, 12, 12, 3, 0));
  });

  it("moves a trade placed inside the cutoff to the round after", () => {
    // 12:02:30 is 30 s before the end: too late for it.
    const now = Date.UTC(2026, 11, 12, 12, 2, 30);
    expect(expiryFor(now, three)).toBe(Date.UTC(2026, 11, 12, 12, 6, 0));
  });

  it("always leaves at least the cutoff, and at most a round more", () => {
    for (let i = 0; i < 400; i++) {
      const now = 1_800_000_000_000 + i * 997;
      const left = expiryFor(now, three) - now;
      expect(left).toBeGreaterThanOrEqual(45_000);
      expect(left).toBeLessThan(45_000 + 180_000);
      expect(expiryFor(now, three) % 180_000).toBe(0);
    }
  });

  it("gives everyone in a round the same expiry", () => {
    const start = Date.UTC(2026, 11, 12, 12, 0, 0);
    const first = expiryFor(start + 1_000, three);
    expect(expiryFor(start + 60_000, three)).toBe(first);
    expect(expiryFor(start + 134_000, three)).toBe(first);
  });
});

describe("how long a trade may take to reach a block", () => {
  const start = Date.UTC(2026, 11, 12, 12, 0, 0);

  it("lives as long as its quote may, short of the protocol's limit", () => {
    // Five minutes for other transactions, 150 s for a quote: 145 s.
    expect(tradeUntil(start, start + 600_000, 300_000, 150_000)).toBe(start + 145_000);
    // A devnet's short lifetime is the smaller one.
    expect(tradeUntil(start, start + 600_000, 20_000, 150_000)).toBe(start + 20_000);
  });

  it("never outlives its round", () => {
    expect(tradeUntil(start, start + 90_000, 300_000, 150_000)).toBe(start + 89_000);
  });

  it("has at least 89 s on every default duration", () => {
    for (const duration of DEFAULT_DURATIONS) {
      for (let i = 0; i < 400; i++) {
        const now = start + i * 2_473;
        const expiry = expiryFor(now, duration);
        const left = tradeUntil(now, expiry, 300_000, 150_000) - now;
        expect(left).toBeGreaterThanOrEqual(89_000);
        expect(left).toBeLessThanOrEqual(145_000);
      }
    }
  });
});

describe("durations from the environment", () => {
  it("defaults to three, five and fifteen minutes", () => {
    expect(parseDurations(undefined)).toBe(DEFAULT_DURATIONS);
    expect(parseDurations("  ")).toBe(DEFAULT_DURATIONS);
    expect(DEFAULT_DURATIONS[0]).toEqual({ seconds: 180, cutoff: 90 });
  });

  it("reads seconds:cutoff pairs", () => {
    expect(parseDurations("60:15, 180:45")).toEqual([
      { seconds: 60, cutoff: 15 },
      { seconds: 180, cutoff: 45 },
    ]);
  });

  it("refuses what makes no round", () => {
    for (const bad of ["60", "60:60", "60:0", "a:b", "60:15,"]) {
      expect(() => parseDurations(bad)).toThrow();
    }
  });
});

describe("addresses from a wallet", () => {
  it("takes bech32 as it is", () => {
    const { address, keyHash } = normalizeAddress(BASE, 0);
    expect(address).toBe(BASE);
    expect(keyHash).toBe("c5e01b5d35428fb328138d0ef0aeb8bf98bf3b98fb1314d9bb811d58");
  });

  it("takes the hex a CIP-30 wallet gives", () => {
    const parts = deserializeAddress(BASE);
    // Header 0x00: a testnet base address of two key hashes.
    const hex = `00${parts.pubKeyHash}${parts.stakeCredentialHash}`;
    expect(hex).toHaveLength(114);
    expect(normalizeAddress(hex, 0)).toEqual(normalizeAddress(BASE, 0));
    // An enterprise address (header 0x60) keeps its key and has no stake part.
    const enterprise = normalizeAddress(`60${parts.pubKeyHash}`, 0);
    expect(enterprise.keyHash).toBe(parts.pubKeyHash);
    expect(enterprise.address.startsWith("addr_test1v")).toBe(true);
  });

  it("refuses a script address and nonsense", () => {
    const script = "70" + "ab".repeat(28);
    expect(() => normalizeAddress(script, 0)).toThrow(ApiError);
    expect(() => normalizeAddress("hello", 0)).toThrow(ApiError);
    expect(() => normalizeAddress("", 0)).toThrow(ApiError);
  });
});

describe("rationing what the operator pays for", () => {
  it("lets a number of events through per hour, then waits for the oldest to age out", () => {
    const perHour = new Window(3, 3_600_000);
    const t0 = 1_000_000;
    for (let i = 0; i < 3; i++) {
      expect(perHour.allows("a", t0 + i)).toBe(true);
      perHour.record("a", t0 + i);
    }
    expect(perHour.allows("a", t0 + 10)).toBe(false);
    // Another key has its own count.
    expect(perHour.allows("b", t0 + 10)).toBe(true);
    // An hour after the first event, one slot is free again.
    expect(perHour.allows("a", t0 + 3_600_000)).toBe(true);
    perHour.record("a", t0 + 3_600_000);
    expect(perHour.allows("a", t0 + 3_600_000)).toBe(false);
  });

  it("gives a burst of taps, then one more per refill", () => {
    const taps = new Buckets(3, 20_000);
    const t0 = 5_000_000;
    expect([taps.take("o", t0), taps.take("o", t0), taps.take("o", t0)]).toEqual([true, true, true]);
    expect(taps.take("o", t0)).toBe(false);
    expect(taps.take("o", t0 + 19_000)).toBe(false);
    expect(taps.take("o", t0 + 20_000)).toBe(true);
    expect(taps.take("o", t0 + 20_001)).toBe(false);
    // A long rest refills the burst, never more.
    const later = t0 + 10 * 60_000;
    expect([taps.take("o", later), taps.take("o", later), taps.take("o", later), taps.take("o", later)]).toEqual([
      true,
      true,
      true,
      false,
    ]);
    expect(taps.take("other", t0)).toBe(true);
  });

  it("limits nothing when the limit is zero", () => {
    const open = new Window(0, 3_600_000);
    const free = new Buckets(0, 1_000);
    for (let i = 0; i < 50; i++) {
      open.record("a", i);
      expect(open.allows("a", i)).toBe(true);
      expect(free.take("a", i)).toBe(true);
    }
  });
});
