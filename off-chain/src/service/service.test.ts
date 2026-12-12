import { deserializeAddress } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { DEFAULT_DURATIONS, parseDurations } from "./run.js";
import { ApiError, expiryFor, normalizeAddress } from "./service.js";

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

describe("durations from the environment", () => {
  it("defaults to three, five and fifteen minutes", () => {
    expect(parseDurations(undefined)).toBe(DEFAULT_DURATIONS);
    expect(parseDurations("  ")).toBe(DEFAULT_DURATIONS);
    expect(DEFAULT_DURATIONS[0]).toEqual({ seconds: 180, cutoff: 45 });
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
