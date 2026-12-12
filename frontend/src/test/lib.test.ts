import { createPublicKey, verify } from "node:crypto";

import { describe, expect, it } from "vitest";

import { countdown, countdownPadded, durationLabel, expiryFor, purchaseEnd } from "../lib/grid";
import { fromHex, shorten, toHex } from "../lib/hex";
import {
  addressNetwork,
  enterpriseAddress,
  keyHash,
  paymentKeyHash,
  publicKey,
  signTxHash,
  toBech32Address,
  verifyTxHash,
} from "../lib/keys";
import { ada, exactAmount, formatPrice, formatUnits, mulBps, parseAmount, toBig, tusd, usd, usdShort } from "../lib/money";
import { edgeRange, payoutRange } from "../lib/payout";
import { sharesForDeposit, sharesToWithdraw, signedPct } from "../lib/vault";

describe("expiry grid", () => {
  // Times in seconds since the epoch, as multiples of the round length.
  const at = (seconds: number) => seconds * 1000;

  it("puts a 3 minute trade on the next 3 minute boundary", () => {
    expect(expiryFor(at(1800), 180, 45)).toBe(at(1980));
    expect(expiryFor(at(1800 + 60), 180, 45)).toBe(at(1980));
  });

  it("keeps the round open until the cutoff, then moves to the next one", () => {
    // 46 s before the boundary: still this round.
    expect(expiryFor(at(1980 - 46), 180, 45)).toBe(at(1980));
    // Exactly 45 s before: the purchase time is over, the trade joins the next round.
    expect(expiryFor(at(1980 - 45), 180, 45)).toBe(at(2160));
    expect(expiryFor(at(1980 - 1), 180, 45)).toBe(at(2160));
  });

  it("always leaves more than the cutoff and at most cutoff plus one round", () => {
    for (const [duration, cutoff] of [[180, 45], [300, 60], [900, 120]] as const) {
      for (let now = 10_000; now < 10_000 + duration * 2; now += 7) {
        const left = expiryFor(at(now), duration, cutoff) / 1000 - now;
        expect(left).toBeGreaterThan(cutoff);
        expect(left).toBeLessThanOrEqual(cutoff + duration);
        expect((now + left) % duration).toBe(0);
      }
    }
  });

  it("ignores the milliseconds of the clock", () => {
    expect(expiryFor(at(1800) + 999, 180, 45)).toBe(at(1980));
  });

  it("places the purchase time one cutoff before the expiry", () => {
    expect(purchaseEnd(at(1980), 45)).toBe(at(1935));
  });

  it("formats what is left", () => {
    expect(countdown(148_000)).toBe("2:28");
    expect(countdown(147_001)).toBe("2:28");
    expect(countdown(-5)).toBe("0:00");
    expect(countdown(3_723_000)).toBe("1:02:03");
    expect(countdownPadded(43_000)).toBe("00:43");
    expect(durationLabel(180)).toBe("3 min");
    expect(durationLabel(3600)).toBe("1 hour");
    expect(durationLabel(604_800)).toBe("7 days");
  });
});

describe("amounts", () => {
  it("parses what a person types into base units", () => {
    expect(parseAmount("25")).toBe(25_000_000n);
    expect(parseAmount("12.5")).toBe(12_500_000n);
    expect(parseAmount("$1,250.00")).toBe(1_250_000_000n);
    expect(parseAmount(" 0.000001 ")).toBe(1n);
    expect(parseAmount(".5")).toBe(500_000n);
    expect(parseAmount("7.")).toBe(7_000_000n);
  });

  it("writes an exact amount that parses back to the same units", () => {
    // What the "All" shortcuts put in a field: every unit, not the cents on screen.
    expect(exactAmount(99_999_999n)).toBe("99.999999");
    expect(exactAmount(250_000_000n)).toBe("250.00");
    expect(exactAmount("1899989999")).toBe("1899.989999");
    for (const units of [1n, 9_994n, 99_999_999n, 1_250_000_000n, 899_989_999n]) {
      expect(parseAmount(exactAmount(units))).toBe(units);
    }
  });

  it("refuses what is not an amount", () => {
    for (const text of ["", " ", ".", "-5", "1e3", "abc", "1.2.3", "0.0000001", "12,5.x"]) {
      expect(parseAmount(text), text).toBeNull();
    }
  });

  it("does not lose precision where a float would", () => {
    expect(parseAmount("0.1")! + parseAmount("0.2")!).toBe(300_000n);
    expect(parseAmount("9007199254740993")).toBe(9_007_199_254_740_993_000_000n);
  });

  it("prints base units as dollars", () => {
    expect(usd(1_209_500_000n)).toBe("$1,209.50");
    expect(usd("25000000")).toBe("$25.00");
    expect(usd(-25_000_000n)).toBe("-$25.00");
    expect(usd(21_000_000n, { signed: true })).toBe("+$21.00");
    expect(usd(0n, { signed: true })).toBe("$0.00");
    expect(usdShort(75_000_000n)).toBe("$75");
    expect(usdShort(12_500_000n)).toBe("$12.50");
    expect(usd(5_000_000_000n, { cents: false })).toBe("$5,000");
  });

  it("never rounds a balance up", () => {
    expect(usd(1_999_999n)).toBe("$1.99");
    expect(formatUnits(999_999n, 6, 2, 2)).toBe("0.99");
  });

  it("reads the API's decimal strings, and nothing else", () => {
    expect(toBig("1000000")).toBe(1_000_000n);
    expect(toBig("-3")).toBe(-3n);
    expect(toBig("1.5")).toBe(0n);
    expect(toBig(undefined)).toBe(0n);
    expect(toBig(null)).toBe(0n);
  });

  it("computes a payout as the validators do: floor(stake * bps / 10000)", () => {
    expect(mulBps(tusd(25), 8400)).toBe(21_000_000n);
    expect(mulBps(1n, 8400)).toBe(0n);
    expect(mulBps(3n, 5000)).toBe(1n);
  });

  it("prints ADA and prices", () => {
    expect(ada("46800000")).toBe("46.80 ADA");
    expect(formatPrice(46883.994, 2)).toBe("46,883.99");
    expect(formatPrice(0.45213, 4)).toBe("0.4521");
  });
});

describe("keys and addresses", () => {
  // RFC 8032 section 7.1, TEST 1: the Ed25519 secret key, its public key, and
  // the signature of the empty message.
  const secret = "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60";
  const pub = "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a";
  // Computed outside this code base: BLAKE2b-224 of `pub` with Python's
  // hashlib (digest_size=28), and the bech32 text with the BIP-173 reference
  // encoder written out in Python, over 0x60 (testnet) or 0x61 (mainnet)
  // followed by that hash.
  const hash = "35dedd2982a03cf39e7dce03c839994ffdec2ec6b04f1cf2d40e61a3";
  const testnet = "addr_test1vq6aahffs2sreuu70h8q8jpen98lmmpwc6cy788j6s8xrgc64xuck";
  const mainnet = "addr1vy6aahffs2sreuu70h8q8jpen98lmmpwc6cy788j6s8xrgcpajqhn";

  it("derives the public key of RFC 8032 test 1", () => {
    expect(publicKey(secret)).toBe(pub);
  });

  it("hashes a public key to the key hash", () => {
    expect(keyHash(pub)).toBe(hash);
  });

  it("builds the enterprise address", () => {
    expect(enterpriseAddress(hash)).toBe(testnet);
    expect(enterpriseAddress(hash, true)).toBe(mainnet);
  });

  it("reads the key hash back from an address, bech32 or hex", () => {
    expect(paymentKeyHash(testnet)).toBe(hash);
    expect(paymentKeyHash(`60${hash}`)).toBe(hash);
    // A base address (type 0): payment key hash, then a stake key hash.
    expect(paymentKeyHash(`00${hash}${"ab".repeat(28)}`)).toBe(hash);
    expect(toBech32Address(`60${hash}`)).toBe(testnet);
    expect(addressNetwork(testnet)).toBe(0);
    expect(addressNetwork(mainnet)).toBe(1);
  });

  it("refuses an address paid to a script", () => {
    expect(() => paymentKeyHash(`70${hash}`)).toThrow();
    expect(() => paymentKeyHash(`10${hash}${"ab".repeat(28)}`)).toThrow();
  });

  it("signs the 32 bytes of a transaction hash, verified by Node's own Ed25519", () => {
    const txHash = "c7d2".padEnd(64, "5a");
    const signature = signTxHash(secret, txHash);
    expect(signature).toHaveLength(128);
    // SubjectPublicKeyInfo of an Ed25519 key: a fixed 12-byte prefix, then the key.
    const key = createPublicKey({
      key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(pub, "hex")]),
      format: "der",
      type: "spki",
    });
    expect(verify(null, Buffer.from(txHash, "hex"), key, Buffer.from(signature, "hex"))).toBe(true);
    // Signed as bytes, not as the hex text.
    expect(verify(null, Buffer.from(txHash, "utf-8"), key, Buffer.from(signature, "hex"))).toBe(false);
    expect(verifyTxHash(pub, txHash, signature)).toBe(true);
    expect(verifyTxHash(pub, "00".repeat(32), signature)).toBe(false);
  });

  it("refuses to sign anything that is not a 32-byte hash", () => {
    expect(() => signTxHash(secret, "abcd")).toThrow();
  });

  it("round-trips hex", () => {
    expect(toHex(fromHex("00ff10"))).toBe("00ff10");
    expect(() => fromHex("abc")).toThrow();
    expect(() => fromHex("zz")).toThrow();
    expect(shorten("c7d2aaaaaaaaaaaaaaaa51be")).toBe("c7d2…51be");
  });
});

describe("the vault screen's arithmetic", () => {
  it("writes a yearly figure with its sign, coarser as it grows", () => {
    expect(signedPct(0.238)).toBe("+23.8%");
    expect(signedPct(-0.0421)).toBe("-4.2%");
    expect(signedPct(0.0004)).toBe("+0.04%");
    expect(signedPct(0)).toBe("+0.00%");
    expect(signedPct(2.5)).toBe("+250%");
    expect(signedPct(12.5)).toBe("+1,250%");
  });

  it("locks every share for a withdrawal within a cent of the whole", () => {
    const vault = { liquid: tusd(1_100), shares: tusd(1_000) };
    const yours = { shares: tusd(100), value: tusd(110) };
    expect(sharesToWithdraw(tusd(110), vault, yours)).toEqual({ shares: tusd(100), whole: true });
    expect(sharesToWithdraw(tusd(110) - 9_999n, vault, yours)).toEqual({ shares: tusd(100), whole: true });
    // $55 at an exit price of $1.10 is 50 shares.
    expect(sharesToWithdraw(tusd(55), vault, yours)).toEqual({ shares: tusd(50), whole: false });
    expect(sharesToWithdraw(tusd(55), { liquid: 0n, shares: tusd(1_000) }, yours).shares).toBe(0n);
  });

  it("buys shares at the entry price, one for one in an empty vault", () => {
    expect(sharesForDeposit(tusd(127), 1.27, tusd(1_000))).toBe(tusd(100));
    expect(sharesForDeposit(tusd(500), 1, 0n)).toBe(tusd(500));
    expect(sharesForDeposit(tusd(500), 0, tusd(1_000))).toBe(0n);
  });

  it("says what a win pays and what the vault keeps on average", () => {
    const feeds = [{ payoutBps: 8400 }, { payoutBps: 8200 }, { payoutBps: 8000 }];
    expect(payoutRange(feeds)).toBe("80 to 84%");
    expect(edgeRange(feeds)).toBe("$8 to $10");
    expect(payoutRange([{ payoutBps: 8500 }])).toBe("85%");
    expect(edgeRange([{ payoutBps: 8500 }])).toBe("$7.50");
  });
});
