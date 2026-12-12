import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import {
  type BuiltTx,
  deserializeAddress,
  keySigner,
  MeshWallet,
  type Signer,
  YaciProvider,
} from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { deployProtocol } from "../deploy.js";
import {
  defaultParams,
  resolveNetwork,
  signSubmitWait,
  topupOnDevnet,
  waitForTx,
  waitUntil,
} from "../node.js";
import { generateKeyPair, signPrice } from "../oracle/sign.js";
import type { Account } from "./codec.js";
import { hasBundledBlueprint } from "./scripts.js";
import { chainTime, ProtocolSettings } from "./settings.js";
import { type AccountView, Tick, type VaultView } from "./tick.js";

// End-to-end on a real local devnet (Yaci DevKit): deploy an instance, then
// run the whole life of the protocol against it. Gated so it runs ONLY when a
// devnet is available and the on-chain blueprint has been built:
//
//   • INDEXER_URL: written to ../.env by `just -f devnet/Justfile dev`, or
//     exported by the devnet component's ephemeral `just test`.
//   • a bundled blueprint: produced by the on-chain `just build`.
//
// Otherwise it skips, so `just test` stays green with no devnet.

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();

// When set (by the end-to-end CI smoke test), a skip is a failure, but only
// once a devnet is actually live (INDEXER_URL set).
const requireDevnet = (process.env.CARDANO_INIT_REQUIRE_DEVNET ?? "").trim() !== "";

if (requireDevnet && indexerUrl !== "" && !hasBundledBlueprint()) {
  describe("The protocol on a Yaci devnet", () => {
    it("must run under CARDANO_INIT_REQUIRE_DEVNET (devnet is live)", () => {
      throw new Error(
        "Devnet is live but no bundled blueprint: build the on-chain component first.",
      );
    });
  });
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const TUSD = 1_000_000n;
const PRICE = 100_000_000n; // 1.00 in chain units

async function poll<T>(fn: () => Promise<T>, ok: (v: T) => boolean, tries = 90): Promise<T> {
  let last!: T;
  for (let i = 0; i < tries; i++) {
    last = await fn();
    if (ok(last)) return last;
    await wait(1000);
  }
  throw new Error("timed out waiting for the devnet to reach the expected state");
}

(canRun ? describe : describe.skip)("The protocol on a Yaci devnet", () => {
  it("runs a market from launch to the last withdrawal", async () => {
    const provider = new YaciProvider(indexerUrl, adminUrl);

    // The operator: a fresh wallet funded by the devnet faucet. It deploys,
    // pays fees, and here also plays the liquidity provider and the trader.
    const brewed = MeshWallet.brew();
    const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
    const wallet = new MeshWallet({
      networkId: 0,
      fetcher: provider,
      submitter: provider,
      key: { type: "mnemonic", words },
    });
    await wallet.init();
    const address = await wallet.getChangeAddress();
    const owner = deserializeAddress(address).pubKeyHash;

    // NOTE: Yaci's topup amount is in ADA, not lovelace.
    await topupOnDevnet(provider, address, "10"); // collateral
    for (let i = 0; i < 4; i++) await topupOnDevnet(provider, address, "2000");
    await poll(
      () => provider.fetchAddressUTxOs(address),
      (utxos) => utxos.length >= 5,
    );

    const network = await resolveNetwork(
      { network: "preprod", provider: { kind: "yaci", url: indexerUrl, adminUrl } },
      provider,
    );

    // Keys the operator service would hold (oracle) and the browser (session).
    const oracle = generateKeyPair();
    const session = generateKeyPair();
    // The key that collects the protocol's fee: not the operator's. The fee
    // starts at nil and is turned on at the end, through Settings.
    const treasury = generateKeyPair();
    const params = {
      ...defaultParams(oracle.publicKey, "devnet", treasury.keyHash),
      protocolFeeBps: 0,
      minLeadMs: 5_000,
      refundDelayMs: 6_000,
    };

    const deployment = await deployProtocol({
      provider,
      network,
      networkName: "devnet",
      wallet,
      params,
    });
    const tick = new Tick({ provider, network, deployment });
    await tick.loadReferenceScripts();
    const settings = new ProtocolSettings({
      provider,
      wallet,
      network,
      deployment: deployment.settings,
    });
    expect((await settings.read()).params).toEqual(params);

    const tusd = tick.scripts.tusd.unit;
    const walletTusd = async () =>
      (await provider.fetchAddressUTxOs(address)).reduce(
        (sum, u) => sum + BigInt(u.output.amount.find((a) => a.unit === tusd)?.quantity ?? 0),
        0n,
      );
    const submit = (built: BuiltTx) => signSubmitWait(provider, built, address);
    const signWith = async (built: BuiltTx, ...signers: Signer[]) => {
      await built.sign({ signers: [wallet, ...signers] });
      return built;
    };

    // Faucet, then liquidity: 5,000 tUSD into the vault for 5,000 shares.
    await submit(await tick.faucet({ payer: wallet, to: address, amount: 10_000n * TUSD }));
    expect(await walletTusd()).toBe(10_000n * TUSD);
    await submit(await tick.vaultDeposit({ payer: wallet, amount: 5_000n * TUSD }));
    let vault = await tick.fetchVault();
    expect(vault.liquid).toBe(5_000n * TUSD);
    expect(vault.state).toEqual({ shares: 5_000n * TUSD, reserved: 0n, fees: 0n });

    // One tap: 100 tUSD into a trading account that names the session key.
    const account: Account = {
      owner,
      session: session.keyHash,
      sessionExpiry: Date.now() + 3_600_000,
    };
    await submit(await tick.accountFund({ payer: wallet, account, amount: 100n * TUSD }));
    const funded = await tick.fetchAccount(owner);
    expect(funded.map((u) => u.tusd)).toEqual([100n * TUSD]);

    // Three trades, each built on the unconfirmed one before it, signed by
    // the trading key and the oracle, and submitted without waiting.
    const now = Date.now();
    const expiry = now + 30_000;
    const stake = 10n * TUSD;
    const reserve = 8n * TUSD;
    const trades = [
      { side: "higher", strike: PRICE }, // price 1.01 at expiry: wins
      { side: "lower", strike: PRICE }, // loses
      { side: "higher", strike: (PRICE * 101n) / 100n }, // exactly on the strike: tie
    ] as const;
    const pending: BuiltTx[] = [];
    let vaultView: VaultView = vault;
    let accountUtxos: AccountView[] = funded;
    const settingsUtxo = await tick.fetchSettings();
    for (const trade of trades) {
      const { built } = await tick.open({
        payer: wallet,
        after: pending,
        source: { kind: "account", utxos: accountUtxos, signer: "session" },
        feed: "ADA/USD",
        side: trade.side,
        strike: trade.strike,
        openedAt: now,
        expiry,
        stake,
        reserve,
        oracleKeyHash: oracle.keyHash,
        until: now + 25_000,
        vault: vaultView,
        settings: settingsUtxo,
      });
      await signWith(built, keySigner(oracle.secretKey), keySigner(session.secretKey));
      const out = (label: string) => built.outputs.find((o) => o.label === label)!;
      vaultView = tick.vaultView(out("vault"));
      accountUtxos = [tick.accountView(out("account"))!];
      pending.push(built);
    }
    for (const built of pending) await built.submit();
    await waitForTx(provider, pending[2]!.txHash, address);

    const open = await poll(
      () => tick.fetchPositions(),
      (positions) => positions.length === 3,
    );
    expect(open.every((p) => p.position.owner === owner)).toBe(true);
    vault = await tick.fetchVault();
    expect(vault.liquid).toBe(5_000n * TUSD - 3n * reserve);
    expect(vault.state.reserved).toBe(3n * reserve);
    expect((await tick.fetchAccount(owner)).map((u) => u.tusd)).toEqual([70n * TUSD]);

    // A price the oracle did not sign settles nothing.
    await waitUntil(provider, expiry);
    const closePrice = (PRICE * 101n) / 100n;
    const forged = { ...signPrice(generateKeyPair().secretKey, "ADA/USD", expiry, closePrice) };
    await expect(
      tick.settle({ payer: wallet, positions: open, prices: [forged] }),
    ).rejects.toThrow();

    // Settle the batch at 1.01: a win, a loss and a tie in one transaction.
    const settled = await tick.settle({
      payer: wallet,
      positions: open,
      prices: [signPrice(oracle.secretKey, "ADA/USD", expiry, closePrice)],
    });
    expect(settled.results.map((r) => r.result).sort()).toEqual(["lost", "tie", "won"]);
    await submit(settled.built);
    await poll(
      () => tick.fetchPositions(),
      (positions) => positions.length === 0,
    );
    vault = await tick.fetchVault();
    // The vault paid 8 to the winner and took 10 from the loser.
    expect(vault.liquid).toBe(5_002n * TUSD);
    expect(vault.state).toEqual({ shares: 5_000n * TUSD, reserved: 0n, fees: 0n });
    // The account got the win (18) and the tie's stake (10) as new UTxOs.
    const after = await poll(
      () => tick.fetchAccount(owner),
      (utxos) => utxos.length === 3,
    );
    expect(after.map((u) => u.tusd).sort()).toEqual([10n * TUSD, 18n * TUSD, 70n * TUSD].sort());

    // The next trade gathers all three account UTxOs, and comes from the
    // trading key alone: without the oracle's signature it does not build.
    const again = Date.now();
    const tradeFromAccount = (oracleKeyHash: string) =>
      tick.open({
        payer: wallet,
        source: { kind: "account", utxos: after, signer: "session" },
        feed: "ADA/USD",
        side: "lower",
        strike: PRICE,
        openedAt: again,
        expiry: again + 12_000,
        stake,
        reserve,
        oracleKeyHash,
        until: again + 10_000,
      });

    // Paused: opening is refused by the market validator.
    const setPaused = async (paused: boolean) => {
      // A short validity window: the apply waits for it to end.
      const proposal = await settings.propose({ ...params, paused }, undefined, 20_000);
      await submit(proposal.built);
      await waitUntil(provider, proposal.applyAfter);
      await submit(await settings.apply());
      expect((await settings.read()).params.paused).toBe(paused);
    };
    await setPaused(true);
    await expect(tradeFromAccount(oracle.keyHash)).rejects.toThrow();
    await setPaused(false);

    // A position the oracle never prices: refunded after the delay.
    const start = Date.now();
    const stale = await tick.open({
      payer: wallet,
      source: { kind: "account", utxos: await tick.fetchAccount(owner), signer: "session" },
      feed: "ADA/USD",
      side: "lower",
      strike: PRICE,
      openedAt: start,
      expiry: start + 12_000,
      stake,
      reserve,
      oracleKeyHash: oracle.keyHash,
      until: start + 10_000,
    });
    await signWith(stale.built, keySigner(oracle.secretKey), keySigner(session.secretKey));
    await stale.built.submit();
    await waitForTx(provider, stale.built.txHash, address);
    const stalePositions = await poll(
      () => tick.fetchPositions(),
      (positions) => positions.length === 1,
    );
    // Too early: the validator refuses the refund.
    await expect(
      tick.refund({ payer: wallet, positions: stalePositions, from: await chainTime(provider) }),
    ).rejects.toThrow();
    await waitUntil(provider, start + 12_000 + params.refundDelayMs + 2_000);
    await submit(
      await tick.refund({
        payer: wallet,
        positions: stalePositions,
        from: start + 12_000 + params.refundDelayMs,
      }),
    );
    vault = await tick.fetchVault();
    expect(vault.liquid).toBe(5_002n * TUSD);
    expect(vault.state.reserved).toBe(0n);

    // The owner takes everything out of the trading account: 98 tUSD.
    const balance = await poll(
      () => tick.fetchAccount(owner),
      (utxos) => utxos.reduce((sum, u) => sum + u.tusd, 0n) === 98n * TUSD,
    );
    const before = await walletTusd();
    await submit(await tick.accountWithdraw({ payer: wallet, utxos: balance, amount: "all" }));
    expect(await walletTusd()).toBe(before + 98n * TUSD);
    expect(await tick.fetchAccount(owner)).toEqual([]);

    // A trade straight from the wallet, no trading account: wins, paid to
    // the wallet.
    const direct = Date.now();
    const fromWallet = await tick.open({
      payer: wallet,
      source: { kind: "wallet", address, owner },
      feed: "BTC/USD",
      side: "higher",
      strike: PRICE,
      openedAt: direct,
      expiry: direct + 12_000,
      stake,
      reserve,
      oracleKeyHash: oracle.keyHash,
      until: direct + 10_000,
    });
    await signWith(fromWallet.built, keySigner(oracle.secretKey));
    await fromWallet.built.submit();
    await waitForTx(provider, fromWallet.built.txHash, address);
    await waitUntil(provider, direct + 12_000);
    const held = await walletTusd();
    const win = await tick.settle({
      payer: wallet,
      positions: await tick.fetchPositions(),
      prices: [signPrice(oracle.secretKey, "BTC/USD", direct + 12_000, PRICE + 1n)],
    });
    expect(win.results.map((r) => r.result)).toEqual(["won"]);
    await submit(win.built);
    expect(await walletTusd()).toBe(held + stake + reserve);

    // Closing without the vault. Three trades end together: one wins, one
    // loses, one ties. The first two are decided on their own, in
    // transactions that do not spend the vault, so nobody who keeps the vault
    // busy can keep them from landing; the vault takes in what they left.
    const round = Date.now();
    const closing = round + 30_000;
    const plan = [
      { side: "higher", strike: PRICE, stake: 10n * TUSD, reserve: 8n * TUSD }, // wins at 1.00000001
      { side: "lower", strike: PRICE, stake: 8n * TUSD, reserve: 6n * TUSD }, // loses
      { side: "higher", strike: PRICE + 1n, stake: 10n * TUSD, reserve: 8n * TUSD }, // ties
    ] as const;
    const opening: BuiltTx[] = [];
    let onVault: VaultView = await tick.fetchVault();
    const freeBefore = onVault.liquid;
    for (const trade of plan) {
      const { built } = await tick.open({
        payer: wallet,
        after: opening,
        source: { kind: "wallet", address, owner },
        feed: "ETH/USD",
        side: trade.side,
        strike: trade.strike,
        openedAt: round,
        expiry: closing,
        stake: trade.stake,
        reserve: trade.reserve,
        oracleKeyHash: oracle.keyHash,
        until: round + 25_000,
        vault: onVault,
      });
      await signWith(built, keySigner(oracle.secretKey));
      onVault = tick.vaultView(built.outputs.find((o) => o.label === "vault")!);
      opening.push(built);
    }
    for (const built of opening) await built.submit();
    await waitForTx(provider, opening[2]!.txHash, address);
    const three = await poll(
      () => tick.fetchPositions(),
      (positions) => positions.length === 3,
    );
    const placed = (index: number) =>
      three.find(
        (p) => p.position.side === plan[index]!.side && p.position.strike === plan[index]!.strike && p.position.stake === plan[index]!.stake,
      )!;
    await waitUntil(provider, closing);
    const signed = signPrice(oracle.secretKey, "ETH/USD", closing, PRICE + 1n);
    const spendsVault = (built: BuiltTx) =>
      built.inputs.some((input) => (input.value[tick.scripts.market.vaultUnit] ?? 0n) > 0n);

    // Only the oracle's price for that moment decides.
    await expect(
      tick.decide({
        payer: wallet,
        position: placed(0),
        price: signPrice(generateKeyPair().secretKey, "ETH/USD", closing, PRICE + 1n),
      }),
    ).rejects.toThrow();
    await expect(
      tick.decide({
        payer: wallet,
        position: placed(0),
        price: signPrice(oracle.secretKey, "ETH/USD", closing - 1_000, PRICE + 1n),
      }),
    ).rejects.toThrow();

    // The winner is paid in full, and the vault is not touched.
    const vaultBefore = await tick.fetchVault();
    const had = await walletTusd();
    const first = await tick.decide({ payer: wallet, position: placed(0), price: signed });
    expect(first.result.result).toBe("won");
    expect(spendsVault(first.built)).toBe(false);
    await submit(first.built);
    expect(await walletTusd()).toBe(had + 18n * TUSD);
    let decided = await poll(
      () => tick.fetchDecided(),
      (found) => found.length === 1,
    );
    expect(decided[0]).toMatchObject({ reserve: 8n * TUSD, held: 0n });
    expect((await tick.fetchPositions()).length).toBe(2);
    vault = await tick.fetchVault();
    expect(vault.utxo.txHash).toBe(vaultBefore.utxo.txHash);
    expect(vault.state.reserved).toBe(22n * TUSD);

    // The vault takes it in, in a transaction that does nothing else: there
    // is nothing to collect from a win, and its reserve is released.
    const takeIn = await tick.settle({ payer: wallet, positions: [], decided, prices: [] });
    expect(takeIn.results).toEqual([]);
    await submit(takeIn.built);
    vault = await tick.fetchVault();
    expect(vault.liquid).toBe(freeBefore - 22n * TUSD);
    expect(vault.state.reserved).toBe(14n * TUSD);

    // The loser gets nothing: stake and reserve wait for the vault.
    const second = await tick.decide({ payer: wallet, position: placed(1), price: signed });
    expect(second.result.result).toBe("lost");
    expect(spendsVault(second.built)).toBe(false);
    await submit(second.built);
    expect(await walletTusd()).toBe(had + 18n * TUSD);
    decided = await poll(
      () => tick.fetchDecided(),
      (found) => found.length === 1,
    );
    expect(decided[0]).toMatchObject({ reserve: 6n * TUSD, held: 14n * TUSD });

    // The tie is settled through the vault as usual, and the same
    // transaction takes the loser's stake and reserve in.
    const together = await tick.settle({
      payer: wallet,
      positions: [placed(2)],
      decided,
      prices: [signed],
    });
    expect(together.results.map((r) => r.result)).toEqual(["tie"]);
    await submit(together.built);
    expect(await walletTusd()).toBe(had + 28n * TUSD);
    vault = await tick.fetchVault();
    // Paid 8 to the winner, took 8 from the loser.
    expect(vault.liquid).toBe(freeBefore);
    expect(vault.state.reserved).toBe(0n);
    expect(await tick.fetchDecided()).toEqual([]);
    expect(await tick.fetchPositions()).toEqual([]);

    // The liquidity provider asks to leave. The shares wait in a request, and
    // nothing is paid before the notice is over.
    vault = await tick.fetchVault();
    expect(vault.liquid).toBe(4_994n * TUSD);
    const lpBefore = await walletTusd();
    const asked = await tick.vaultRequest({
      payer: wallet,
      owner,
      to: address,
      shares: 2_000n * TUSD,
      until: Date.now() + 20_000,
    });
    await submit(asked.built);
    let requests = await poll(
      () => tick.fetchRequests(),
      (found) => found.length === 1,
    );
    expect(requests[0]!.withdrawal).toEqual(asked.withdrawal);
    expect(asked.withdrawal.claimableAt).toBeGreaterThanOrEqual(Date.now() + params.withdrawDelayMs - 5_000);
    expect(await walletTusd()).toBe(lpBefore);
    expect((await tick.fetchVault()).state).toEqual({ shares: 5_000n * TUSD, reserved: 0n, fees: 0n });
    // Too early: the validator refuses the payment.
    await expect(
      tick.vaultClaim({ payer: wallet, requests, from: await chainTime(provider) }),
    ).rejects.toThrow();

    // They change their mind and take the shares back.
    await submit(await tick.vaultCancel({ payer: wallet, requests }));
    await poll(
      () => tick.fetchRequests(),
      (found) => found.length === 0,
    );

    // A request of another owner (a key of its own), due while a large trade
    // is open: more than 1% of the vault is at stake, so the exit price is
    // well below the share price.
    const provider2 = generateKeyPair();
    const theirs = await tick.vaultRequest({
      payer: wallet,
      owner: provider2.keyHash,
      to: address,
      shares: 1_000n * TUSD,
      until: Date.now() + 20_000,
    });
    await submit(theirs.built);
    requests = await poll(
      () => tick.fetchRequests(),
      (found) => found.length === 1,
    );
    const busy = Date.now();
    const large = await tick.open({
      payer: wallet,
      source: { kind: "wallet", address, owner },
      feed: "BTC/USD",
      side: "higher",
      strike: PRICE,
      openedAt: busy,
      expiry: busy + 75_000,
      stake: 100n * TUSD,
      reserve: 80n * TUSD,
      oracleKeyHash: oracle.keyHash,
      until: busy + 10_000,
    });
    await signWith(large.built, keySigner(oracle.secretKey));
    await large.built.submit();
    await waitForTx(provider, large.built.txHash, address);
    await waitUntil(provider, theirs.withdrawal.claimableAt + 2_000);
    const due = theirs.withdrawal.claimableAt + 1_000;
    // Nobody else can pay them out at that price: without the owner among
    // the signers the validator refuses.
    await expect(
      tick.vaultClaim({ payer: wallet, requests, from: due, signedBy: [] }),
    ).rejects.toThrow();
    // The owner can take it: their part of what is free, 1,000 of 5,000
    // shares of 4,994 - 80.
    const heldNow = await walletTusd();
    const taken = await tick.vaultClaim({ payer: wallet, requests, from: due });
    expect(taken.paid.map((p) => p.amount)).toEqual([(4_914n * TUSD) / 5n]);
    await signWith(taken.built, keySigner(provider2.secretKey));
    await taken.built.submit();
    await waitForTx(provider, taken.built.txHash, address);
    expect(await walletTusd()).toBe(heldNow + (4_914n * TUSD) / 5n);
    expect((await tick.fetchVault()).state).toEqual({ shares: 4_000n * TUSD, reserved: 80n * TUSD, fees: 0n });
    // The trade loses: what the leaver left behind stays with the others.
    await waitUntil(provider, busy + 75_000);
    const lost = await tick.settle({
      payer: wallet,
      positions: await tick.fetchPositions(),
      prices: [signPrice(oracle.secretKey, "BTC/USD", busy + 75_000, PRICE - 1n)],
    });
    expect(lost.results.map((r) => r.result)).toEqual(["lost"]);
    await submit(lost.built);

    // The first provider asks again, for everything that is left.
    const leaving = await tick.vaultRequest({
      payer: wallet,
      owner,
      to: address,
      shares: 4_000n * TUSD,
      until: Date.now() + 20_000,
    });
    await submit(leaving.built);
    requests = await poll(
      () => tick.fetchRequests(),
      (found) => found.length === 1,
    );

    // When the notice is over they leave with all of it. The wallet played
    // every part, so in the end it holds the vault's result: 5,002 - 8.
    await waitUntil(provider, leaving.withdrawal.claimableAt + 2_000);
    const paid = await tick.vaultClaim({
      payer: wallet,
      requests,
      from: leaving.withdrawal.claimableAt + 1_000,
    });
    const rest = 4_994n * TUSD - (4_914n * TUSD) / 5n + 100n * TUSD;
    expect(paid.paid.map((p) => p.amount)).toEqual([rest]);
    await submit(paid.built);
    expect(await walletTusd()).toBe(lpBefore + 4_994n * TUSD);
    expect(await tick.fetchRequests()).toEqual([]);
    expect((await tick.fetchVault()).state).toEqual({ shares: 0n, reserved: 0n, fees: 0n });

    // ------------------------------------------------- the protocol's fee
    // Settings turn the fee on: 0.5% of every stake, for the treasury's key.
    const feeOn = await settings.propose({ ...params, protocolFeeBps: 50 }, undefined, 20_000);
    await submit(feeOn.built);
    await waitUntil(provider, feeOn.applyAfter);
    await submit(await settings.apply());
    expect((await settings.read()).params).toMatchObject({ protocolFeeBps: 50, treasury: treasury.keyHash });

    await submit(await tick.vaultDeposit({ payer: wallet, amount: 1_000n * TUSD }));
    const feeAt = Date.now();
    const charged = await tick.open({
      payer: wallet,
      source: { kind: "wallet", address, owner },
      feed: "ADA/USD",
      side: "higher",
      strike: PRICE,
      openedAt: feeAt,
      expiry: feeAt + 30_000,
      stake: 100n * TUSD,
      reserve: 90n * TUSD,
      oracleKeyHash: oracle.keyHash,
      until: feeAt + 10_000,
    });
    await signWith(charged.built, keySigner(oracle.secretKey));
    await charged.built.submit();
    await waitForTx(provider, charged.built.txHash, address);
    // The vault put up the reserve and set 0.50 aside for the protocol. The
    // fee sits in the vault's UTxO and is not the providers'.
    vault = await tick.fetchVault();
    expect(vault.liquid).toBe(909n * TUSD + TUSD / 2n);
    expect(vault.state).toEqual({ shares: 1_000n * TUSD, reserved: 90n * TUSD, fees: TUSD / 2n });
    expect(vault.utxo.value[tusd]).toBe(910n * TUSD);

    // Only the treasury takes it out: with nobody's signature, or the
    // operator's, the validator refuses. And no more than is there.
    await expect(tick.collect({ payer: wallet, signedBy: [] })).rejects.toThrow();
    await expect(tick.collect({ payer: wallet, signedBy: [owner] })).rejects.toThrow();
    await expect(tick.collect({ payer: wallet, amount: TUSD })).rejects.toThrow("More than the fees");
    const heldBefore = await walletTusd();
    const collected = await tick.collect({ payer: wallet });
    expect(collected.amount).toBe(TUSD / 2n);
    await signWith(collected.built, keySigner(treasury.secretKey));
    await collected.built.submit();
    await waitForTx(provider, collected.built.txHash, address);
    expect(await walletTusd()).toBe(heldBefore + TUSD / 2n);
    // Nothing of the providers' moved, and the open trade is still covered.
    vault = await tick.fetchVault();
    expect(vault.liquid).toBe(909n * TUSD + TUSD / 2n);
    expect(vault.state).toEqual({ shares: 1_000n * TUSD, reserved: 90n * TUSD, fees: 0n });
    await expect(tick.collect({ payer: wallet })).rejects.toThrow("No fees");

    // The trade loses: stake and reserve are the providers', the fee was the
    // protocol's either way.
    await waitUntil(provider, feeAt + 30_000);
    const ended = await tick.settle({
      payer: wallet,
      positions: await tick.fetchPositions(),
      prices: [signPrice(oracle.secretKey, "ADA/USD", feeAt + 30_000, PRICE - 1n)],
    });
    expect(ended.results.map((r) => r.result)).toEqual(["lost"]);
    await submit(ended.built);
    vault = await tick.fetchVault();
    expect(vault.liquid).toBe(1_099n * TUSD + TUSD / 2n);
    expect(vault.state).toEqual({ shares: 1_000n * TUSD, reserved: 0n, fees: 0n });
  }, 900_000);
});
