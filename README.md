# CAOPTION

Short-term **Higher/Lower options on Cardano**. Pick a market, an amount and a round (three minutes by default), then tap **Higher** or **Lower**. A liquidity vault takes the other side and locks your possible winnings on chain the moment the trade opens. When the round ends the position pays you stake plus winnings, or pays the vault.

A trade is **one tap, with no wallet popup**: a key in the browser signs it, and a script on chain makes sure that key can do nothing but place trades that pay back to you.

Built for the [Cardano DevX Hackathon](https://alwaystrue.io/hackathon) (10–13 December 2026).

**Try it:** [caoption.nerfdev.com](https://caoption.nerfdev.com), the app on preprod against the instance deployed below. Choose "Wallet in this browser", take test funds from the faucet in the Deposit sheet, turn on one tap and trade. Nothing to install, no real funds.

<p>
  <img src="docs/screens/trade.png" alt="The CAOPTION trading screen: a BTC/USD candle chart with a moving average, Bollinger Bands and an RSI pane, the Higher and Lower buttons, and the notices of two trades that have just settled, one won and one lost" width="72%">
  <img src="docs/screens/phone.png" alt="The same screen at phone width, with the same indicators and a Higher trade on the chart that is waiting for its block" width="22%">
</p>

*The hosted app on preprod: two BTC/USD trades have just settled, one won and one lost, under a moving average, Bollinger Bands and RSI (left), and the phone layout with a trade waiting for its block (right).*

## Team

| Member | GitHub |
|--------|--------|
| tuantqse90 | [github.com/tuantqse90](https://github.com/tuantqse90) |

## Deployed on preprod

Deployed on 12 December 2026 (UTC). The record is [`off-chain/deployments/preprod.json`](off-chain/deployments/preprod.json).

| Script | Address | Policy ID / script hash |
|--------|---------|-------------------------|
| `market` (vault, positions, withdrawal requests, LP shares) | [`addr_test1wzezjwjws8nrtcj5h67qsq2r8t2rr3cz09q2qv89s5nnvxcrmzc8g`](https://preprod.cardanoscan.io/address/addr_test1wzezjwjws8nrtcj5h67qsq2r8t2rr3cz09q2qv89s5nnvxcrmzc8g) | `b2293a4e81e635e254bebc0801433ad431c7027940a030e58527361b` (tokens `VAULT`, `TICK-LP`, `POS`, `WDR`) |
| `account` (trading accounts) | [`addr_test1wzew2yy9s504asys4923g56prdpunklmecmdlqhcvleajes75wh4h`](https://preprod.cardanoscan.io/address/addr_test1wzew2yy9s504asys4923g56prdpunklmecmdlqhcvleajes75wh4h) | `b2e51085851f5ec090a9551453411b43c9dbfbce36df82f867f3d966` |
| `tusd` (test stablecoin, minting policy) | none: a minting policy | `e3b7948ecdc2dfb7b81c8b6749cc88c79fc786748812d04ed7efb516` (token `tUSD`, 6 decimals) |
| Settings (contracts-library, precompiled) | [`addr_test1wzsw7rv4u8jhh7henfum455wqg2udyz2y09jeq8glucklyc3ldr79`](https://preprod.cardanoscan.io/address/addr_test1wzsw7rv4u8jhh7henfum455wqg2udyz2y09jeq8glucklyc3ldr79) | `a0ef0d95e1e57bfaf99a79bad28e0215c6904a23cb2c80e8ff316f93` (settings NFT) |

| Deployment transaction | Hash |
|------------------------|------|
| Settings launched | [`f7ac3dcc…dda9f0`](https://preprod.cardanoscan.io/transaction/f7ac3dcc9185158354c9c4a50d01d82333e3234a70085e1336c3a0ed43dda9f0) |
| Market created (vault state token minted) | [`8dab4421…3a1a31`](https://preprod.cardanoscan.io/transaction/8dab4421dacf3cee2a6469183dbdb3a0a756df3acd517034efcb421c4b3a1a31) |
| Reference scripts stored | [`8e512c92…c58e87`](https://preprod.cardanoscan.io/transaction/8e512c92cb94fd36ef297fb1e6bb9e92d11bc9d2a2dcbe248c6db92bcfc58e87) |
| Vault seeded with 50,000 tUSD | [`a7f7c917…236da6`](https://preprod.cardanoscan.io/transaction/a7f7c9173a2def3d8445b091cda4ebc65edc00190a57d3284ab0a026cf236da6) |

The oracle's public key in the Settings is `5c90811b4b4d58059cb7d2da836baddaa5192465461268650913fdd4680cc1e9`.

A session on this instance, played through the hosted service's API by a script that only signs (`just -f off-chain/Justfile smoke https://caoption.nerfdev.com 3 wait`), with live prices:

| Step | Transaction |
|------|-------------|
| Faucet: 1,000 tUSD and test ADA to a new wallet | [`498e5453…52a6e6`](https://preprod.cardanoscan.io/transaction/498e5453c697d89226ac09df6c0a2c0c7e1d728ffdc2c059f17f045f5b52a6e6) |
| Trading account opened with 100 tUSD and a trading key | [`bba6a6c1…a428a4`](https://preprod.cardanoscan.io/transaction/bba6a6c165a03d10dd9c4a2654d54e4a493036b8e4f4f18c02e02969b6a428a4) |
| One tap: ADA/USD Higher, 5 tUSD at 0.12505 | [`57fdcd89…7e7ac1`](https://preprod.cardanoscan.io/transaction/57fdcd8967994110232d9d37f116b999066b2594bf8ff79dca3429602d7e7ac1) |
| One tap: BTC/USD Lower, 5 tUSD at 47,644.61 | [`ddfd5bb9…583505`](https://preprod.cardanoscan.io/transaction/ddfd5bb9827e70acde5ebe311c4d2b918af7bcc033ff67ab603589af00583505) |
| One tap: ETH/USD Higher, 5 tUSD at 1,462.24 | [`5948c83f…4684f0`](https://preprod.cardanoscan.io/transaction/5948c83fd2099292d59c6e6ab6b2db6a8c95d95d6d4b5ad30f995974064684f0) |
| Settlement of all three at 10:12:00 UTC: a tie (stake back), a loss (5 tUSD to the vault), a win (9.10 tUSD) | [`b86b1d99…3292ba`](https://preprod.cardanoscan.io/transaction/b86b1d99c7bf565d12d22a3c33e49d46a70f95a535ef0b9172ba7ffa763292ba) |
| Account withdrawn to the wallet: 99.10 tUSD | [`05c98e53…31a0a0`](https://preprod.cardanoscan.io/transaction/05c98e53c592d2ea3327e2add0f1440d17ce641934e940f49649a1c33b31a0a0) |
| Liquidity: 200 tUSD into the vault for shares | [`7765d64d…114a39`](https://preprod.cardanoscan.io/transaction/7765d64da4d409e349865426438ef556c065bd851b6e4037072c438741114a39) |
| Withdrawal requested for half of the shares, payable from 10:47:41 UTC | [`ecf7c76b…02fe58`](https://preprod.cardanoscan.io/transaction/ecf7c76b0b2b5a6bdd2d9abdafd59196e8b7461ab28516193d33a5c74f02fe58) |
| Request cancelled by its owner: the shares are back | [`d3af3ec1…cc2dc2`](https://preprod.cardanoscan.io/transaction/d3af3ec17185edc3deb3535c7ae4a5524032c79c3e3a09647ba8e87761cc2dc2) |
| Withdrawal requested for all of the shares, payable from 10:47:44 UTC | [`6de1a19f…76185d`](https://preprod.cardanoscan.io/transaction/6de1a19f5fe3a459399f2c62da25f63fbdd26da4600d3b2abeaf3a68a276185d) |
| Paid by the keeper at 10:50 UTC: 200.32 tUSD to the wallet, which signed nothing | [`49d1fa3f…2b645b`](https://preprod.cardanoscan.io/transaction/49d1fa3f858ff567023be4fee29659a52f02ce7de43f00698f46d408b92b645b) |

The three trades were sent within six seconds, each built on the unconfirmed outputs of the one before, the first on those of the account funding. Between the two requests the script asked to be paid at once; the service refused (`NOT_DUE`), as the validator would have.

The last request was due at 10:47:44 and paid at 10:50, and that gap is the owner rule at work. Two opposite trades of 500 tUSD, placed through the hosted app, were open from 10:44 to 10:50: 840 tUSD set aside, more than 1% of the vault, and an exit price of 0.9835 against a share price of 1.0000. The keeper is not allowed to pay anyone out at that price, so it waited, and paid in the transaction after their settlement. A request made in the app that came due in the same minutes shows the other half of the rule: its owner could, and did, take it at once.

| In the app, while those trades were open | Transaction |
|------------------------------------------|-------------|
| Higher, 500 tUSD on BTC/USD, signed by the wallet | [`522a0dab…30ceda`](https://preprod.cardanoscan.io/transaction/522a0dab67cc009fe3b3b89240133a0c51e123836ecf3f319995bb622d30ceda) |
| Lower, 500 tUSD on BTC/USD | [`9d031e96…7ba179`](https://preprod.cardanoscan.io/transaction/9d031e96a81b86f92f50205a3e2ef538b3257b46cf9a00d6c63defe1c97ba179) |
| A due request taken by its owner at the exit price: 98.36 tUSD for 100.02 shares | [`c4fd082c…a0e589`](https://preprod.cardanoscan.io/transaction/c4fd082c49ea2074705a2faa7e3caf288a7861177fb182ccd94683cfa6a0e589) |
| Settlement of the two trades at 10:50:00 UTC | [`e644bfae…591c41`](https://preprod.cardanoscan.io/transaction/e644bfaef374f64ffead98c49cf0658b9ecf135349151244b5002ce21b591c41) |

The pause switch, exercised on the same instance through the contracts-library Settings (`just -f off-chain/Justfile pause`, then `unpause`). The instance is unpaused.

| Settings update | Transaction |
|-----------------|-------------|
| Propose `pause_protocol = true` | [`22ee0873…427348`](https://preprod.cardanoscan.io/transaction/22ee0873e1fc9e38d62a3a9900b3d24b69ae65c20e45343eab4e0285d8427348) |
| Apply it: the protocol is paused | [`3800a500…cc7b76`](https://preprod.cardanoscan.io/transaction/3800a5003411546aad8bc9e707f21b9fb605c152bd7b51a56a49f59109cc7b76) |
| Propose `pause_protocol = false` | [`ec4b8dc5…04dc88`](https://preprod.cardanoscan.io/transaction/ec4b8dc552a4be80f39607218227b81656aec8faa17aa82404b1d974d604dc88) |
| Apply it: trading is open again | [`dba0b218…1a8074`](https://preprod.cardanoscan.io/transaction/dba0b2188e18ff6c1603ea5bb81083566b1ba814d53048aed8da2102f71a8074) |

The operator service of this instance is hosted, with the built app next to it, at [caoption.nerfdev.com](https://caoption.nerfdev.com). [`deploy/`](deploy/README.md) has the container, the reverse-proxy block and the steps. A hosted service is what strangers reach, so it rations what the operator pays for: the faucet and one-tap trades.

## Quick start

Requirements: [Aiken](https://aiken-lang.org) v1.1.24, [just](https://just.systems), Node.js 22 or later, and [Yaci DevKit](https://devkit.yaci.xyz) for the local devnet. `npx cardano-init doctor` checks all of them and prints the install command for anything missing.

```bash
just build      # on-chain first (writes blueprint/plutus.json), then off-chain and frontend
just test       # every component's tests, then the end-to-end tests on a throwaway devnet
just frontend   # the web app, on http://localhost:5173
just clean
```

### `just frontend`

One command starts the web app and, when none is running, the operator service behind it. What it connects to depends on what it finds:

| You have | What `just frontend` does |
|----------|---------------------------|
| A local devnet running (`just -f devnet/Justfile dev` in another terminal) | Deploys the protocol to the devnet on first start (about a minute), funds a vault, and serves the app against it. Nothing to configure. The faucet button gives you test ADA and tUSD. |
| A preprod provider key in `off-chain/.env.local` | Serves the app against **preprod**, with live prices. See below. |
| Neither | Serves the app on a built-in **simulation** and says so on screen: prices, balances and trades are made up and nothing touches a chain. |

To point the app at an operator service that is already running somewhere, give its URL: `API_URL=https://… just frontend`.

### Running it on preprod

The browser never talks to the chain. The operator service does, and it is what needs the provider key:

```bash
cp off-chain/.env.example off-chain/.env.local
# put your preprod key in BLOCKFROST_PROJECT_ID (or DEMETER_API_KEY)
just frontend
```

The first run takes a few minutes and asks one thing of you:

1. It makes an operator wallet and an oracle key in `off-chain/.env.local` and prints the wallet's address.
2. It waits until you have sent that address test ADA from the [preprod faucet](https://docs.cardano.org/cardano-testnets/tools/faucet) (it needs 150).
3. It deploys an instance of the validators under your keys and gives its vault 50,000 tUSD (about 5 minutes), then opens the app. The instance is recorded in `off-chain/deployments/preprod.local.json`.

Later runs start in seconds. In the app, "Wallet in this browser" plus the faucet button is the quickest way to trade. A CIP-30 wallet (Lace, Eternl, Vespr) set to preprod can be connected instead.

Why an instance of your own: every trade is co-signed by the oracle key of the instance it opens on, and the instance in the table above answers to our oracle key. A service started with other keys can read it but cannot open trades on it, so it deploys the same validators as a new instance. Started with our `ORACLE_KEY`, the service runs against the deployed instance as it is.

Useful while it runs:

```bash
just -f off-chain/Justfile status     # addresses, parameters, vault
just -f off-chain/Justfile smoke      # plays a whole session against the running service, over its API
```

## How it works

```
 browser                      operator service (off-chain/)             chain
 ───────                      ─────────────────────────────             ─────
 frontend/ (Vite + React)     api     builds every transaction          on-chain/ (Aiken, Plutus V3)
 wallet: CIP-30 or a key      oracle  reads prices, signs them          market   vault + positions + LP shares
   in this browser            chain   chains unconfirmed transactions   account  trading accounts
 trading key: signs           keeper  settles expired positions         tusd     test stablecoin faucet
   transaction hashes                                                   Settings (contracts-library)
        │   HTTP + SSE  (API_URL)        │   blueprint/plutus.json + .env
        └────────────────────────────────┴───────────────────────────────────
```

Components talk only through three seams: `blueprint/plutus.json` (validators), the root `.env` (connections: the devnet writes `INDEXER_URL`, the operator service writes `API_URL`), and the service's HTTP API, whose contract is in [`docs/init-prompt.md`](docs/init-prompt.md) §5.5.

**A trade, step by step**

1. *Once:* the trader moves tUSD into a **trading account**, a UTxO at the `account` script whose datum names them as owner and names a **trading key** generated in the browser, with an expiry.
2. *Tap:* the service quotes the oracle's price, builds the transaction (vault + account in, vault + position + account change out) and returns its hash. The browser signs the hash with the trading key. The service adds the oracle's signature and its own (it pays the fee), and submits.
3. The `market` validator checks that the oracle signed, that the vault moved exactly the reserve into the position, the payout band, the exposure cap and the timing. The `account` validator checks that the trading key only turned the account's funds into a position that pays back into the same account.
4. The next tap does not wait for a block: the service builds it on the outputs of the transaction it has just submitted (**transaction chaining**). If the vault moved in between, it rebuilds and the trading key signs again, silently.
5. *At expiry:* the keeper asks the oracle for the signed price at that instant and settles every expired position in one transaction. Wins go to a new UTxO of the trading account, losses to the vault. Settlement is permissionless: anyone holding the signed price can submit it.
6. If the oracle never prices a round, anyone can **refund** its positions after a delay: stakes back to traders, reserves back to the vault.

**Waiting for a block.** Cardano makes a block about every 20 seconds, but not evenly: measured over 18 hours of preprod, one wait in eight was longer than 45 seconds and one in a hundred longer than 100. A trade is on screen from the tap, at the price it locked, and reads *Confirming* until its block comes. Two settings keep a slow block from costing the trade: its transaction stays valid for as long as the protocol lets a quote live (`max_quote_age_ms`, 150 seconds on this instance), and buying into a round closes 90 seconds before the round ends. A trade that still gets no block in time is reported as *Not placed*, and the stake never left the account.

A trade can also be paid from the wallet directly; then the wallet signs it, with its popup.

**Liquidity.** Anyone can deposit tUSD into the vault for shares. The vault keeps the stakes of losing trades and pays the winnings of winning ones; a win pays 80 to 84% of the stake, so at even odds the vault keeps about $8 to $10 of every $100 staked, and the share price moves with it, up or down. The Vault page shows the record: the share price's change on a yearly scale (APY) once there is a day of it, and what the last 24 hours of trades left behind. A deposit takes its tUSD from the wallet, and what the wallet does not hold from the trading account, in one transaction with one signature.

<p>
  <img src="docs/screens/vault.png" alt="The Vault page of the hosted app: the vault's size, its return since launch, the share price and open trades; where the money is; the last 24 hours of trades; and, on the right, a withdrawal of $100.02 that is paid by itself in 33 minutes, above the wallet's share and the Withdraw form with the exit price" width="80%">
</p>

*The Vault page on preprod: a withdrawal waits out its notice (top right) and is then paid without another signature. The instance is minutes old here, so it shows the return since launch; the APY takes its place after a day of record.*

**Leaving takes notice.** Traders count on the vault being there for the next round, so shares are not redeemed at once. A liquidity provider asks to withdraw (`Request`): the shares are locked in a UTxO of their own, and can be paid 30 minutes after the request could last land (`withdraw_delay_ms` in the Settings). That is longer than the longest trade the instance allows (20 minutes), so every trade that was open when they asked has ended before they are paid. When the time comes the keeper pays the request (`Withdraw`) and the provider signs nothing more; until then they can take the shares back (`Cancel`).

**Two prices** keep entering and leaving fair to those who stay. The share price counts an open trade as if nothing would happen, but seconds before a round ends its result is all but known. So a deposit buys at the *entry price*, which counts every open trade as won by the vault, and a withdrawal is paid the *exit price*, the shares' part of what is free, which counts them as lost. Whatever the trades turn out to be, neither can take part of the result from the remaining shares, and neither needs a price from the oracle. With nothing open both are the share price. Because the exit price falls when trades open, a due request is paid without its owner's signature only while at most 1% of the vault is set aside (`auto_pay_max_bps`); above that only the owner can take it, so nobody can open trades to pay someone else out cheaply. The reasoning, the rules and the limits are in [`docs/vault-prompt.md`](docs/vault-prompt.md) and the [spec](spec/tick.md).

**The chart** is drawn by the app itself on a canvas ([`frontend/src/ui/chart-draw.ts`](frontend/src/ui/chart-draw.ts)), with no charting library. Drag it to look back through the last six hours, scroll or pinch to zoom, drag the price axis to stretch it, double-click to come back to now. Candles come in six sizes from 5 seconds to 5 minutes, or as a line. Indicators: a moving average, an exponential one and Bollinger Bands on the prices; RSI, MACD and the stochastic oscillator in panes below ([`frontend/src/lib/indicators.ts`](frontend/src/lib/indicators.ts)). A trader can also draw trend lines and price levels; these and the settings stay in the browser. The service keeps six hours of prices for it and, when it has just started, reads them from the exchange's one-second candles. That history is for the chart only: a trade is settled on a price the oracle recorded, or looked up for that very moment.

**Protocol rules** are specified in [`spec/tick.md`](spec/tick.md): actors, assets, each validator's parameters, datums, redeemers and rules, the transactions, the invariants, and the known limits.

## contracts-library (beta)

The protocol's parameters live in a **Settings** instance of IOG's [contracts-library](https://github.com/input-output-hk/contracts-library), read by the `market` validator as a reference input: the oracle key, the payout band, stake limits, the vault's exposure cap, timing limits, the notice a withdrawal gives, and `pause_protocol`.

- On-chain: `input-output-hk/contracts-library-aiken` v0.1.0 (`get_settings_datum`) in [`on-chain/lib/protocol_settings.ak`](on-chain/lib/protocol_settings.ak).
- Off-chain: `@contracts-library/meshjs` 0.2.0 launches Settings and builds the propose and apply transactions, in [`off-chain/src/protocol/settings.ts`](off-chain/src/protocol/settings.ts). The Settings validator ships precompiled in that package, so it is not in `blueprint/plutus.json`.

```bash
just -f off-chain/Justfile pause      # propose pause_protocol = true, then apply it
just -f off-chain/Justfile unpause
```

A pause stops new trades only. Open positions still settle, refunds still work, and liquidity providers and traders can still withdraw, so a pause never traps funds. The library is pre-release and not audited: its behavior and script hashes may change between v0.x versions.

## Who is trusted with what

| Key | Held by | It can | It cannot |
|-----|---------|--------|-----------|
| Wallet key | Trader | Everything with their own funds. | |
| Trading key | Trader's browser (localStorage) | Open positions from the trader's account that pay back into it, until it expires. | Withdraw, pay anyone else, or spend the account's ADA. |
| Oracle key | Operator service | Fix a trade's entry price by co-signing it, and decide it by signing the expiry price. | Move funds. A false price costs at most what is open: the exposure cap of the vault (25%) on one side, the open stakes on the other. |
| Operator wallet | Operator service | Pay fees for one-tap trades and settlements. | Touch user or vault funds: it holds none. |
| Settings key | Operator | Change parameters, including the oracle key and the pause. | Take funds directly. |

The price oracle is a single key that signs what it reads from Binance spot's public ticker (or a simulated feed on a devnet). That is the main trust assumption, and the first thing to replace for real value: the price proof is confined to [`on-chain/lib/tick/oracle.ak`](on-chain/lib/tick/oracle.ak). The other known limits (the gap between the entry and exit price while much is at stake, the single vault UTxO, the valueless test stablecoin) are listed in the spec.

The operator wallet pays for the faucet and for the fee of every one-tap trade, so on a public network the service rations both: faucet grants per caller and per hour, one-tap trades per owner, and a reserve of ADA it keeps for settlements and refunds ([`off-chain/src/service/limits.ts`](off-chain/src/service/limits.ts)).

## Tests

| Where | What | Run |
|-------|------|-----|
| `on-chain/` | 151 Aiken tests of our validators: every action's happy path and the attacks on it (forged prices, a payout counted for two positions, stealing through a trading key, minting without the vault, wrong timing, exposure and stake limits, pausing; a deposit below the entry price, a withdrawal paid early, paid too much, paid to someone else or paid out by a stranger while much is at stake, a request cancelled by someone else). | `just test-on-chain` |
| `off-chain/` | 66 unit tests: codecs against the on-chain data shapes, the vault arithmetic and its two prices, the vault's record (APY, the last day), the oracle's signatures against the same vectors the Aiken tests use, price rounding, the price history for the chart, the expiry grid, how long a trade may take to reach a block, the rationing of the faucet and of one-tap trades, the API's compression of long answers. | `just test-off-chain` |
| `frontend/` | 100 unit tests: money and expiry maths, keys and addresses, candles and the chart's indicators, the built-in simulation, the store's trade and vault flows, the HTTP client. | `just test-frontend` |
| devnet | Two end-to-end runs on a throwaway Yaci DevKit chain. The **protocol**: deploy, liquidity, three chained one-tap trades, batch settlement (win, loss, tie), pause and unpause, refund, and leaving the vault: a request, a payment the validator refuses as too early, a cancellation, a request that nobody but its owner can have paid while a large trade is open, and a last request paid after the notice. The **service**, driven over HTTP as the app drives it: faucet, account, six one-tap trades, a rebuild after the vault moved, a forged signature, settlement by the keeper, a wallet-signed trade, liquidity in from the wallet and from the trading account, a withdrawal request, its cancellation, and a second one the keeper pays by itself. | `just test-integration` |

`just test` runs all of them; the devnet part takes a few minutes.

## Repository

```
caoption/
├── Justfile        build, test, clean, frontend
├── on-chain/       Aiken: validators/ (thin wrappers), lib/tick/ (rules and tests)
├── off-chain/      MeshJS: src/protocol/ (library), src/service/ + src/oracle/ (operator service)
├── frontend/       Vite + React: the CAOPTION web app
├── devnet/         Yaci DevKit: local chain and the end-to-end test runner
├── blueprint/      plutus.json, written by the on-chain build
├── spec/           tick.md: the protocol specification
├── docs/           init-prompt.md: the build brief (architecture, HTTP API contract); vault-prompt.md: the vault as a business
├── deploy/         how the hosted instance runs: container, reverse-proxy block
└── AGENTS.md       guidance for AI coding agents (CLAUDE.md imports it)
```

`tick` in the code (`lib/tick/`, the `Tick` class) and in on-chain names (the `TICK-LP` token, the `TICK` prefix of an oracle message) is the project's working name. The deployed validators carry it, so it stays there.

The active network is `CARDANO_NETWORK` in [`.env`](.env) (preprod). Connection details in that file are written by the component that provides them and are blank otherwise.

## Credits and pre-existing code

- The first commit is the project generated by [cardano-init](https://github.com/input-output-hk/cardano-init) v0.6.1 with `cardano-init -n caoption --contracts-library -d yaci`: the component layout, the Justfiles, the devnet runner (`devnet/`), `AGENTS.md`, and a worked example (a gift-card validator with its off-chain code, tests and spec). The example has been replaced by this protocol. What remains of the scaffold: the layout and Justfile structure, `devnet/` (two comments aside), `off-chain/scripts/bundle-blueprint.mjs`, and the parts of `off-chain/src/node.ts` and `off-chain/src/protocol/settings.ts` that load the environment and wrap the Settings package.
- [contracts-library](https://github.com/input-output-hk/contracts-library) by IOG provides the Settings protocol, on-chain and off-chain.
- Libraries: [Aiken stdlib](https://github.com/aiken-lang/stdlib), [MeshJS](https://meshjs.dev), [Yaci DevKit](https://devkit.yaci.xyz), [noble-curves and noble-hashes](https://paulmillr.com/noble/) (Ed25519, BLAKE2b), React, Vite, Vitest, and the Roboto typeface.
- Prices on public networks are read from Binance's public market-data API.

Everything else (the validators and their tests, the off-chain library and operator service, the web app, the spec) is new work for this hackathon, written with the help of an AI coding assistant.

## Status

Working end to end on a local devnet and on preprod. On the instance above it was run through the service's API (the session above) and through the hosted app: the faucet, one tap, trades and their settlement, the withdrawal of the trading account, and the vault as it is now: a deposit at the entry price, a withdrawal request, a cancellation, a request the keeper paid by itself after the notice, and one its owner took while large trades were open.

The first-run path (a fresh copy of this repository holding nothing but a provider key, which deploys an instance of its own) was run end to end on preprod before the vault's withdrawal rules changed. Since then the same deployment code has launched the instance above; the fresh-copy run itself was not repeated.

Not done or not verified:

- The **CIP-30** path (connect, `getUtxos`, `signTx`) was run in the app on preprod with a headless wallet standing in for the extension. It has not been tried with a real Lace, Eternl or Vespr extension.
- Not audited, and not meant for real value: the stablecoin is a faucet token, the oracle is one key, and the operator service is a single process that keeps only its trade history and the vault's share price record between runs.
