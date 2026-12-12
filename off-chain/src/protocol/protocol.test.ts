import { deserializeDatum, serializeData } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import {
  type Account,
  accountDatumCbor,
  decidedDatum,
  decodeAccount,
  decodeMarketDatum,
  decodeParams,
  hexToText,
  marketAction,
  type Params,
  paramsData,
  type PlutusJson,
  type Position,
  positionDatum,
  textToHex,
  vaultDatum,
  type Withdrawal,
  withdrawalDatum,
} from "./codec.js";
import {
  amountForShares,
  claimAmount,
  entryNav,
  exposureOk,
  feeOk,
  MAX_PROTOCOL_FEE_BPS,
  MIN_SHARES,
  outcome,
  protocolFee,
  quiet,
  reserveFor,
  reserveOk,
  resultAt,
  sharesForDeposit,
} from "./math.js";
import { bundledBlueprint, hasBundledBlueprint, protocolScripts, tusdScript } from "./scripts.js";

const KEY = "ab".repeat(28);
const OTHER = "cd".repeat(28);
// A preprod base address and an enterprise one.
const BASE =
  "addr_test1qrz7qx6ax4pglvegzwxsau9whzle30emnra3x9xehwq36k9d309zjg6xv5c23dp4jzc2rvqemc49pyf2zrxgrj64lkys765avg";

describe("datum codecs", () => {
  it("round-trips an account", () => {
    const account: Account = { owner: KEY, session: OTHER, sessionExpiry: 1_800_000_000_000 };
    expect(decodeAccount(accountDatumCbor(account))).toEqual(account);
  });

  it("round-trips the vault state", () => {
    const cbor = serializeData(vaultDatum({ shares: 5_000_000_000n, reserved: 42n, fees: 7n }));
    expect(decodeMarketDatum(cbor, 0)).toEqual({
      kind: "vault",
      vault: { shares: 5_000_000_000n, reserved: 42n, fees: 7n },
    });
  });

  it("round-trips a position paid to a wallet", () => {
    const position: Position = {
      owner: KEY,
      payout: { address: BASE, datum: null },
      feed: "ADA/USD",
      side: "lower",
      strike: 45_210_000n,
      openedAt: 1_800_000_000_000,
      expiry: 1_800_000_180_000,
      stake: 10_000_000n,
      reserve: 8_000_000n,
    };
    const decoded = decodeMarketDatum(serializeData(positionDatum(position)), 0);
    expect(decoded).toEqual({ kind: "position", position });
  });

  it("round-trips a position paid into a trading account", () => {
    const account: Account = { owner: KEY, session: OTHER, sessionExpiry: 1_800_000_000_000 };
    const position: Position = {
      owner: KEY,
      payout: { address: BASE, datum: accountDatumCbor(account) },
      feed: "BTC/USD",
      side: "higher",
      strike: 9_725_000_000_000n,
      openedAt: 1,
      expiry: 2,
      stake: 1n,
      reserve: 1n,
    };
    const decoded = decodeMarketDatum(serializeData(positionDatum(position)), 0);
    expect(decoded).toEqual({ kind: "position", position });
    if (decoded.kind === "position") {
      expect(decodeAccount(decoded.position.payout.datum!)).toEqual(account);
    }
  });

  it("round-trips a withdrawal request", () => {
    const withdrawal: Withdrawal = {
      owner: KEY,
      payout: { address: BASE, datum: null },
      shares: 250_000_000n,
      claimableAt: 1_800_001_860_000,
    };
    const decoded = decodeMarketDatum(serializeData(withdrawalDatum(withdrawal)), 0);
    expect(decoded).toEqual({ kind: "withdrawal", withdrawal });
  });

  it("round-trips what a position closed without the vault leaves behind", () => {
    const decoded = decodeMarketDatum(serializeData(decidedDatum(8_000_000n)), 0);
    expect(decoded).toEqual({ kind: "decided", reserve: 8_000_000n });
    // It is not a position: nothing that reads positions takes it for one.
    expect(decoded.kind).not.toBe("position");
  });

  it("round-trips the protocol parameters", () => {
    const params: Params = {
      paused: true,
      oracle: "ea".repeat(32),
      payoutMinBps: 7_000,
      payoutMaxBps: 9_500,
      minStake: 1_000_000n,
      maxStake: 1_000_000_000n,
      maxExposureBps: 2_500,
      minLeadMs: 20_000,
      maxDurationMs: 3_600_000,
      maxQuoteAgeMs: 150_000,
      refundDelayMs: 600_000,
      withdrawDelayMs: 1_800_000,
      autoPayMaxBps: 100,
      protocolFeeBps: 50,
      treasury: OTHER,
    };
    const json = deserializeDatum<PlutusJson>(serializeData(paramsData(params)));
    expect(decodeParams(json)).toEqual(params);
    expect(decodeParams(deserializeDatum<PlutusJson>(serializeData(paramsData({ ...params, paused: false })))).paused).toBe(false);
  });

  it("writes feed names as bytes", () => {
    expect(textToHex("ADA/USD")).toBe("4144412f555344");
    expect(hexToText("4144412f555344")).toBe("ADA/USD");
  });
});

describe("vault arithmetic (the same as on-chain/lib/tick/math.ak)", () => {
  it("issues the first shares one for one", () => {
    expect(sharesForDeposit(0n, 0n, 5_000_000_000n)).toBe(5_000_000_000n);
    expect(MIN_SHARES).toBe(1_000_000n);
  });

  it("rounds shares down for the depositor and payouts down for the leaver", () => {
    // 3 shares over a vault worth 10: one more unit buys 0.3 of a share.
    expect(sharesForDeposit(10n, 3n, 1n)).toBe(0n);
    expect(sharesForDeposit(10n, 3n, 4n)).toBe(1n);
    expect(amountForShares(10n, 3n, 1n)).toBe(3n);
    expect(amountForShares(10n, 3n, 3n)).toBe(10n);
  });

  it("prices a deposit with every open position counted as won", () => {
    // Nothing open: the entry price is the share price.
    expect(entryNav(1_000n, 0n, 7_000)).toBe(1_000n);
    // 70 set aside at a lowest payout of 70%: stakes of at most 100.
    expect(entryNav(930n, 70n, 7_000)).toBe(1_100n);
    // Rounded up, against the depositor.
    expect(entryNav(900n, 100n, 7_000)).toBe(1_143n);
  });

  it("pays a withdrawal its part of what is free, rounded down", () => {
    expect(claimAmount(300n, 200n, 67n)).toBe(100n);
    expect(claimAmount(300n, 200n, 200n)).toBe(300n);
    expect(claimAmount(0n, 200n, 67n)).toBe(0n);
    expect(claimAmount(300n, 0n, 0n)).toBe(0n);
  });

  it("takes the protocol's fee on a stake, rounded down and within its bounds", () => {
    // 0.5% of 10 tUSD.
    expect(protocolFee(10_000_000n, 50)).toBe(50_000n);
    expect(protocolFee(199n, 50)).toBe(0n);
    expect(protocolFee(200n, 50)).toBe(1n);
    expect(protocolFee(10_000_000n, 0)).toBe(0n);
    // The same bounds as the validator's: the rate is at most 2% ...
    expect(MAX_PROTOCOL_FEE_BPS).toBe(200);
    expect(feeOk(10_000_000n, 9_000_000n, 200_000n, 200)).toBe(true);
    expect(feeOk(10_000_000n, 7_000_000n, 201_000n, 201)).toBe(false);
    expect(feeOk(10_000_000n, 9_000_000n, 0n, -1)).toBe(false);
    // ... and the fee at most the vault's margin at even odds: at 95%, 0.25 of 10.
    expect(feeOk(10_000_000n, 9_500_000n, 250_000n, 200)).toBe(true);
    expect(feeOk(10_000_000n, 9_500_000n, 250_001n, 200)).toBe(false);
    // The default, 0.5%, fits under the highest payout the band allows.
    expect(feeOk(25_000_000n, reserveFor(25_000_000n, 9_500), protocolFee(25_000_000n, 50), 50)).toBe(true);
  });

  it("calls the vault quiet while a small part of it is at stake", () => {
    expect(quiet(1_000n, 0n, 100)).toBe(true);
    expect(quiet(990n, 10n, 100)).toBe(true);
    expect(quiet(989n, 11n, 100)).toBe(false);
    expect(quiet(999n, 1n, 0)).toBe(false);
  });

  it("never lets entering and leaving take value from those who stay", () => {
    // Whatever is open, shares bought at the entry price redeem at most what
    // was paid for them at the exit price of the same moment.
    for (const [liquid, reserved, shares, amount] of [
      [10_000_000n, 0n, 7_000_000n, 1_234_567n],
      [4_900_000_000n, 102_000_000n, 5_000_000_000n, 100_000_000n],
      [750n, 250n, 1_000n, 77n],
    ] as const) {
      const issued = sharesForDeposit(entryNav(liquid, reserved, 7_000), shares, amount);
      const back = claimAmount(liquid + amount, shares + issued, issued);
      expect(back).toBeLessThanOrEqual(amount);
    }
  });

  it("never lets a deposit and a withdrawal of the same shares take value", () => {
    for (const [nav, shares, amount] of [
      [10_000_000n, 7_000_000n, 1_234_567n],
      [5_002_000_000n, 5_000_000_000n, 100_000_000n],
      [999n, 1_000n, 77n],
    ] as const) {
      const issued = sharesForDeposit(nav, shares, amount);
      const back = amountForShares(nav + amount, shares + issued, issued);
      expect(back).toBeLessThanOrEqual(amount);
    }
  });

  it("keeps the reserve inside the payout band", () => {
    expect(reserveFor(10_000_000n, 8_000)).toBe(8_000_000n);
    expect(reserveOk(10_000_000n, 8_000_000n, 7_000, 9_500)).toBe(true);
    expect(reserveOk(10_000_000n, 6_999_999n, 7_000, 9_500)).toBe(false);
    expect(reserveOk(10_000_000n, 9_500_001n, 7_000, 9_500)).toBe(false);
  });

  it("caps the vault's exposure", () => {
    expect(exposureOk(2_500n, 10_000n, 2_500)).toBe(true);
    expect(exposureOk(2_501n, 10_000n, 2_500)).toBe(false);
  });

  it("decides a position as the validator does", () => {
    expect(resultAt("higher", 100n, 101n)).toBe("won");
    expect(resultAt("higher", 100n, 99n)).toBe("lost");
    expect(resultAt("lower", 100n, 99n)).toBe("won");
    expect(resultAt("lower", 100n, 101n)).toBe("lost");
    expect(resultAt("higher", 100n, 100n)).toBe("tie");
    expect(outcome("won", 10n, 8n)).toEqual({ toTrader: 18n, toVault: 0n });
    expect(outcome("lost", 10n, 8n)).toEqual({ toTrader: 0n, toVault: 18n });
    expect(outcome("tie", 10n, 8n)).toEqual({ toTrader: 10n, toVault: 8n });
    expect(outcome("refund", 10n, 8n)).toEqual({ toTrader: 10n, toVault: 8n });
  });
});

// The blueprint is the contract with the on-chain component. It may be absent
// (nothing built yet): these then skip.
(hasBundledBlueprint() ? describe : describe.skip)("the bundled blueprint", () => {
  it("holds the three validators this library binds to", () => {
    const titles = bundledBlueprint!.validators.map((v) => v.title);
    for (const wanted of ["tusd.tusd.mint", "market.market.mint", "market.market.spend", "account.account.spend"]) {
      expect(titles).toContain(wanted);
    }
  });

  it("numbers the datums and redeemers as the validator does", () => {
    type Constructor = { index: number; title: string; fields: { title?: string }[] };
    const definitions = (bundledBlueprint as unknown as { definitions: Record<string, { anyOf: Constructor[] }> })
      .definitions;
    const named = (type: string, title: string) =>
      definitions[`tick/types/${type}`]!.anyOf.find((c) => c.title === title)!;
    const shape = (data: unknown) => {
      const json = deserializeDatum<PlutusJson>(serializeData(data as Parameters<typeof serializeData>[0]));
      return json as unknown as { constructor: number; fields: unknown[] };
    };
    const price = { feed: "ADA/USD", time: 1_800_000_000_000, price: 101n, signature: "ab".repeat(64) };

    const decide = named("MarketAction", "Decide");
    expect(decide.fields.map((f) => f.title)).toEqual(["price", "payout_out", "rest_out"]);
    const sent = shape(marketAction.decide(price, 1, 2));
    expect(Number(sent.constructor)).toBe(decide.index);
    expect(sent.fields).toHaveLength(3);

    const decided = named("MarketDatum", "DecidedState");
    expect(decided.fields.map((f) => f.title)).toEqual(["reserve"]);
    expect(Number(shape(decidedDatum(1n)).constructor)).toBe(decided.index);

    const collect = named("MarketAction", "Collect");
    expect(collect.fields.map((f) => f.title)).toEqual(["vault_out"]);
    expect(Number(shape(marketAction.collect(0)).constructor)).toBe(collect.index);

    // The vault's datum, field for field.
    const vault = named("MarketDatum", "VaultState");
    expect(vault.fields.map((f) => f.title)).toEqual(["shares", "reserved", "fees"]);
    const written = shape(vaultDatum({ shares: 1n, reserved: 2n, fees: 3n }));
    expect(Number(written.constructor)).toBe(vault.index);
    expect(written.fields).toHaveLength(3);

    expect(Number(shape(marketAction.close()).constructor)).toBe(named("MarketAction", "Close").index);
    expect(Number(shape(marketAction.settle(0, 1, [price])).constructor)).toBe(named("MarketAction", "Settle").index);
  });

  it("derives one script hash for the market's policy and address", () => {
    const tusd = tusdScript();
    expect(tusd.policyId).toHaveLength(56);
    expect(tusd.unit).toBe(tusd.policyId + textToHex("tUSD"));
    const scripts = protocolScripts(
      {
        seed: { txHash: "00".repeat(32), outputIndex: 0 },
        settingsPolicy: KEY,
        settingsTokenName: textToHex("settings"),
      },
      "preprod",
    );
    expect(scripts.market.hash).toHaveLength(56);
    expect(scripts.market.vaultUnit.startsWith(scripts.market.hash)).toBe(true);
    expect(scripts.market.address.startsWith("addr_test1")).toBe(true);
    expect(scripts.account.address.startsWith("addr_test1")).toBe(true);
    // Another seed is another market, with another account script bound to it.
    const other = protocolScripts(
      {
        seed: { txHash: "00".repeat(32), outputIndex: 1 },
        settingsPolicy: KEY,
        settingsTokenName: textToHex("settings"),
      },
      "preprod",
    );
    expect(other.market.hash).not.toBe(scripts.market.hash);
    expect(other.account.hash).not.toBe(scripts.account.hash);
  });
});
