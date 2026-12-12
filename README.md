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

Deployed on 11 December 2026 (UTC). The record is [`off-chain/deployments/preprod.json`](off-chain/deployments/preprod.json).

| Script | Address | Policy ID / script hash |
|--------|---------|-------------------------|
| `market` (vault, positions, LP shares) | [`addr_test1wrazv42x5lrztv8x6zcgj8wapfhtwy7tynuwpsuq0kv7jugl8ds59`](https://preprod.cardanoscan.io/address/addr_test1wrazv42x5lrztv8x6zcgj8wapfhtwy7tynuwpsuq0kv7jugl8ds59) | `fa265546a7c625b0e6d0b0891ddd0a6eb713cb24f8e0c3807d99e971` (tokens `VAULT`, `TICK-LP`, `POS`) |
| `account` (trading accounts) | [`addr_test1wzmjptatuypng3wy9g2ss8dfpkn7ckllzk73mapdl53dngg6w4fel`](https://preprod.cardanoscan.io/address/addr_test1wzmjptatuypng3wy9g2ss8dfpkn7ckllzk73mapdl53dngg6w4fel) | `b720afabe1033445c42a15081da90da7ec5bff15bd1df42dfd22d9a1` |
| `tusd` (test stablecoin, minting policy) | none: a minting policy | `e3b7948ecdc2dfb7b81c8b6749cc88c79fc786748812d04ed7efb516` (token `tUSD`, 6 decimals) |
| Settings (contracts-library, precompiled) | [`addr_test1wqmzfjzfdmpgq2gzs3zj4dg448urz2hqalk65n8gty6e00cacjprm`](https://preprod.cardanoscan.io/address/addr_test1wqmzfjzfdmpgq2gzs3zj4dg448urz2hqalk65n8gty6e00cacjprm) | `3624c8496ec280290284452ab515a9f8312ae0efedaa4ce8593597bf` (settings NFT) |

| Deployment transaction | Hash |
|------------------------|------|
| Settings launched | [`cbd01bc3…9842e4`](https://preprod.cardanoscan.io/transaction/cbd01bc3eafef89fd288370ce6d5ace7b196fbbba80fc1372d8fc206839842e4) |
| Market created (vault state token minted) | [`cc3e7a5c…260e62`](https://preprod.cardanoscan.io/transaction/cc3e7a5cb938e0af08ff6217470e58d1e2f660fa051ae7fb9cb45111ea260e62) |
| Reference scripts stored | [`facb1705…0fc7ab`](https://preprod.cardanoscan.io/transaction/facb1705c582d44a613611265840a23b9dd996bb814ee2263e5a73823f0fc7ab) |
| Vault seeded with 50,000 tUSD | [`0ef30b66…06f1d4`](https://preprod.cardanoscan.io/transaction/0ef30b660fc07f76477b10d51313c5a1277d44d544f9bd80a1a0e2108606f1d4) |

The oracle's public key in the Settings is `5c90811b4b4d58059cb7d2da836baddaa5192465461268650913fdd4680cc1e9`.

A session on this instance, played through the operator service's API (`just -f off-chain/Justfile smoke`), with live prices:

| Step | Transaction |
|------|-------------|
| Faucet: 1,000 tUSD and test ADA to a new wallet | [`60e713cf…436480`](https://preprod.cardanoscan.io/transaction/60e713cfa4ef8f221a77de37c7de4729ae659620fc43b129a8ce18cc4f436480) |
| Trading account opened with 100 tUSD and a trading key | [`0b9b003f…9ac72c`](https://preprod.cardanoscan.io/transaction/0b9b003f497acdc185cd2bfa3218fa3640bcf690f5eddccfe6dc7de38b9ac72c) |
| One tap: ADA/USD Higher, 5 tUSD at 0.12515 | [`2cd23012…67b9c3`](https://preprod.cardanoscan.io/transaction/2cd230129d4986bd08607faa68903f2777e3f78e1ab2cbecc00ec044b067b9c3) |
| One tap: BTC/USD Lower, 5 tUSD at 46,695.085 | [`55b5a3fa…8be0ed`](https://preprod.cardanoscan.io/transaction/55b5a3faf1e23a3f004d872fe8f11a86e18e4f5478bfbede0ea002ddf58be0ed) |
| One tap: ETH/USD Higher, 5 tUSD at 1,443.235 | [`88db685e…df4c7f`](https://preprod.cardanoscan.io/transaction/88db685edd0f368b7e836cd9e4db3a42a63d36b28826a56f023c4bbcf9df4c7f) |
| Settlement of all three at 22:03:00 UTC: a tie (stake back), two wins (9.20 and 9.10 tUSD) | [`468ceb9b…f9164f`](https://preprod.cardanoscan.io/transaction/468ceb9be45916d8e4e0ba11b35458d6a7e3964eba6cf105d3e25de6d3f9164f) |
| Account withdrawn to the wallet: 108.30 tUSD | [`06a3791a…9d0081`](https://preprod.cardanoscan.io/transaction/06a3791ababfefc9c07ca2c0fa8cdc65f536845f77edc04592121ae4589d0081) |

The account funding and the three trades were sent within eight seconds, each built on the unconfirmed outputs of the one before.

The pause switch, exercised on the same instance through the contracts-library Settings (`just -f off-chain/Justfile pause`, then `unpause`). The instance is unpaused.

| Settings update | Transaction |
|-----------------|-------------|
| Propose `pause_protocol = true` | [`18c87ec1…1a5170`](https://preprod.cardanoscan.io/transaction/18c87ec156bc2e0f7f0bc768a198cbff8084dd37982389120d5aca6e811a5170) |
| Apply it: the protocol is paused | [`6bf30218…e2fba5`](https://preprod.cardanoscan.io/transaction/6bf30218c76a07a401ef3925f97562ae965dda09c1a243a403ec0034b3e2fba5) |
| Propose `pause_protocol = false` | [`d0390ce4…b7d38b`](https://preprod.cardanoscan.io/transaction/d0390ce4beae40470bed7548e14bd0ba325dcef0aa669173c1de26b81fb7d38b) |
| Apply it: trading is open again | [`8eed8370…b54de4`](https://preprod.cardanoscan.io/transaction/8eed83704f0440bfbbeb8736cc3d45812933b34383f27ae3d2adc90a60b54de4) |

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

**Liquidity.** Anyone can deposit tUSD into the vault for shares and take them out again at the share price. A deposit takes its tUSD from the wallet, and what the wallet does not hold from the trading account, in one transaction with one signature: the owner's key may move the account's funds anywhere (`Manage`), and the vault only checks its own arithmetic (`Deposit`).

**The chart** is drawn by the app itself on a canvas ([`frontend/src/ui/chart-draw.ts`](frontend/src/ui/chart-draw.ts)), with no charting library. Drag it to look back through the last six hours, scroll or pinch to zoom, drag the price axis to stretch it, double-click to come back to now. Candles come in six sizes from 5 seconds to 5 minutes, or as a line. Indicators: a moving average, an exponential one and Bollinger Bands on the prices; RSI, MACD and the stochastic oscillator in panes below ([`frontend/src/lib/indicators.ts`](frontend/src/lib/indicators.ts)). A trader can also draw trend lines and price levels; these and the settings stay in the browser. The service keeps six hours of prices for it and, when it has just started, reads them from the exchange's one-second candles. That history is for the chart only: a trade is settled on a price the oracle recorded, or looked up for that very moment.

**Protocol rules** are specified in [`spec/tick.md`](spec/tick.md): actors, assets, each validator's parameters, datums, redeemers and rules, the transactions, the invariants, and the known limits.

## contracts-library (beta)

The protocol's parameters live in a **Settings** instance of IOG's [contracts-library](https://github.com/input-output-hk/contracts-library), read by the `market` validator as a reference input: the oracle key, the payout band, stake limits, the vault's exposure cap, timing limits, and `pause_protocol`.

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

The price oracle is a single key that signs what it reads from Binance spot's public ticker (or a simulated feed on a devnet). That is the main trust assumption, and the first thing to replace for real value: the price proof is confined to [`on-chain/lib/tick/oracle.ak`](on-chain/lib/tick/oracle.ak). The other known limits (liquidity timing around a settlement, the single vault UTxO, the valueless test stablecoin) are listed in the spec.

The operator wallet pays for the faucet and for the fee of every one-tap trade, so on a public network the service rations both: faucet grants per caller and per hour, one-tap trades per owner, and a reserve of ADA it keeps for settlements and refunds ([`off-chain/src/service/limits.ts`](off-chain/src/service/limits.ts)).

## Tests

| Where | What | Run |
|-------|------|-----|
| `on-chain/` | 110 Aiken tests of our validators: every action's happy path and the attacks on it (forged prices, a payout counted for two positions, stealing through a trading key, minting without the vault, wrong timing, exposure and stake limits, pausing). | `just test-on-chain` |
| `off-chain/` | 52 unit tests: codecs against the on-chain data shapes, the vault arithmetic, the oracle's signatures against the same vectors the Aiken tests use, price rounding, the price history for the chart, the expiry grid, how long a trade may take to reach a block, the rationing of the faucet and of one-tap trades, the API's compression of long answers. | `just test-off-chain` |
| `frontend/` | 90 unit tests: money and expiry maths, keys and addresses, candles and the chart's indicators, the built-in simulation, the store's trade flow, the HTTP client. | `just test-frontend` |
| devnet | Two end-to-end runs on a throwaway Yaci DevKit chain. The **protocol**: deploy, liquidity, three chained one-tap trades, batch settlement (win, loss, tie), pause and unpause, refund, withdrawals. The **service**, driven over HTTP as the app drives it: faucet, account, six one-tap trades, a rebuild after the vault moved, a forged signature, settlement by the keeper, a wallet-signed trade, liquidity in from the wallet and from the trading account, and out. | `just test-integration` |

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
├── docs/           init-prompt.md: the build brief (architecture, HTTP API contract)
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

Working end to end on a local devnet and on preprod. On preprod it was run through the service's API (the session above) and through the web app, from a fresh copy of this repository holding nothing but a provider key: the first-run deployment, the faucet, one tap, trades and their settlement, a vault deposit and withdrawal, and the withdrawal of the trading account.

Not done or not verified:

- The **CIP-30** path (connect, `getUtxos`, `signTx`) was run in the app on preprod with a headless wallet standing in for the extension. It has not been tried with a real Lace, Eternl or Vespr extension.
- Not audited, and not meant for real value: the stablecoin is a faucet token, the oracle is one key, and the operator service is a single process that keeps only its trade history between runs.
