import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import { deserializeAddress, MeshWallet, resolveTxHash, YaciProvider } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { defaultParams, resolveNetwork, signSubmitWait, type TickEnv, topupOnDevnet } from "../node.js";
import { deployProtocol } from "../deploy.js";
import { generateKeyPair, signTxHash, toChainPrice } from "../oracle/sign.js";
import { FEEDS, SimSource } from "../oracle/source.js";
import { hasBundledBlueprint } from "../protocol/scripts.js";
import { Tick } from "../protocol/tick.js";
import { Bots } from "./bots.js";
import { type Connection, seedVault, startService } from "./run.js";
import type { ApiPosition } from "./service.js";
import { type FeedEvent, type LeaderRow, profileMessage } from "./social.js";

// The operator service end to end on a local devnet, driven over HTTP exactly
// as the web app drives it: the client holds a wallet and a trading key and
// only ever signs. Gated like the protocol test: it needs INDEXER_URL (a live
// devnet) and a bundled blueprint, and skips otherwise.

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const TUSD = 1_000_000n;

async function until<T>(fn: () => Promise<T>, ok: (v: T) => boolean, seconds = 90): Promise<T> {
  let last!: T;
  for (let i = 0; i < seconds * 2; i++) {
    last = await fn();
    if (ok(last)) return last;
    await wait(500);
  }
  throw new Error(`timed out; last value: ${JSON.stringify(last)}`);
}

function brew(provider: YaciProvider): MeshWallet {
  const brewed = MeshWallet.brew();
  const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
  return new MeshWallet({ networkId: 0, fetcher: provider, submitter: provider, key: { type: "mnemonic", words } });
}

(canRun ? describe : describe.skip)("The operator service on a Yaci devnet", () => {
  it("serves a player from the faucet to the last withdrawal", async () => {
    const provider = new YaciProvider(indexerUrl, adminUrl);
    const network = await resolveNetwork(
      { network: "preprod", provider: { kind: "yaci", url: indexerUrl, adminUrl } },
      provider,
    );

    // The operator: deploys, seeds the vault, runs the service.
    const operator = brew(provider);
    await operator.init();
    const operatorAddress = await operator.getChangeAddress();
    await topupOnDevnet(provider, operatorAddress, "10");
    for (let i = 0; i < 4; i++) await topupOnDevnet(provider, operatorAddress, "2000");
    await until(
      () => provider.fetchAddressUTxOs(operatorAddress),
      (utxos) => utxos.length >= 5,
    );
    const oracleKey = generateKeyPair();
    const deployment = await deployProtocol({
      provider,
      network,
      networkName: "devnet",
      wallet: operator,
      // Short rounds, so the test sees positions settle.
      // The operator is the treasury, and the protocol takes 0.5% of every stake.
      params: {
        ...defaultParams(oracleKey.publicKey, "devnet", deserializeAddress(operatorAddress).pubKeyHash),
        minLeadMs: 5_000,
      },
    });
    const tick = new Tick({ provider, network, deployment });
    await tick.loadReferenceScripts();
    await seedVault({ tick, provider, wallet: operator, amount: 20_000n * TUSD });

    const env: TickEnv = {
      network: "preprod",
      networkName: "devnet",
      networkId: 0,
      provider: { kind: "yaci", url: indexerUrl, adminUrl },
      mnemonic: [],
      oracleKey: oracleKey.secretKey,
    };
    const connection: Connection = { env, provider, wallet: operator, network };
    const logs: string[] = [];
    const running = await startService(connection, deployment, {
      port: 0,
      durations: [{ seconds: 20, cutoff: 8 }],
      priceSource: new SimSource(FEEDS),
      // A point more for every 10 tUSD that landed on a market in the last hour.
      payout: { quietBps: 9_000, busyBps: 9_500, stepBps: 100, fullVolume: 50n * TUSD, windowMs: 3_600_000 },
      log: (line) => logs.push(line),
    });

    const api = async (path: string, body?: unknown): Promise<{ status: number; body: any }> => {
      const response = await fetch(`${running.url}${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: body === undefined ? undefined : { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: response.status, body: await response.json() };
    };
    const ok = async (path: string, body?: unknown) => {
      const result = await api(path, body);
      if (result.status !== 200) throw new Error(`${path} → ${result.status} ${JSON.stringify(result.body)}`);
      return result.body;
    };

    try {
      // -------------------------------------------------------------- reads
      const config = await ok("/v1/config");
      expect(config.network).toBe("devnet");
      expect(config.priceSource).toBe("Simulated");
      expect(config.oracle).toBe(oracleKey.publicKey);
      expect(config.market.address).toBe(tick.scripts.market.address);
      expect(config.feeds.map((f: { id: string }) => f.id)).toContain("ADA/USD");
      expect(config.durations).toEqual([{ seconds: 20, cutoff: 8 }]);
      // Nothing was traded yet: every market pays the least, and says what
      // would raise it.
      expect(config.payout).toEqual({
        quietBps: 9_000,
        busyBps: 9_500,
        stepBps: 100,
        fullVolume: (50n * TUSD).toString(),
        windowMs: 3_600_000,
      });
      for (const feed of config.feeds) {
        expect(feed).toMatchObject({
          payoutBps: 9_000,
          volume: "0",
          next: { payoutBps: 9_100, volume: (10n * TUSD).toString() },
        });
      }
      expect((await ok("/v1/health")).ok).toBe(true);
      expect((await api("/v1/nothing")).status).toBe(404);

      await until(
        () => ok("/v1/prices?feed=ADA/USD&seconds=60"),
        (p) => p.points.length >= 2,
      );
      expect((await ok("/v1/vault")).nav).toBe((20_000n * TUSD).toString());

      // ------------------------------------------------------------- player
      // A new wallet with nothing in it, and a trading key made in the browser.
      const player = brew(provider);
      await player.init();
      const address = await player.getChangeAddress();
      const owner = deserializeAddress(address).pubKeyHash;
      const session = generateKeyPair();
      const balance = () => ok(`/v1/balance?owner=${owner}&address=${address}`);

      // The event stream, as the app keeps it open.
      const events: { event: string; data: any }[] = [];
      const stream = new AbortController();
      void (async () => {
        const response = await fetch(`${running.url}/v1/stream?owner=${owner}&address=${address}`, {
          signal: stream.signal,
        });
        const decoder = new TextDecoder();
        let buffer = "";
        for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
          buffer += decoder.decode(chunk, { stream: true });
          let cut: number;
          while ((cut = buffer.indexOf("\n\n")) >= 0) {
            const block = buffer.slice(0, cut);
            buffer = buffer.slice(cut + 2);
            const event = /^event: (.+)$/m.exec(block)?.[1];
            const data = /^data: (.+)$/m.exec(block)?.[1];
            if (event && data) events.push({ event, data: JSON.parse(data) });
          }
        }
      })().catch(() => {});

      const faucet = await ok("/v1/faucet", { address });
      expect(faucet.tusd).toBe((1_000n * TUSD).toString());
      expect((await api("/v1/faucet", { address })).body.error.code).toBe("FAUCET_WAIT");
      // Spendable at once: the service counts its own unconfirmed transactions.
      expect((await balance()).wallet.tusd).toBe((1_000n * TUSD).toString());
      await until(balance, (b) => BigInt(b.wallet.lovelace) >= 30_000_000n);

      const walletTx = async (action: string, params: Record<string, unknown>) => {
        const draft = await ok("/v1/tx/build", { action, params, wallet: { changeAddress: address } });
        const signed = await player.signTx(draft.tx, true);
        return { draft, result: await ok("/v1/tx/submit", { id: draft.id, witnessSet: signed }) };
      };

      // Open the trading account: 200 tUSD, tradeable by the session key.
      const sessionExpiry = Date.now() + 3_600_000;
      await walletTx("account.fund", {
        amount: (200n * TUSD).toString(),
        session: { keyHash: session.keyHash, expiry: sessionExpiry },
      });
      const funded = await balance();
      expect(funded.account.tusd).toBe((200n * TUSD).toString());
      expect(funded.wallet.tusd).toBe((800n * TUSD).toString());
      expect(funded.account.session).toEqual({ keyHash: session.keyHash, expiry: sessionExpiry });

      // ------------------------------------------------------------ one tap
      const tap = async (side: "higher" | "lower", stake: bigint, feed = "ADA/USD") => {
        const quoted = await ok("/v1/trade", { owner, feed, side, stake: stake.toString(), duration: 20 });
        const signature = signTxHash(session.secretKey, quoted.txHash);
        const signed = await ok("/v1/trade/sign", { id: quoted.id, ...signature });
        return signed.position as ApiPosition;
      };

      // Three taps in a row, none waiting for a block, the first standing on
      // the account funding that is itself not in a block yet.
      const started = Date.now();
      const taps = [
        await tap("higher", 10n * TUSD),
        await tap("lower", 20n * TUSD),
        await tap("higher", 5n * TUSD, "BTC/USD"),
      ];
      expect(Date.now() - started).toBeLessThan(15_000);
      for (const position of taps) expect(position.state).toBe("sending");
      expect(new Set(taps.map((p) => p.id)).size).toBe(3);
      // The first one found a quiet market: 10 staked, 9 on top for a win.
      expect(BigInt(taps[0]!.payout)).toBe(19n * TUSD);
      expect((await balance()).account.tusd).toBe((165n * TUSD).toString());

      // A stale draft: two quotes over the same vault, the first one signed.
      const first = await ok("/v1/trade", { owner, feed: "ADA/USD", side: "higher", stake: "1000000", duration: 20 });
      const second = await ok("/v1/trade", { owner, feed: "ADA/USD", side: "lower", stake: "1000000", duration: 20 });
      await ok("/v1/trade/sign", { id: first.id, ...signTxHash(session.secretKey, first.txHash) });
      const refused = await api("/v1/trade/sign", { id: second.id, ...signTxHash(session.secretKey, second.txHash) });
      expect(refused.status).toBe(409);
      expect(refused.body.error.code).toBe("REBUILD");
      expect(refused.body.draft.id).toBe(second.id);
      expect(refused.body.draft.txHash).not.toBe(second.txHash);
      // Signing the rebuilt transaction goes through; the position keeps its id.
      const again = await ok("/v1/trade/sign", {
        id: second.id,
        ...signTxHash(session.secretKey, refused.body.draft.txHash),
      });
      expect(again.position.id).toBe(second.position.id);

      // A signature by another key is refused, and the draft stays usable.
      const third = await ok("/v1/trade", { owner, feed: "ETH/USD", side: "higher", stake: "2000000", duration: 20 });
      const forged = await api("/v1/trade/sign", {
        id: third.id,
        ...signTxHash(generateKeyPair().secretKey, third.txHash),
      });
      expect(forged.status).toBe(400);
      expect(forged.body.error.code).toBe("MISSING_SIGNATURE");
      await ok("/v1/trade/sign", { id: third.id, ...signTxHash(session.secretKey, third.txHash) });

      // Limits are answered before anything is built.
      expect((await api("/v1/trade", { owner, feed: "ADA/USD", side: "higher", stake: "1", duration: 20 })).body.error.code).toBe("STAKE_LIMIT");
      expect((await api("/v1/trade", { owner, feed: "ADA/USD", side: "up", stake: "1000000", duration: 20 })).body.error.code).toBe("BAD_SIDE");
      expect((await api("/v1/trade", { owner, feed: "DOGE/USD", side: "higher", stake: "1000000", duration: 20 })).status).toBe(404);

      // --------------------------------------------------------- settlement
      // The keeper settles every position with the oracle's price at expiry.
      const all = [...taps.map((p) => p.id), first.position.id, second.position.id, third.position.id];
      const closed = await until(
        async () => (await ok(`/v1/positions?owner=${owner}`)) as { open: ApiPosition[]; closed: ApiPosition[] },
        (list) => list.open.length === 0 && list.closed.length === all.length,
        120,
      );
      let expected = 200n * TUSD;
      for (const position of closed.closed) {
        expect(all).toContain(position.id);
        expect(position.closeTx).toMatch(/^[0-9a-f]{64}$/);
        const strike = toChainPrice(position.strike);
        const close = toChainPrice(position.closePrice!);
        const wins = position.side === "higher" ? close > strike : close < strike;
        expect(position.state).toBe(close === strike ? "tie" : wins ? "won" : "lost");
        expected -= BigInt(position.stake);
        if (position.state === "won") expected += BigInt(position.payout);
        if (position.state === "tie") expected += BigInt(position.stake);
      }
      const settled = await until(balance, (b) => b.account.tusd === expected.toString());
      expect(settled.account.tusd).toBe(expected.toString());

      // Every position was reported as sending, then open, then closed.
      for (const id of all) {
        const states = events.filter((e) => e.event === "position" && e.data.id === id).map((e) => e.data.state);
        expect(states[0]).toBe("sending");
        expect(states).toContain("open");
        expect(["won", "lost", "tie"]).toContain(states[states.length - 1]);
      }
      expect(events.some((e) => e.event === "price")).toBe(true);
      expect(events.some((e) => e.event === "balance")).toBe(true);
      expect(events.some((e) => e.event === "vault")).toBe(true);

      // ------------------------------------------------------------ payouts
      // What a win pays follows the stakes that landed on a market. 32 tUSD
      // on ADA/USD are three steps up from 90%; the others stayed quiet.
      const feedNow = async (id: string) =>
        (await ok("/v1/config")).feeds.find((f: { id: string }) => f.id === id) as {
          payoutBps: number;
          volume: string;
          next: { payoutBps: number; volume: string } | null;
        };
      expect(await feedNow("ADA/USD")).toMatchObject({
        payoutBps: 9_300,
        volume: (32n * TUSD).toString(),
        next: { payoutBps: 9_400, volume: (40n * TUSD).toString() },
      });
      expect(await feedNow("BTC/USD")).toMatchObject({ payoutBps: 9_000, volume: (5n * TUSD).toString() });
      // Every position was paid at the rate of the moment it was quoted,
      // somewhere between the two.
      for (const position of closed.closed) {
        const rate = Number(((BigInt(position.payout) - BigInt(position.stake)) * 10_000n) / BigInt(position.stake));
        expect(rate).toBeGreaterThanOrEqual(9_000);
        expect(rate).toBeLessThanOrEqual(9_300);
      }
      // The open page was told as it happened, step by step.
      const steps = events.filter((e) => e.event === "payout" && e.data.feed === "ADA/USD").map((e) => e.data.payoutBps);
      expect(steps[steps.length - 1]).toBe(9_300);
      expect([...steps].sort((a, b) => a - b)).toEqual(steps);
      // A page that still shows more than the market pays is told so, and
      // nothing is built: nobody is paid less than they saw.
      const behind = await api("/v1/trade", {
        owner,
        feed: "ADA/USD",
        side: "higher",
        stake: "1000000",
        duration: 20,
        minPayoutBps: 9_400,
      });
      expect(behind.status).toBe(409);
      expect(behind.body.error.code).toBe("PAYOUT_MOVED");

      // ------------------------------------------------------------- social
      // Everybody is told of every trade and every result, under a name, and
      // the leaderboard adds them up: winnings less lost stakes.
      const told = () => events.filter((e) => e.event === "feed").map((e) => e.data as FeedEvent);
      await until(async () => told(), (feed) => feed.filter((e) => e.kind !== "open").length === all.length);
      expect(told().filter((e) => e.kind === "open" && e.owner === owner)).toHaveLength(all.length);
      const social = await ok(`/v1/social?owner=${owner}`);
      expect(social.you).toMatchObject({ owner, bot: false, custom: false });
      expect(social.you.name).toMatch(/^[A-Z][a-z]+ [A-Z][a-z]+ [1-9][0-9]$/);
      expect(config.avatars).toContain(social.you.avatar);
      expect(social.feed).toHaveLength(all.length * 2);
      expect(social.feed[0].name).toBe(social.you.name);
      expect(social.you.rows.all).toMatchObject({ rank: 1, trades: all.length, name: social.you.name });
      expect(BigInt(social.you.rows.all.pnl)).toBe(expected - 200n * TUSD);
      expect(social.leaders.day).toEqual([social.you.rows.day]);
      expect(social.online).toBe(1);
      expect((await ok("/v1/social")).you).toBeNull();

      // A name of one's own. The change is signed by the trading key the
      // account names on chain; nobody else's key will do.
      const avatar = config.avatars[3] as string;
      const rename = (name: string, key = session.secretKey, at = Date.now(), signedName = name) =>
        api("/v1/profile", {
          owner,
          name,
          avatar,
          issuedAt: at,
          ...signTxHash(key, Buffer.from(profileMessage(owner, at, avatar, signedName), "utf-8").toString("hex")),
        });
      expect((await rename("Sóng Thần", generateKeyPair().secretKey)).body.error.code).toBe("NOT_YOURS");
      expect((await rename("Sóng Thần", session.secretKey, Date.now(), "Another")).body.error.code).toBe("BAD_SIGNATURE");
      expect((await rename("Sóng Thần", session.secretKey, Date.now() - 1_200_000)).body.error.code).toBe("STALE");
      expect((await rename("<b>x</b>")).body.error.code).toBe("BAD_NAME");
      const renamedAt = Date.now();
      const renamed = await rename("  Sóng   Thần ", session.secretKey, renamedAt, "  Sóng   Thần ");
      expect(renamed.body.profile).toEqual({ owner, name: "Sóng Thần", avatar, bot: false, custom: true });
      // The same signed change cannot be played again.
      expect((await rename("  Sóng   Thần ", session.secretKey, renamedAt, "  Sóng   Thần ")).status).toBe(409);
      const named = await ok(`/v1/social?owner=${owner}`);
      expect(named.you.name).toBe("Sóng Thần");
      expect(named.leaders.all[0]).toMatchObject({ owner, name: "Sóng Thần", avatar });
      await until(async () => events, (list) => list.some((e) => e.event === "profile" && e.data.name === "Sóng Thần"));

      // The vault holds what the players lost and paid what they won, less the
      // protocol's fee on each stake: 0.5%, set aside when the trade opened.
      const feeOf = (p: ApiPosition) => (BigInt(p.stake) * 50n) / 10_000n;
      const fees = closed.closed.reduce((sum, p) => sum + feeOf(p), 0n);
      expect(fees).toBeGreaterThan(0n);
      const vault = await ok("/v1/vault");
      expect(vault.reserved).toBe("0");
      expect(BigInt(vault.nav)).toBe(20_000n * TUSD + 200n * TUSD - expected - fees);
      // The fees are in the vault's UTxO, and in none of the providers' figures.
      expect(vault).toMatchObject({ fees: fees.toString(), feesCollected: "0", protocolFeeBps: 50 });
      // Its record says the same: what it kept, less what it paid and the fees,
      // is its change, and the share price moved by that over the one for one
      // it started at.
      expect(vault.day.trades).toBe(6);
      expect(BigInt(vault.day.kept) - BigInt(vault.day.paid)).toBe(200n * TUSD - expected);
      expect(vault.day.fees).toBe(fees.toString());
      expect(vault.performance.sharePriceThen).toBe(1);
      expect(vault.performance.change).toBeCloseTo(
        Number(200n * TUSD - expected - fees) / Number(20_000n * TUSD),
        9,
      );
      // A devnet minutes old has no yearly figure yet.
      expect(vault.performance.apy).toBeNull();

      // ------------------------------------------------------ wallet-signed
      // A trade paid from the wallet: the wallet signs, the win goes back to it.
      const { result: traded } = await walletTx("trade", {
        feed: "SOL/USD",
        side: "lower",
        stake: (50n * TUSD).toString(),
        duration: 20,
        // What the page showed for a market nobody traded yet.
        minPayoutBps: 9_000,
      });
      expect(traded.position.oneTap).toBe(false);
      expect(BigInt(traded.position.payout)).toBe(95n * TUSD);
      const fromWallet = await until(
        async () => (await ok(`/v1/positions?owner=${owner}`)).closed.find((p: ApiPosition) => p.id === traded.position.id),
        (p) => p !== undefined,
        120,
      );
      // 50 tUSD landed on SOL/USD: it pays the most now, with no step left.
      expect(await feedNow("SOL/USD")).toMatchObject({ payoutBps: 9_500, volume: (50n * TUSD).toString(), next: null });
      let walletExpected = 750n * TUSD;
      if (fromWallet.state === "won") walletExpected += BigInt(fromWallet.payout);
      if (fromWallet.state === "tie") walletExpected += 50n * TUSD;
      await until(balance, (b) => b.wallet.tusd === walletExpected.toString());

      // Liquidity: deposit 100 tUSD, hold shares, take them out again.
      await walletTx("vault.deposit", { amount: (100n * TUSD).toString() });
      const mine = await until(
        () => ok(`/v1/vault?address=${address}`),
        (v) => BigInt(v.yourShares) > 0n,
      );
      expect(BigInt(mine.yourValue)).toBeGreaterThan(99n * TUSD);

      // Liquidity straight from the trading account: of the next 100 tUSD, 60
      // come out of it and 40 out of the wallet, in one signed transaction.
      const held = await balance();
      await walletTx("vault.deposit", { amount: (100n * TUSD).toString(), fromAccount: (60n * TUSD).toString() });
      const moved = await until(
        balance,
        (b) => b.account.tusd === (BigInt(held.account.tusd) - 60n * TUSD).toString(),
      );
      expect(moved.wallet.tusd).toBe((BigInt(held.wallet.tusd) - 40n * TUSD).toString());
      const both = await until(
        () => ok(`/v1/vault?address=${address}`),
        (v) => BigInt(v.yourValue) > 199n * TUSD,
      );
      // More than the account holds is refused before anything is built.
      const tooMuch = await walletTx("vault.deposit", {
        amount: (5_000n * TUSD).toString(),
        fromAccount: (5_000n * TUSD).toString(),
      }).catch((error: Error) => error);
      expect(String(tooMuch)).toContain("NO_FUNDS");

      // Leaving takes notice: the shares go into a request, and nothing is
      // paid yet.
      const mineNow = () => ok(`/v1/vault?address=${address}`);
      const walletBefore = BigInt((await balance()).wallet.tusd);
      const half = (BigInt(both.yourShares) / 2n).toString();
      const { draft: asked } = await walletTx("vault.withdraw", { shares: half });
      expect(asked.summary.claimableAt).toBeGreaterThan(Date.now() + 15_000);
      const waiting = await until(mineNow, (v) => v.requests.length === 1);
      expect(waiting.requests[0]).toMatchObject({
        shares: half,
        state: "waiting",
        claimableAt: asked.summary.claimableAt,
      });
      expect(BigInt(waiting.yourShares)).toBe(BigInt(both.yourShares) - BigInt(half));
      expect(BigInt((await balance()).wallet.tusd)).toBe(walletBefore);
      // Not even its owner is paid early, and nobody else can take it back.
      const request = waiting.requests[0].id as string;
      const early = await api("/v1/tx/build", {
        action: "vault.claim",
        params: { request },
        wallet: { changeAddress: address },
      });
      expect(early.body.error.code).toBe("NOT_DUE");
      const notYours = await api("/v1/tx/build", {
        action: "vault.cancel",
        params: { request },
        wallet: { changeAddress: operatorAddress },
      });
      expect(notYours.body.error.code).toBe("NOT_YOURS");
      // The owner changes their mind: the shares come back.
      await walletTx("vault.cancel", { request });
      await until(mineNow, (v) => v.requests.length === 0 && v.yourShares === both.yourShares);

      // They ask again, for everything. When the notice is over the keeper
      // pays: the player signs nothing more.
      await walletTx("vault.withdraw", { shares: both.yourShares });
      const after = await until(mineNow, (v) => v.requests.length === 0 && v.yourShares === "0", 180);
      expect(after.yourValue).toBe("0");
      const paidOut = await until(balance, (b) => BigInt(b.wallet.tusd) > walletBefore + 199n * TUSD);
      expect(BigInt(paidOut.wallet.tusd)).toBeLessThanOrEqual(walletBefore + 200n * TUSD);
      const notice = events.find((e) => e.event === "withdrawal");
      expect(notice?.data.shares).toBe(both.yourShares);
      expect(BigInt(notice?.data.amount)).toBe(BigInt(paidOut.wallet.tusd) - walletBefore);
      expect(logs.some((line) => line.includes("Paying 1 withdrawal(s)"))).toBe(true);

      // Everything out of the trading account, back to the wallet.
      await walletTx("account.withdraw", { amount: "all" });
      const end = await until(balance, (b) => b.account.tusd === "0");
      expect(end.account.utxos).toBe(0);

      // An abandoned quote runs out.
      const late = await ok("/v1/trade", { owner, feed: "ADA/USD", side: "higher", stake: "1000000", duration: 20 }).catch(
        (error: Error) => error,
      );
      // The account is empty now: the service says so instead of building.
      expect(String(late)).toContain("NO_FUNDS");

      // --------------------------------------------------------------- fees
      // Seven trades so far, each with its fee in the vault. The operator is
      // the treasury of this instance: its keeper takes the fees out, and
      // nothing of the providers' moves.
      const owed = fees + feeOf(fromWallet);
      const withFees = await ok("/v1/vault");
      expect(withFees).toMatchObject({ fees: owed.toString(), feesCollected: "0" });
      expect((await ok("/v1/config")).params).toMatchObject({
        protocolFeeBps: 50,
        treasury: deserializeAddress(operatorAddress).pubKeyHash,
      });
      // The service counts what it has sent, the withdrawal it has just paid
      // included; the chain is asked once that has reached a block.
      const feesOnChain = await until(
        () => tick.fetchVault(),
        (v) => v.liquid + v.state.reserved === BigInt(withFees.nav),
      );
      expect(feesOnChain.state.fees).toBe(owed);
      expect(feesOnChain.utxo.value[tick.scripts.tusd.unit]).toBe(feesOnChain.liquid + owed);
      expect(BigInt(withFees.nav)).toBe(feesOnChain.liquid + feesOnChain.state.reserved);
      const operatorTusd = async () =>
        (await provider.fetchAddressUTxOs(operatorAddress)).reduce(
          (sum, u) => sum + BigInt(u.output.amount.find((a) => a.unit === tick.scripts.tusd.unit)?.quantity ?? 0),
          0n,
        );
      const operatorHeld = await operatorTusd();
      expect(await running.service.collectFees()).toBe(true);
      const collected = await until(() => ok("/v1/vault"), (v) => v.feesCollected === owed.toString(), 60);
      expect(collected).toMatchObject({ fees: "0", nav: withFees.nav, shares: withFees.shares, reserved: "0" });
      await until(operatorTusd, (held) => held === operatorHeld + owed);
      expect((await tick.fetchVault()).state.fees).toBe(0n);
      expect(logs.some((line) => line.startsWith("Collected") && line.includes("protocol fees"))).toBe(true);
      // Nothing is left to take.
      expect(await running.service.collectFees()).toBe(false);

      // --------------------------------------------------------------- bots
      // The house bots, on the same service: each is given funds, opens a
      // trading account under its own trading key and trades like the player
      // above; one fills the vault from the faucet. All are marked as bots.
      const navBefore = BigInt((await ok("/v1/vault")).nav);
      const target = navBefore + 12_000n * TUSD;
      const bots = new Bots({
        host: running.service,
        seed: oracleKey.secretKey,
        networkId: 0,
        count: 2,
        everyMs: 5_000,
        vaultTarget: target,
        minOperatorLovelace: 0n,
        waitMs: 4_000,
        log: (line) => logs.push(line),
      });
      const profiles = bots.profiles();
      running.service.social.setBots(profiles);
      const stepping = setInterval(() => void bots.step().catch(() => {}), 1_000);
      try {
        // Trades of both bots settle and land on the leaderboard, marked.
        const board = await until(
          () => ok("/v1/social"),
          (s) => s.leaders.all.filter((row: LeaderRow) => row.bot).length === 2,
          240,
        );
        const rows = board.leaders.all.filter((row: LeaderRow) => row.bot) as LeaderRow[];
        expect(rows.map((row) => row.name).sort()).toEqual(["Bill Bytes", "Charles Hodlskinson"]);
        expect(board.bots).toBe(3);
        expect(bots.trades).toBeGreaterThanOrEqual(2);
        const botEvents = told().filter((e) => e.bot);
        expect(botEvents.some((e) => e.kind === "open" && BigInt(e.stake!) >= 3n * TUSD)).toBe(true);
        expect((await ok("/v1/vault")).day.bots).toBeGreaterThanOrEqual(2);
        // A wallet's own key signs for it too. Nobody can take a bot's name.
        const other = generateKeyPair();
        const renameOther = (name: string, at = Date.now()) =>
          api("/v1/profile", {
            owner: other.keyHash,
            name,
            avatar,
            issuedAt: at,
            ...signTxHash(
              other.secretKey,
              Buffer.from(profileMessage(other.keyHash, at, avatar, name), "utf-8").toString("hex"),
            ),
          });
        expect((await renameOther("bill bytes")).body.error.code).toBe("BAD_NAME");
        expect((await renameOther("Own Key")).body.profile).toMatchObject({ owner: other.keyHash, name: "Own Key" });
        // The liquidity bot: a faucet's worth, then what is still missing to
        // the target. That is 2,000 less whatever the bots' trades have
        // brought the vault in the meantime, or more by what they took and
        // by the fees set aside: close to 2,000, on either side of it.
        const deposits = await until(
          async () => told().filter((e) => e.kind === "deposit" && e.name === "Jerome Printer"),
          (list) => list.length >= 2,
          240,
        );
        expect(BigInt(deposits[0]!.amount!)).toBe(10_000n * TUSD);
        expect(BigInt(deposits[1]!.amount!)).toBeGreaterThan(1_800n * TUSD);
        expect(BigInt(deposits[1]!.amount!)).toBeLessThan(2_200n * TUSD);
        await until(() => ok("/v1/vault"), (v) => BigInt(v.nav) > target - 500n * TUSD, 60);
      } finally {
        clearInterval(stepping);
      }

      stream.abort();
    } finally {
      await running.stop();
      if (logs.some((line) => line.includes("failed"))) console.log(logs.join("\n"));
    }
  }, 600_000);

  // The vault is one UTxO, and a deposit of one tUSD spends it. Someone who
  // has lost a trade can use that: get in ahead of the settlement, again and
  // again, until the position can be refunded. Here a stranger's deposit takes
  // the vault from under the keeper's settlement. The keeper has to see it on
  // the chain, give the settlement up without waiting for its validity to run
  // out, and close the position in a transaction that does not need the vault.
  it("closes a position whose settlement someone else outran, and lets go of one someone else closed", async () => {
    const raw = new YaciProvider(indexerUrl, adminUrl);
    const network = await resolveNetwork(
      { network: "preprod", provider: { kind: "yaci", url: indexerUrl, adminUrl } },
      raw,
    );
    const operator = brew(raw);
    await operator.init();
    const operatorAddress = await operator.getChangeAddress();
    await topupOnDevnet(raw, operatorAddress, "10");
    for (let i = 0; i < 4; i++) await topupOnDevnet(raw, operatorAddress, "2000");
    await until(
      () => raw.fetchAddressUTxOs(operatorAddress),
      (utxos) => utxos.length >= 5,
    );
    const oracleKey = generateKeyPair();
    const deployment = await deployProtocol({
      provider: raw,
      network,
      networkName: "devnet",
      wallet: operator,
      // The operator is the treasury, and the protocol takes 0.5% of every stake.
      params: {
        ...defaultParams(oracleKey.publicKey, "devnet", deserializeAddress(operatorAddress).pubKeyHash),
        minLeadMs: 5_000,
      },
    });
    const tick = new Tick({ provider: raw, network, deployment });
    await tick.loadReferenceScripts();
    await seedVault({ tick, provider: raw, wallet: operator, amount: 20_000n * TUSD });
    const vaultUnit = tick.scripts.market.vaultUnit;

    // The stranger: a wallet of its own, with a few tUSD from the faucet.
    const stranger = brew(raw);
    await stranger.init();
    const strangerAddress = await stranger.getChangeAddress();
    await topupOnDevnet(raw, strangerAddress, "10");
    await topupOnDevnet(raw, strangerAddress, "100");
    await until(
      () => raw.fetchAddressUTxOs(strangerAddress),
      (utxos) => utxos.length >= 2,
    );
    await signSubmitWait(
      raw,
      await tick.faucet({ payer: stranger, to: strangerAddress, amount: 10n * TUSD }),
      strangerAddress,
    );

    // The service submits through a provider the test can arm. Armed, it holds
    // back the next transaction that spends the vault, as a mempool does with
    // a transaction that lost the race for a block, and a transaction of the
    // stranger's lands instead: a deposit, which spends the vault, or a
    // `Decide` of the open position, which spends the position.
    let armed: "deposit" | "decide" | null = null;
    const heldBack: string[] = [];
    const provider = new Proxy(raw, {
      get(target, property) {
        if (property === "submitTx") {
          return async (tx: string) => {
            // A vault output: the script's hash, then the token's name.
            if (armed === null || !tx.includes(tick.scripts.market.hash) || !tx.includes("455641554c54")) {
              return target.submitTx(tx);
            }
            const how = armed;
            armed = null;
            if (how === "deposit") {
              const deposit = await tick.vaultDeposit({ payer: stranger, amount: 1n * TUSD });
              await signSubmitWait(raw, deposit, strangerAddress);
            } else {
              // The oracle's signed price is anyone's to use once it exists.
              const [open] = await tick.fetchPositions();
              const price = await running.oracle.signedAt(open!.position.feed, open!.position.expiry);
              const decided = await tick.decide({ payer: stranger, position: open!, price: price! });
              await signSubmitWait(raw, decided.built, strangerAddress);
            }
            const txHash = resolveTxHash(tx);
            heldBack.push(txHash);
            return txHash;
          };
        }
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });

    const env: TickEnv = {
      network: "preprod",
      networkName: "devnet",
      networkId: 0,
      provider: { kind: "yaci", url: indexerUrl, adminUrl },
      mnemonic: [],
      oracleKey: oracleKey.secretKey,
    };
    const logs: string[] = [];
    const running = await startService({ env, provider, wallet: operator, network }, deployment, {
      port: 0,
      durations: [{ seconds: 20, cutoff: 8 }],
      priceSource: new SimSource(FEEDS),
      log: (line) => logs.push(line),
    });
    const ok = async (path: string, body?: unknown) => {
      const response = await fetch(`${running.url}${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: body === undefined ? undefined : { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const json = await response.json();
      if (response.status !== 200) throw new Error(`${path} → ${response.status} ${JSON.stringify(json)}`);
      return json;
    };

    try {
      const player = brew(raw);
      await player.init();
      const address = await player.getChangeAddress();
      const owner = deserializeAddress(address).pubKeyHash;
      const session = generateKeyPair();
      const balance = () => ok(`/v1/balance?owner=${owner}&address=${address}`);
      const positions = async () =>
        (await ok(`/v1/positions?owner=${owner}`)) as { open: ApiPosition[]; closed: ApiPosition[] };
      await ok("/v1/faucet", { address });
      await until(balance, (b) => BigInt(b.wallet.lovelace) >= 30_000_000n);
      const draft = await ok("/v1/tx/build", {
        action: "account.fund",
        params: {
          amount: (100n * TUSD).toString(),
          session: { keyHash: session.keyHash, expiry: Date.now() + 3_600_000 },
        },
        wallet: { changeAddress: address },
      });
      await ok("/v1/tx/submit", { id: draft.id, witnessSet: await player.signTx(draft.tx, true) });

      // One trade, in a block before anything else happens.
      const stake = 10n * TUSD;
      const quoted = await ok("/v1/trade", { owner, feed: "ADA/USD", side: "higher", stake: stake.toString(), duration: 20 });
      await ok("/v1/trade/sign", { id: quoted.id, ...signTxHash(session.secretKey, quoted.txHash) });
      await until(positions, (list) => list.open.some((p) => p.state === "open"));
      const vaultBefore = await tick.fetchVault();

      // From here the keeper's next transaction on the vault is the settlement.
      armed = "deposit";
      const closed = await until(positions, (list) => list.closed.length === 1, 120);
      const position = closed.closed[0]!;

      // The settlement was held back, the stranger's deposit landed, and the
      // keeper saw it on the chain: it did not wait for the settlement's
      // validity to run out.
      expect(heldBack).toHaveLength(1);
      expect(logs.some((line) => line.includes("Outrun") && line.includes(heldBack[0]!))).toBe(true);
      expect(logs.some((line) => line.includes("No block in time"))).toBe(false);
      expect(logs.some((line) => line.includes(`Closing position ${position.id} without the vault`))).toBe(true);
      expect(position.closeTx).not.toBe(heldBack[0]);

      // The position ended as the oracle's price says, in a transaction that
      // spent no vault.
      const strike = toChainPrice(position.strike);
      const close = toChainPrice(position.closePrice!);
      expect(position.state).toBe(close === strike ? "tie" : close > strike ? "won" : "lost");
      const spent = (await raw.get(`txs/${position.closeTx}/utxos`)).inputs as { amount: { unit: string }[] }[];
      expect(spent.length).toBeGreaterThan(0);
      expect(spent.some((input) => input.amount.some((a) => a.unit === vaultUnit))).toBe(false);
      const reserve = BigInt(position.payout) - stake;
      const toTrader = position.state === "won" ? stake + reserve : position.state === "tie" ? stake : 0n;
      await until(balance, (b) => b.account.tusd === (100n * TUSD - stake + toTrader).toString());

      // The vault takes in what the position left: nothing stays set aside,
      // and its books show the stranger's deposit and the trade's result.
      const toVault = stake + reserve - toTrader;
      const vault = await until(
        () => tick.fetchVault(),
        (v) => v.state.reserved === 0n,
        60,
      );
      expect(vault.liquid).toBe(vaultBefore.liquid + 1n * TUSD + toVault);
      expect(await tick.fetchDecided()).toEqual([]);
      expect(logs.some((line) => line.includes("Taking in 1 position(s) closed without the vault"))).toBe(true);
      expect((await ok("/v1/vault")).reserved).toBe("0");
      expect((await ok("/v1/health")).settlement).toMatchObject({ due: 0, late: 0 });
      expect(logs.some((line) => line.includes("ALERT"))).toBe(false);

      // ------------------------------------------- closed by someone else
      // A `Decide` is anyone's to send. A second trade runs out, and this
      // time the stranger closes it with the oracle's price before the
      // keeper's settlement lands. The settlement then spends a position that
      // is gone, whatever the vault it stands on. The keeper has to see that
      // on the chain, drop the settlement instead of offering it until its
      // validity ends, take the result from the price, and take in what the
      // stranger's transaction left.
      const again = await ok("/v1/trade", { owner, feed: "ADA/USD", side: "lower", stake: stake.toString(), duration: 20 });
      await ok("/v1/trade/sign", { id: again.id, ...signTxHash(session.secretKey, again.txHash) });
      await until(positions, (list) => list.open.some((p) => p.state === "open"));
      const accountThen = BigInt((await balance()).account.tusd);
      const vaultThen = await tick.fetchVault();
      armed = "decide";
      const both = await until(positions, (list) => list.closed.length === 2, 120);
      const second = both.closed.find((p) => p.id !== position.id)!;

      expect(heldBack).toHaveLength(2);
      expect(logs.some((line) => line.includes("Spent by someone else") && line.includes(heldBack[1]!))).toBe(true);
      expect(logs.some((line) => line.includes("No block in time"))).toBe(false);
      // The keeper did not close it: it records the result and no transaction.
      expect(second.closeTx).toBeNull();
      const strike2 = toChainPrice(second.strike);
      const close2 = toChainPrice(second.closePrice!);
      expect(second.state).toBe(close2 === strike2 ? "tie" : close2 < strike2 ? "won" : "lost");
      // The trader was paid by the stranger's transaction, in full.
      const reserve2 = BigInt(second.payout) - stake;
      const toTrader2 = second.state === "won" ? stake + reserve2 : second.state === "tie" ? stake : 0n;
      await until(balance, (b) => b.account.tusd === (accountThen + toTrader2).toString());
      // And the vault took in the rest: its books are exact again.
      const settled = await until(
        () => tick.fetchVault(),
        (v) => v.state.reserved === 0n,
        60,
      );
      expect(settled.liquid).toBe(vaultThen.liquid + stake + reserve2 - toTrader2);
      expect(await tick.fetchDecided()).toEqual([]);
      expect(await tick.fetchPositions()).toEqual([]);
      expect((await ok("/v1/vault")).reserved).toBe("0");
      expect((await ok("/v1/health")).settlement).toMatchObject({ due: 0, late: 0 });
      expect(logs.some((line) => line.includes("ALERT"))).toBe(false);
    } finally {
      await running.stop();
      if (logs.some((line) => line.includes("failed"))) console.log(logs.join("\n"));
    }
  }, 420_000);
});
