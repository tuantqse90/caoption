# CAOPTION

**Short-term Higher/Lower options on Cardano, against a liquidity vault on chain. A trade is one tap with no wallet popup, and every tap is a real transaction.**

Pick a market, an amount and a round (three minutes by default), then tap **Higher** or **Lower**. A liquidity vault takes the other side and locks your possible winnings on chain the moment the trade opens. When the round ends the position pays you stake plus winnings, or pays the vault.

The tap is signed by a key in the browser, and a script on chain makes sure that key can do nothing but place trades that pay back to you.

Built for the [Cardano DevX Hackathon](https://alwaystrue.io/hackathon) (10–13 December 2026).

**Try it:** [caoption.nerfdev.com](https://caoption.nerfdev.com), the app on preprod against the instance deployed below. Choose "Wallet in this browser", take test funds from the faucet in the Deposit sheet, turn on one tap and trade. Nothing to install, no real funds.

**Pitch:** [`pitch.pdf`](pitch.pdf), eight pages: the product on screen, the architecture, the protocol, the vault, security, profitability, and how the hackathon's tools are used. Its source is [`docs/pitch/pitch.html`](docs/pitch/pitch.html).

<p>
  <img src="docs/screens/trade.png" alt="The CAOPTION trading screen: a BTC/USD candle chart with a moving average, Bollinger Bands and an RSI pane, two trades of 25 dollars open on it, one Higher and one Lower; the ticket, where a win pays 92% because 103 dollars were traded on this market in the last hour; the Higher and Lower buttons; the open trades in the table below, and next to it a live column with what everybody has just done, three of its four lines by bots marked BOT" width="72%">
  <img src="docs/screens/phone.png" alt="The same screen at phone width a minute later, with the same indicators, a third trade on the chart that is still confirming, one line of the live feed above the ticket, and the rate a win pays, 92%" width="22%">
</p>

*The hosted app on preprod: two BTC/USD trades are open under a moving average, Bollinger Bands and RSI, a win pays 92% because $103 was traded on that market in the last hour, and the live column on the right shows what everybody else has just done (left); the phone layout a minute later, a third trade still confirming, with the same feed in one line (right).*

## At a glance

| | |
|---|---|
| **Live** | [caoption.nerfdev.com](https://caoption.nerfdev.com) on preprod. 36 transactions are linked on this page, 30 of them of the deployed instance: its deployment, a whole session, the security review's attack replayed, the protocol's fee collected, the pause switch. |
| **On chain** | 3 Aiken validators (Plutus V3) and a contracts-library Settings instance. One `market` script is the vault, the open positions, the withdrawal requests and the policy of 4 tokens. 8 vault actions, one more that closes a position without the vault, 15 parameters. |
| **Off chain** | A protocol library with one method per transaction, and an operator service: price oracle, an HTTP API (13 JSON endpoints and an event stream), transaction chaining, a settlement keeper, and house bots that keep the demo trading. |
| **Web app** | Vite + React, a thin client: it never builds a transaction and never reads the chain. Its own canvas chart with six indicators, a live feed of everybody's trades, a leaderboard, desktop and phone layouts. |
| **Tests** | 266 validator tests, 162 off-chain, 158 frontend, and 3 end-to-end runs on a throwaway devnet. One command: `just test`. |
| **Specified** | [`spec/tick.md`](spec/tick.md): 17 transactions, 13 invariants, and the known limits. |
| **Run it** | `just frontend`. On preprod with nothing to set up: `API_URL=https://caoption.nerfdev.com just frontend` |

**On this page:** [Requirements](#hackathon-requirements) · [Deployed on preprod](#deployed-on-preprod) · [Quick start](#quick-start) · [What is new](#what-is-new-here) · [Architecture](#architecture) · [Security](#security) · [contracts-library](#contracts-library-beta) · [Proof on preprod](#proof-on-preprod) · [Tests](#tests) · [Credits](#credits-and-pre-existing-code) · [Status](#status)

## Hackathon requirements

| Requirement | Where it is met |
|-------------|-----------------|
| The first commit is the cardano-init scaffold | [`1840eb0`](https://github.com/tuantqse90/caoption/commit/1840eb0a596cb6ff22df99da0dd899a70d6c2222), 11 December 2026, 19:15 UTC. What remains of it is listed under [Credits](#credits-and-pre-existing-code). |
| contracts-library is used | The protocol's 15 parameters, the pause switch among them, are a Settings instance: read on chain as a reference input, changed off chain through `@contracts-library/meshjs`. See [contracts-library](#contracts-library-beta). |
| Validators deployed on preprod, with addresses and policy IDs | [Deployed on preprod](#deployed-on-preprod) |
| A frontend started by one documented command | [`just frontend`](#just-frontend), with [`.env.example`](.env.example) for your own preprod provider key (Blockfrost or Demeter) |
| `just build` and `just test` pass, devnet end-to-end included | [Tests](#tests) |
| Tests of our own validators | 266 Aiken tests in [`on-chain/lib/tick/`](on-chain/lib/tick/) and [`on-chain/validators/tusd.ak`](on-chain/validators/tusd.ak), listed by the [attack each refuses](#attacks-and-the-tests-that-refuse-them) |
| Pre-existing and open-source code identified | [Credits and pre-existing code](#credits-and-pre-existing-code) |
| A pitch that shows the possible profitability | [`pitch.pdf`](pitch.pdf): what a win pays, what the protocol takes and the risk are on page 9. The same figures are on this page: [What a win pays](#what-a-win-pays), [What the protocol takes](#what-the-protocol-takes) |
| Team and overview | This page |

### Team

| Member | GitHub |
|--------|--------|
| tuantqse90 | [github.com/tuantqse90](https://github.com/tuantqse90) |

## Deployed on preprod

Deployed on 12 December 2026 at 15:28 UTC from the validators as they are in this repository, the fix of the [security review](#security-review) and the protocol's fee included. The record is [`off-chain/deployments/preprod.json`](off-chain/deployments/preprod.json). It replaces the instance of that morning, the one the review read (market `addr_test1wzezjwjws8nrtcj5h67qsq2r8t2rr3cz09q2qv89s5nnvxcrmzc8g`), which stays on chain and is no longer served.

| Script | Address | Policy ID / script hash |
|--------|---------|-------------------------|
| `market` (vault, positions, what a decided position leaves, withdrawal requests, LP shares) | [`addr_test1wpxgl7hvt5qh6gvsladdszs77cgu7shqv9seyvxs7v3ylycer3580`](https://preprod.cardanoscan.io/address/addr_test1wpxgl7hvt5qh6gvsladdszs77cgu7shqv9seyvxs7v3ylycer3580) | `4c8ffaec5d017d2190ff5ad80a1ef611cf42e061619230d0f3224f93` (tokens `VAULT`, `TICK-LP`, `POS`, `WDR`) |
| `account` (trading accounts) | [`addr_test1wzurpatznfdlr7wg9zclahs22en424s7au4f347fcs2ysxgzz6aex`](https://preprod.cardanoscan.io/address/addr_test1wzurpatznfdlr7wg9zclahs22en424s7au4f347fcs2ysxgzz6aex) | `b830f5629a5bf1f9c828b1fede0a566755561eef2a98d7c9c4144819` |
| `tusd` (test stablecoin, minting policy) | none: a minting policy | `e3b7948ecdc2dfb7b81c8b6749cc88c79fc786748812d04ed7efb516` (token `tUSD`, 6 decimals) |
| Settings (contracts-library, precompiled) | [`addr_test1wpglnx9uqvm64ktmktsdaa7wfceq8tu3w7894f4lswraqhgwv948r`](https://preprod.cardanoscan.io/address/addr_test1wpglnx9uqvm64ktmktsdaa7wfceq8tu3w7894f4lswraqhgwv948r) | `51f998bc0337aad97bb2e0def7ce4e3203af91778e5aa6bf8387d05d` (settings NFT) |

| Deployment transaction | Hash |
|------------------------|------|
| Settings launched | [`68d3cab4…4d1895`](https://preprod.cardanoscan.io/transaction/68d3cab422900123115e0f0dbff7b3c7bfdc4c87634ea49a419fee82c44d1895) |
| Market created (vault state token minted) | [`8699b238…9254e3`](https://preprod.cardanoscan.io/transaction/8699b2389d8e8e1705d95ce20ac6b721c1879e3bbf184eff0730de03409254e3) |
| Reference scripts stored | [`c98cc7c3…7a4225`](https://preprod.cardanoscan.io/transaction/c98cc7c3009dc4a5c387d6c02e66328d5dbf8e555885b3bad70afe64c37a4225) |
| Vault seeded with 50,000 tUSD | [`dfc49717…0fed57`](https://preprod.cardanoscan.io/transaction/dfc4971728341620be0003eb37cbeb26b9a58fc09f2dafa6d96eb5b6fe0fed57) |

The oracle's public key in the Settings is `5c90811b4b4d58059cb7d2da836baddaa5192465461268650913fdd4680cc1e9`.

The hashes above are those of the scripts with their parameters applied (the seed, the stablecoin, the Settings instance, all in the deployment record). [`blueprint/plutus.json`](blueprint/plutus.json) holds the scripts before that, so its hashes differ. Applying the recorded parameters to the blueprint this repository builds gives exactly the hashes above ([`scripts.ts`](off-chain/src/protocol/scripts.ts)): what is deployed is the code on this page.

The parameters this instance runs with, as its Settings hold them:

| Parameter | Value | Meaning |
|-----------|-------|---------|
| `payout_min_bps` to `payout_max_bps` | 70% to 95% | The band a win may pay, relative to the stake. The service quotes 90% on a quiet market and up to 95% on a busy one: see [What a win pays](#what-a-win-pays). |
| `min_stake` to `max_stake` | 1 to 1,000 tUSD | The size of one trade. |
| `max_exposure_bps` | 25% | The most of the vault that may be locked in open trades. |
| `min_lead_ms` to `max_duration_ms` | 20 s to 20 min | From the quote to the expiry. Rounds of 3, 5 and 15 minutes are sold. |
| `max_quote_age_ms` | 150 s | How old the quote may be when the transaction can last land. |
| `refund_delay_ms` | 6 h | After this long without a price, anyone may refund a position. It is what the oracle and a keeper are given to close a priced one: see [Known limits](#known-limits). |
| `withdraw_delay_ms` | 30 min | The notice a liquidity provider gives. Longer than the longest trade. |
| `auto_pay_max_bps` | 1% | A due withdrawal is paid without its owner's signature only while at most this much of the vault is locked. |
| `protocol_fee_bps` | 0.5% | The protocol's part of every stake, set aside in the vault when a position opens. The validator refuses more than 2%. See [What the protocol takes](#what-the-protocol-takes). |
| `treasury` | the operator's key | The key that signs `Collect`, which takes those fees out. |
| `pause_protocol` | `false` | Stops new trades and nothing else. Exercised [below](#proof-on-preprod). |

The operator service of this instance is hosted, with the built app next to it, at [caoption.nerfdev.com](https://caoption.nerfdev.com). [`deploy/`](deploy/README.md) has the container, the reverse-proxy block and the steps.

## Quick start

Requirements: [Aiken](https://aiken-lang.org) v1.1.24, [just](https://just.systems), Node.js 22 or later, and [Yaci DevKit](https://devkit.yaci.xyz) for the local devnet. `npx cardano-init doctor` checks all of them and prints the install command for anything missing.

```bash
just build      # on-chain first (writes blueprint/plutus.json), then off-chain and frontend
just test       # every component's tests, then the end-to-end tests on a throwaway devnet
just frontend   # the web app, on http://localhost:5173
just clean
```

**Preprod in one line, with nothing to set up:**

```bash
API_URL=https://caoption.nerfdev.com just frontend
```

That runs this frontend against the hosted operator service: the instance deployed above, live prices, no key, no faucet and no wait. With a provider key of your own, `just frontend` runs the service too: see [below](#running-it-on-preprod).

### `just frontend`

One command starts the web app and, when none is running, the operator service behind it. What it connects to depends on what it finds:

| You have | What `just frontend` does |
|----------|---------------------------|
| A local devnet running (`just -f devnet/Justfile dev` in another terminal) | Deploys the protocol to the devnet on first start (about a minute), funds a vault, and serves the app against it. Nothing to configure. The faucet button gives you test ADA and tUSD. |
| A preprod provider key in `.env.local` | Serves the app against **preprod**, with live prices. See below. |
| Neither | Serves the app on a built-in **simulation** and says so on screen: prices, balances and trades are made up and nothing touches a chain. |

To point the app at an operator service that is already running somewhere, give its URL: `API_URL=https://… just frontend`. The hosted one is `https://caoption.nerfdev.com`.

### Running it on preprod

The browser never talks to the chain. The operator service does, and it is what needs the provider key:

```bash
cp .env.example .env.local
# put your preprod key in BLOCKFROST_PROJECT_ID (or DEMETER_API_KEY)
just frontend
```

The key can also be given in the environment (`BLOCKFROST_PROJECT_ID=preprod… just frontend`), or kept in `off-chain/.env.local` with the service's other settings, all optional ([`off-chain/.env.example`](off-chain/.env.example)).

The app opens at once. The first run asks one thing of you, and the app shows it:

1. The service makes an operator wallet and an oracle key in `off-chain/.env.local`.
2. The app shows that wallet's address, and how much has arrived, until you have sent it 150 test ADA from the [preprod faucet](https://docs.cardano.org/cardano-testnets/tools/faucet). The terminal prints the same.
3. The service deploys an instance of the validators under your keys and gives its vault 50,000 tUSD (about 5 minutes; the page follows the steps), and the app carries on by itself. The instance is recorded in `off-chain/deployments/preprod.local.json`.

Later runs start in seconds. In the app, "Wallet in this browser" plus the faucet button is the quickest way to trade. A CIP-30 wallet (Lace, Eternl, Vespr) set to preprod can be connected instead.

Why an instance of your own: every trade is co-signed by the oracle key of the instance it opens on, and the instance in the table above answers to our oracle key. A service started with other keys can read it but cannot open trades on it, so it deploys the same validators as a new instance. Started with our `ORACLE_KEY`, the service runs against the deployed instance as it is.

Useful while it runs:

```bash
just -f off-chain/Justfile status     # addresses, parameters, vault
just -f off-chain/Justfile smoke      # plays a whole session against the running service, over its API
```

## What is new here

Five things a fast options market needs and a UTxO chain does not give for free. Where one of them is a rule, a validator enforces it, not the service.

**1. One tap, held to its purpose on chain.** A wallet popup per trade does not fit a three-minute round. The trader signs once: funds move into a trading account, and its datum names a trading key that lives in the browser. The [`account`](on-chain/lib/tick/account.ak) validator lets that key do one thing: turn the account's tUSD into positions that the market accepted in the same transaction and that pay back into the same account. It cannot withdraw, cannot pay anyone else, cannot take the account's ADA, and it expires. Nobody holds the trader's funds at any point.

**2. The price is locked at the tap, not at the block.** A block is about 20 seconds away, at times a minute or two. A price read when the block lands would let either side wait and see. Here the oracle key co-signs the opening transaction itself: the [`market`](on-chain/lib/tick/market.ak) validator requires that signature and bounds how old the quote may be when the transaction can last land.

**3. Tap again without waiting for a block.** Every trade spends the one vault UTxO, which would mean one trade per block. The service builds each transaction on the unconfirmed outputs of the one before ([transaction chaining](#tap-again-transaction-chaining)). On preprod, three trades were sent within six seconds.

**4. A vault that needs no price to let liquidity in or out.** Seconds before a round ends its result is all but known, so a liquidity provider could enter just before a gain or leave just before a loss. Deposits therefore buy at an *entry price* that counts every open trade as won by the vault, and withdrawals are paid an *exit price* that counts them as lost, after a notice longer than the longest trade. Neither can take part of a result from those who stay, and neither asks the oracle for anything. See [the vault](#the-vault-two-prices-and-notice).

**5. Nobody is needed to get funds out.** A position holds the stake and the winnings from its first block, so a win can always be paid. Settlement is open to anyone holding the signed price, and a position can be closed with it in a transaction of its own that does not spend the vault, so nobody can hold a result up by keeping the vault busy ([`Decide`](#decide-a-result-nobody-can-hold-up)). If the oracle goes silent, anyone can refund. The pause stops new trades and nothing else.

## Architecture

Fifteen diagrams, from the whole system down to a single transaction:

| View | Where |
|------|-------|
| The whole system | [System map](#system-map), and [how it is built, tested and started](#build-test-and-run) |
| What is on chain | [Tokens and the vault's actions](#on-chain-one-script-one-place-where-rules-run), [the data model](#the-data-model), [the oracle's two signatures](#the-oracle-twice) |
| Single transactions | [Open](#open-a-one-tap-trade-as-the-ledger-sees-it), [Settle](#settle-a-batch-in-one-transaction) and [Decide](#decide-a-result-nobody-can-hold-up) as the ledger sees them, and [every transaction of the protocol](#every-transaction) |
| Flows | [One tap](#one-tap-step-by-step), [transaction chaining](#tap-again-transaction-chaining), [the keeper](#the-keeper) |
| Lifecycles | [A trade](#a-trades-life-on-chain-and-on-screen), [a withdrawal](#the-vault-two-prices-and-notice), [a change of Settings](#contracts-library-beta) |
| At run time | [The operator service and how it is hosted](#the-operator-service), [the web app's layers](#the-web-app) |

### System map

```mermaid
flowchart TB
  subgraph BROWSER["Browser: frontend/ (Vite + React)"]
    direction LR
    UI["Trade, Vault and Wallet screens<br/>canvas chart, optimistic trade states"]
    WAL["Wallet<br/>a CIP-30 extension,<br/>or a key in this browser"]
    TKEY["Trading key<br/>Ed25519 in localStorage<br/>signs transaction hashes"]
    UI ~~~ WAL ~~~ TKEY
  end

  subgraph SERVICE["Operator service: off-chain/ (Node + MeshJS)"]
    direction LR
    API["api<br/>HTTP JSON + event stream"]
    SVC["service<br/>quotes, drafts,<br/>signatures, faucet"]
    ORA["oracle<br/>price source,<br/>Ed25519 signer"]
    OVL["chain<br/>overlay of unconfirmed<br/>transactions"]
    KEEP["keeper<br/>settle, decide, refund,<br/>pay withdrawals,<br/>collect fees"]
    LIB["protocol library<br/>one method<br/>per transaction"]
    API --> SVC
    ORA --> SVC
    SVC --> OVL
    SVC --> LIB
    KEEP --> LIB
  end

  subgraph CHAIN["Cardano: on-chain/ (Aiken, Plutus V3)"]
    direction LR
    ACC["account<br/>trading accounts"]
    MKT["market<br/>vault, positions, requests<br/>VAULT, TICK-LP, POS, WDR"]
    SET["Settings<br/>contracts-library"]
    TUSD["tusd<br/>test stablecoin"]
    TUSD ~~~ ACC
    ACC -. "counts the positions<br/>the market accepted" .-> MKT
    MKT -. "reads as a<br/>reference input" .-> SET
  end

  FEED["Binance spot ticker<br/>or a simulated feed on a devnet"]

  BROWSER == "HTTP + SSE at API_URL" ==> SERVICE
  SERVICE == "transactions, through a provider or the devnet's indexer" ==> CHAIN
  FEED -- "prices" --> SERVICE
  CHAIN -. "blueprint/plutus.json" .-> SERVICE
```

The browser is a thin client. It asks the operator service for a transaction, signs its hash, and sends the signature back. What a compromised service could do with a signature is bounded by the validators, not by the browser.

Components meet at three seams and nowhere else:

| Seam | Written by | Read by |
|------|-----------|---------|
| [`blueprint/plutus.json`](blueprint/plutus.json) (CIP-57) | the on-chain `build` | the off-chain library, which inlines it at build time |
| the root [`.env`](.env) | the devnet's `dev` (`INDEXER_URL`), the operator service's `dev` (`API_URL`) | the operator service, the frontend |
| the HTTP API ([`docs/init-prompt.md`](docs/init-prompt.md) §5.5) | the operator service | the frontend, and the smoke script |

### The cardano-init contract, kept

The project keeps the layout and the rules cardano-init generated it with ([`AGENTS.md`](AGENTS.md)):

| Rule | How it holds here |
|------|-------------------|
| The blueprint is the on-chain to off-chain contract | `on-chain` writes `blueprint/plutus.json`. `off-chain` bundles that file ([`scripts/bundle-blueprint.mjs`](off-chain/scripts/bundle-blueprint.mjs)) and applies parameters to it; it never reads Aiken sources. |
| The blueprint may be absent | Without it the off-chain build still type-checks on a null placeholder, its commands say what to build, and the frontend needs no blueprint at all. |
| `.env` is the connection seam | Connection keys are written by whichever component provides them and cleared by its `clean`. Blank `INDEXER_URL`: a public provider. Blank `API_URL` and no service: the simulation. |
| Every component stands alone | Each `Justfile` has `build`, `test`, `clean`. Long-running modes are per component; `just frontend` is the frontend's own `dev` under a top-level name. |
| Components talk to the contract, not to each other | The frontend imports nothing from `off-chain/`. Its two clients, HTTP and simulation, implement one interface ([`frontend/src/api/types.ts`](frontend/src/api/types.ts)). |

### Build, test and run

```mermaid
flowchart LR
  subgraph BUILD["just build, in this order"]
    direction LR
    B1["on-chain<br/>aiken build"] --> BP[/"blueprint/plutus.json"/]
    BP --> B2["off-chain<br/>bundle the blueprint, tsc"]
    B2 --> B3["frontend<br/>tsc, vite build"]
  end
  subgraph TEST["just test, in this order"]
    direction LR
    T0["on-chain build<br/>the blueprint"] --> T1["on-chain<br/>266 Aiken tests"]
    T1 --> T2["off-chain<br/>162 unit tests"]
    T2 --> T3["frontend<br/>158 unit tests"]
    T3 --> T4["devnet<br/>a throwaway Yaci chain,<br/>3 end-to-end runs"]
  end
  BUILD ~~~ TEST
```

The blueprint is the only thing one build hands to the next; the frontend build needs neither of the others. `just test` builds the blueprint, runs each component's tests, then starts a throwaway devnet, plays the three end-to-end runs against it and tears it down, whatever the result.

`just frontend` finds what there is to talk to:

```mermaid
flowchart LR
  START(["just frontend"]) --> Q1{"A service answers<br/>at API_URL?"}
  Q1 -- "yes" --> APP["The web app,<br/>against that service"]
  Q1 -- "no: start one<br/>just -f off-chain/Justfile dev" --> Q2{"INDEXER_URL set?<br/>a devnet is running"}
  Q2 -- "yes" --> DEV["Devnet: deploy on first start,<br/>fund a vault, serve"]
  Q2 -- "no" --> Q3{"A preprod provider key<br/>in .env.local?"}
  Q3 -- "yes" --> PRE["Preprod: the recorded instance when<br/>the oracle key is its own,<br/>else a new instance"]
  Q3 -- "no" --> SIM["The web app on the<br/>built-in simulation.<br/>It says so on screen."]
  DEV --> APP
  PRE --> APP
```

Each branch falls back to the next: no service, start one; no devnet, a public network; no provider key, the simulation. Nothing has to be configured by hand. The app does not wait for a first deployment either: until its instance is on chain the service answers `GET /v1/health` with what it is waiting for (test ADA in its wallet, then the deployment), and the app opens on a page that shows it.

### On chain: one script, one place where rules run

The `market` script plays every role of the market, so nothing depends on another script's hash:

| Token under the `market` policy | Role |
|-------|------|
| `VAULT` | State token. Minted once, with a seed UTxO. The UTxO that holds it is the vault: the providers' free tUSD and the protocol's fees, and a datum of three numbers, `shares`, `reserved` and `fees`. |
| `TICK-LP` | A share of the vault. |
| `POS` | Marks an open position: a UTxO holding the trader's stake and the vault's reserve (the winnings), with the trade in its datum. Burnt when the vault closes it, or takes in what a position closed without the vault left behind. |
| `WDR` | Marks a withdrawal request: a UTxO holding the shares that are leaving. Burnt when it is paid or cancelled. |

Rules are checked in one place, the vault input. A position or a request input only requires that the vault is spent in the same transaction and that its own token is burnt; the vault's action then accounts for every such input at once. The one exception is `Decide`, below the table: a position closed at its signed price with no vault in the transaction. Four habits run through every action:

- **The mint is fixed exactly.** Each action states the one mint it allows, so no share, position or request token moves without the vault accounting for it.
- **Outputs are named by index.** The redeemer says which output continues the vault and where payouts start. Payouts are matched to inputs one to one, in input order, so one output can never satisfy two positions.
- **The vault moves by exact amounts.** Its tUSD, `shares` and `reserved` after the transaction are each an equality over what the action did.
- **Time comes from the validity range.** A quote and a withdrawal request count from the *end* of the range, a refund and a payment from its *start*, so nothing can be backdated.

| Vault action | What it does | What the validator fixes |
|--------------|--------------|--------------------------|
| `Deposit` | tUSD in, shares out | Shares are minted at the entry price or worse for the depositor. |
| `Request` | Locks shares for the notice | The vault does not move. The request holds its marker and exactly its shares, and is payable no sooner than the end of the validity range plus `withdraw_delay_ms`. |
| `Withdraw` | Pays due requests, in a batch | Each gets its part of what is free, never of what is reserved. Above `auto_pay_max_bps` each owner must sign. Shares and markers are burnt. |
| `Cancel` | Gives requests back | Signed by each owner. The vault does not move. |
| `Open` | Opens one position | Not paused. The oracle signed. The vault moves exactly the reserve into a position holding `stake + reserve`, and exactly the protocol's fee from its own money into `fees`. Stake limits, payout band, exposure cap, quote age, expiry range. |
| `Settle` | Closes a batch at signed prices | Every price is signed by the oracle key and is the one for the position's feed at its expiry. Winner paid in full, the rest to the vault. |
| `Refund` | Closes positions never priced | Only after `expiry + refund_delay_ms`. Stake to the trader, reserve to the vault. |
| `Collect` | Takes the protocol's fees out | Signed by the Settings' `treasury`. Only `fees` goes down: the providers' tUSD, the shares and what is set aside stay exactly as they were, and nothing is minted. |

| Position action | What it does | What the validator fixes |
|-----------------|--------------|--------------------------|
| `Close` | Rides with the vault | The vault is spent in the same transaction and the `POS` is burnt: `Settle` or `Refund` decides. |
| `Decide` | Closes one position at its signed price, without the vault | The price is the oracle's, for that feed at that expiry. The trader is paid exactly what `Settle` would pay. The rest stays at the market with the `POS`, in a UTxO only the vault can take in. No other script input, no mint. |

#### The data model

```mermaid
classDiagram
  direction LR
  class MarketDatum {
    <<datum at the market script>>
    VaultState
    PositionState
    WithdrawalState
    DecidedState
  }
  class VaultState {
    <<holds VAULT>>
    shares Int
    reserved Int
    fees Int
  }
  class Position {
    <<holds POS>>
    owner VerificationKeyHash
    payout Payout
    feed ByteArray
    side Side
    strike Int
    opened_at Int
    expiry Int
    stake Int
    reserve Int
  }
  class Withdrawal {
    <<holds WDR>>
    owner VerificationKeyHash
    payout Payout
    shares Int
    claimable_at Int
  }
  class Decided {
    <<holds POS, after Decide>>
    reserve Int
  }
  class Payout {
    address Address
    datum Option~Data~
  }
  class Account {
    <<datum at the account script>>
    owner VerificationKeyHash
    session VerificationKeyHash
    session_expiry Int
  }
  class MarketAction {
    <<spend redeemer>>
    Deposit(vault_out)
    Request(vault_out, request_out)
    Withdraw(vault_out, payouts_from)
    Cancel(vault_out)
    Open(vault_out, position_out)
    Settle(vault_out, payouts_from, prices)
    Refund(vault_out, payouts_from)
    Close()
    Decide(price, payout_out, rest_out)
    Collect(vault_out)
  }
  class SignedPrice {
    feed ByteArray
    time Int
    price Int
    signature Signature
  }
  class MintAction {
    <<mint redeemer>>
    Init()
    Follow()
  }
  class AccountAction {
    <<spend redeemer>>
    Manage()
    Trade()
  }
  class Params {
    <<value of the Settings UTxO>>
    pause_protocol Bool
    oracle VerificationKey
    payout_min_bps, payout_max_bps
    min_stake, max_stake
    max_exposure_bps
    min_lead_ms, max_duration_ms
    max_quote_age_ms
    refund_delay_ms
    withdraw_delay_ms
    auto_pay_max_bps
    protocol_fee_bps
    treasury VerificationKeyHash
  }
  MarketDatum *-- VaultState
  MarketDatum *-- Position
  MarketDatum *-- Withdrawal
  MarketDatum *-- Decided
  Position *-- Payout
  Withdrawal *-- Payout
  MarketAction ..> SignedPrice : Settle and Decide carry
  MarketAction ..> Params : reads
  Account ..> Position : Trade counts those that pay back
```

Every UTxO at the market script carries a `MarketDatum`, and the token it holds says which kind it is. Amounts are integers of the stablecoin's base unit, prices are the price times 10^8, times are POSIX milliseconds, rates are basis points. The types are in [`types.ak`](on-chain/lib/tick/types.ak); the off-chain codec ([`codec.ts`](off-chain/src/protocol/codec.ts)) is tested against the same shapes.

#### Open: a one-tap trade as the ledger sees it

```mermaid
flowchart LR
  subgraph INPUTS["Inputs"]
    V0["Vault<br/>VAULT + tUSD<br/>datum: shares, reserved, fees<br/>redeemer: Open"]
    A0["Trading account<br/>tUSD + ADA<br/>datum: owner, trading key, expiry<br/>redeemer: Trade"]
    O0["Operator<br/>ADA for the fee"]
  end
  subgraph REFS["Reference inputs"]
    R1["Settings<br/>parameters, pause flag,<br/>oracle key, fee rate"]
    R2["market and account<br/>reference scripts"]
  end
  TX{{"Open<br/>mints one POS<br/>signed by the trading key,<br/>the oracle and the operator<br/>valid only while the quote is fresh"}}
  subgraph OUTPUTS["Outputs"]
    V1["Vault<br/>tUSD less the reserve<br/>reserved plus the reserve<br/>fees plus the protocol's fee"]
    P1["Position<br/>POS + stake + reserve<br/>datum: owner, payout, feed, side,<br/>strike, opened_at, expiry"]
    A1["Trading account<br/>what is left,<br/>same address and datum"]
    O1["Operator change"]
  end
  V0 --> TX
  A0 --> TX
  O0 --> TX
  R1 -.-> TX
  R2 -.-> TX
  TX --> V1
  TX --> P1
  TX --> A1
  TX --> O1
```

Two validators run. `market` checks the vault's side: the reserve, the protocol's fee, the limits, the oracle's signature, the timing. `account` checks the trader's side, over the whole transaction: the tUSD that left the account equals the stakes of positions that hold the market's `POS`, belong to the account's owner and pay back to this address with this datum, and no ADA left. The two scripts are stored once as reference scripts, so a trade carries a pointer to them, not their code.

#### Settle: a batch in one transaction

```mermaid
flowchart LR
  subgraph INPUTS["Inputs"]
    V0["Vault<br/>redeemer: Settle,<br/>with the signed prices"]
    PA["Position A, won<br/>POS + stake + reserve<br/>redeemer: Close"]
    PB["Position B, lost<br/>POS + stake + reserve<br/>redeemer: Close"]
    PC["Position C, tie<br/>POS + stake + reserve<br/>redeemer: Close"]
    K0["Keeper<br/>ADA for the fee"]
  end
  subgraph REFS["Reference inputs"]
    R1["Settings<br/>the oracle key"]
    R2["market<br/>reference script"]
  end
  TX{{"Settle<br/>burns three POS<br/>signed by the keeper only<br/>each price is the oracle's,<br/>for that feed at that expiry"}}
  subgraph OUTPUTS["Outputs, payouts in input order"]
    V1["Vault<br/>plus all of B and the reserve of C<br/>reserved less the three reserves"]
    OA["To A's payout<br/>stake + reserve"]
    OC["To C's payout<br/>stake"]
    K1["Keeper change"]
  end
  V0 --> TX
  PA --> TX
  PB --> TX
  PC --> TX
  K0 --> TX
  R1 -.-> TX
  R2 -.-> TX
  TX --> V1
  TX --> OA
  TX --> OC
  TX --> K1
```

Three positions close in one transaction and the rules run once, in the vault. Walking the inputs in order, each position that pays its trader takes the next payout output, so A and C cannot be served by the same output; B lost and has no output at all. The vault receives exactly what the traders did not, releases the three reserves, and three `POS` are burnt. Nobody signs but whoever pays the fee: the authority is the oracle's signature on each price, checked against the key in the Settings. `Refund` has the same shape, without prices and with a validity range that starts after the delay. `Withdraw` pays requests the same way, one payout per request.

#### Decide: a result nobody can hold up

```mermaid
flowchart LR
  subgraph IN["Inputs"]
    P0["Position<br/>redeemer: Decide,<br/>with the signed price"]
    K0["Keeper's ADA"]
  end
  S0["Settings<br/>reference input:<br/>the oracle key"]
  TX{{"Decide<br/>no vault among the inputs<br/>nothing minted, nothing burnt<br/>the price is the oracle's,<br/>for that feed at that expiry"}}
  subgraph OUT["Outputs"]
    PAY["Trader's payout<br/>only if the position pays"]
    REST["At the market, with the POS:<br/>the vault's part<br/>datum: DecidedState, the reserve"]
    K1["Keeper's change"]
  end
  VAULT["Vault"]
  P0 --> TX
  K0 --> TX
  S0 -.-> TX
  TX --> PAY
  TX --> REST
  TX --> K1
  REST -. "later, with the vault:<br/>Settle or Refund takes it in,<br/>burns the POS,<br/>releases the reserve" .-> VAULT
```

`Settle` needs the vault, and the vault is one UTxO that a deposit of a few cents spends. Whoever gets such a transaction into a block first sends the settlement back to be built again, and a trader who has just lost has a reason to do that until the position can be refunded ([the finding of the security review](#security-review)). `Decide` takes the vault out of the question: it spends the position and the fee payer's ADA, nothing anybody else can spend, so only the chain itself can delay it. It checks the same price the same way, pays the trader exactly what `Settle` would, and leaves the vault's part at the market under the position token, in a UTxO whose only way out is into the vault. The vault's books still count that reserve until a `Settle` or a `Refund` takes it in, which any later one does along the way. One position per transaction: the validator refuses any other script input, so two positions can never share a payout, whether they are of this market or of another instance of it.

#### Every transaction

<details>
<summary>The seventeen transactions of the protocol: inputs, mint, outputs, signers</summary>

| Transaction | Inputs | Mint | Outputs | Signed by |
|-------------|--------|------|---------|-----------|
| Launch Settings | operator funds | settings NFT | Settings UTxO with the parameters | operator |
| Create market | `seed` | `VAULT` +1 (`Init`) | empty vault | payer |
| Faucet | payer funds | tUSD | tUSD to an address or an account | payer |
| Deposit | vault (`Deposit`), LP's tUSD; Settings as reference | `TICK-LP` +issued (`Follow`) | vault, shares to the LP | LP |
| Deposit from an account | vault (`Deposit`), account UTxOs (`Manage`), optionally more of the LP's tUSD; Settings as reference | `TICK-LP` +issued (`Follow`) | vault, shares to the LP, optionally a new account UTxO | owner |
| Request a withdrawal | vault (`Request`), LP's shares; Settings as reference | `WDR` +1 (`Follow`) | vault, request holding the shares | LP |
| Pay withdrawals | vault (`Withdraw`), requests (`Close`); Settings as reference | `TICK-LP` −burnt, `WDR` −n (`Follow`) | vault, one payout per request | keeper while little is at stake, else each owner |
| Cancel a withdrawal | vault (`Cancel`), requests (`Close`) | `WDR` −n (`Follow`) | vault, shares back to the LP | owner |
| Fund account | trader's tUSD | none | account UTxO with the trader's datum | trader |
| Withdraw from account | account UTxOs (`Manage`) | none | tUSD to the trader, optionally a new account UTxO | owner |
| Open from a wallet | vault (`Open`), trader's tUSD; Settings as reference | `POS` +1 (`Follow`) | vault, position | trader, oracle |
| Open from an account | vault (`Open`), account UTxOs (`Trade`); Settings as reference | `POS` +1 (`Follow`) | vault, position, account change | trading key (or owner), oracle, fee payer |
| Settle | vault (`Settle`), positions and decided positions (`Close`); Settings as reference | `POS` −n (`Follow`) | vault, one payout per position that pays | keeper |
| Decide | one position (`Decide`); Settings as reference | none | the trader's payout when there is one, the vault's part with the position token and a `DecidedState` datum | keeper |
| Refund | vault (`Refund`), positions and decided positions (`Close`); Settings as reference | `POS` −n (`Follow`) | vault, one payout per position refunded | keeper |
| Collect fees | vault (`Collect`); Settings as reference | none | vault, the fees to wherever the treasury sends them | treasury |
| Pause, unpause, change parameters | Settings | none | Settings (propose, then apply) | operator |

</details>

Fees and collateral are paid by whoever builds the transaction. The protocol library ([`tick.ts`](off-chain/src/protocol/tick.ts)) builds each of them, and [`settings.ts`](off-chain/src/protocol/settings.ts) the Settings rows.

The parameters and the price proof are each behind one module: [`protocol_settings.ak`](on-chain/lib/protocol_settings.ak) reads the contracts-library Settings, and [`oracle.ak`](on-chain/lib/tick/oracle.ak) (49 lines) is the only code that knows how a price is proven, so another proof replaces it without touching the market rules. The validators in [`on-chain/validators/`](on-chain/validators/) are thin wrappers; the rules are in [`on-chain/lib/tick/`](on-chain/lib/tick/).

### The oracle, twice

The oracle key takes part in a trade at two moments, in two different ways:

| When | What the oracle signs | How the validator checks it |
|------|----------------------|-----------------------------|
| The trade opens | The opening transaction itself. The service signs only a transaction whose strike is its price at `opened_at`. | `Open` requires the oracle's key hash among the transaction's signatories, and bounds the quote's age. |
| The round ends | A message, with Ed25519: `"TICK" ‖ len(feed), 1 byte ‖ feed ‖ time, 8 bytes ‖ price, 8 bytes`. | `Settle` and `Decide` verify every price in their redeemer against the key in the Settings, and use the one whose feed and time are the position's. |

The first fixes the entry price at the tap. The second decides the trade, and lets anyone settle it. Off chain, the price source is polled into a per-second history, so the price of any expiry in the last hours can be signed; after a restart the service looks that second up in the exchange's one-second candles.

### One tap, step by step

```mermaid
sequenceDiagram
  autonumber
  actor T as Trader
  participant B as Browser, trading key
  participant S as Operator service
  participant C as Cardano

  Note over T,C: Once. The wallet signs one transaction. It funds a trading account and names the trading key.

  T->>B: Tap Higher, 5 tUSD, 3 minutes
  B->>S: POST /v1/trade
  S->>S: Quote the oracle's price as the strike.<br/>Build on unconfirmed outputs.
  S-->>B: Transaction hash, position "sending"
  B->>B: Sign the hash with the trading key, no popup
  B->>S: POST /v1/trade/sign
  opt The vault moved since the draft was built
    S-->>B: 409 REBUILD, the same trade on the new vault
    B->>S: Sign the new hash, silently
  end
  S->>S: Add the oracle's signature and the fee payer's
  S->>C: Submit
  C->>C: market checks Open, account checks Trade
  S-->>B: Position "open" once it is in a block

  Note over S,C: When the round is over
  S->>C: Settle with the signed price of that instant, up to 6 positions in one transaction
  S-->>B: Won, lost or tie. A win is a new UTxO of the trading account.
```

**Waiting for a block.** Cardano makes a block about every 20 seconds, but not evenly: measured over 18 hours of preprod, one wait in eight was longer than 45 seconds and one in a hundred longer than 100. A trade is on screen from the tap, at the price it locked, and reads *Confirming* until its block comes. Two settings keep a slow block from costing the trade: its transaction stays valid for as long as the protocol lets a quote live (`max_quote_age_ms`, 150 seconds on this instance), and buying into a round closes 90 seconds before the round ends. A trade that still gets no block in time is reported as *Not placed*, and the stake never left the account.

A trade can also be paid from the wallet directly; then the wallet signs it, with its popup.

### Tap again: transaction chaining

```mermaid
flowchart LR
  B0[("Last block<br/>vault v0")] --> T1["Trade 1<br/>spends v0"]
  T1 --> V1(["vault v1<br/>unconfirmed"])
  V1 --> T2["Trade 2<br/>spends v1"]
  T2 --> V2(["vault v2<br/>unconfirmed"])
  V2 --> T3["Trade 3<br/>spends v2"]
  T3 --> V3(["vault v3<br/>unconfirmed"])
  V3 --> B1[("Next blocks<br/>the chain lands in order")]
```

Every deposit, trade, settlement and withdrawal spends the one vault UTxO, so they are sequential by construction. The service turns that into a queue. It keeps the transactions it has submitted that are not in a block yet ([`chain.ts`](off-chain/src/service/chain.ts)), treats their outputs as spendable and their inputs as gone, and builds the next transaction on top: the vault output, the trader's account outputs and its own change. A pending transaction that passes the end of its validity without landing is dropped together with everything built on it, and the trades it carried are reported as not placed. One that has been outrun is dropped sooner: when the vault on chain was made by a transaction that is not the service's, the service follows that transaction's inputs back, and if they lead to the vault output its own pending transaction stands on, that transaction can never land and is given up at once, not at the end of its validity. Nothing is given up on a guess: a provider that lags or does not answer proves nothing. On a public network a refused submit is not final: a node that has not yet seen the parent takes the child a moment later, so the service keeps offering it. For 45 seconds, when everything it stands on is already in a block; until its validity ends, while it waits for another transaction of the service's.

### A trade's life, on chain and on screen

```mermaid
stateDiagram-v2
  direction LR
  state "Not placed" as NotPlaced
  [*] --> Confirming: tap, drawn at once
  Confirming --> Open: Open is in a block
  Confirming --> NotPlaced: no block before its validity ran out
  Open --> Settling: the keeper submits Settle, Decide or Refund
  Settling --> Open: that transaction did not land
  Settling --> Won: price on the trader's side
  Settling --> Lost: price on the other side
  Settling --> Tie: price equals the strike
  Settling --> Refunded: no price after the delay
  NotPlaced --> [*]
  Won --> [*]
  Lost --> [*]
  Tie --> [*]
  Refunded --> [*]
```

| It ends as | Trader receives | Vault receives |
|------------|-----------------|----------------|
| Won | `stake + reserve` | nothing |
| Lost | nothing | `stake + reserve` |
| Tie | `stake` | `reserve` |
| Refunded | `stake` | `reserve` |

These are the states the app shows (the API calls them `sending`, `open`, `settling`, `won`, `lost`, `tie`, `refunded` and `failed`). *Confirming* and *Not placed* exist only off chain: the trade is drawn from the tap, and a transaction that gets no block before its validity runs out never happened, so the stake never left the account. *Settling* is the same wait at the other side, and falls back to *Open* if the closing transaction does not land; the next attempt then closes the position without the vault. On the ledger a position has one way in, `Open`, and three ways out: `Settle` and `Decide`, which give the same result at the oracle's price, and `Refund`. There is no other, for anyone, the operator included.

### The keeper

```mermaid
flowchart TD
  PASS(["Each pass of the keeper"]) --> EXP{"Open positions<br/>past their expiry?"}
  PASS --> DUE{"Withdrawal requests<br/>that are due?"}
  PASS --> FEES{"Protocol fees<br/>waiting in the vault?"}
  EXP -- "the oracle has the price<br/>of that instant" --> SETTLE["Settle<br/>up to 6 positions,<br/>signed prices in the redeemer"]
  EXP -- "priced, and a settlement<br/>of it did not land,<br/>or 90 s have passed" --> DECIDE["Decide<br/>one position,<br/>no vault in the transaction"]
  EXP -- "no price, and the<br/>refund delay has passed" --> REFUND["Refund<br/>stakes back to traders,<br/>reserves back to the vault"]
  DECIDE -. "what it left for the vault<br/>rides in with the next Settle" .-> SETTLE
  DUE -- "at most 1% of the<br/>vault is reserved" --> PAY["Withdraw<br/>up to 4 requests,<br/>oldest first"]
  DUE -- "more is reserved" --> HOLD["Wait for a quieter moment.<br/>Only the owner can take it now."]
  FEES -- "COLLECT_FEES_AT has gathered,<br/>and the operator's key<br/>is the treasury" --> COLLECT["Collect<br/>the fees to the treasury,<br/>nothing else moves"]
  SETTLE --> SUBMIT["Submit on top of the overlay.<br/>The operator pays the fee."]
  DECIDE --> SUBMIT
  REFUND --> SUBMIT
  PAY --> SUBMIT
  COLLECT --> SUBMIT
  SUBMIT -- "no block before its validity ran out,<br/>or someone else spent the vault first" --> AGAIN(["Nothing moved: the next pass tries again"])
```

The keeper is a loop in the operator service, and where a trader or a provider is paid it holds no special right: `Settle`, `Decide`, `Refund` and `Withdraw` check prices, times and amounts, never who submits. Anyone holding a signed price can settle, and anyone can refund, or pay a due request while the vault is quiet. The keeper is there so that nobody has to: a win arrives in the trading account and a withdrawal in the wallet without another signature. A request the keeper has failed to pay three times is left to its owner. The one thing it does under a key is `Collect`: when the operator's key is the instance's treasury, it takes the protocol's fees out once `COLLECT_FEES_AT` tUSD have gathered (100 by default), and that signature moves nothing else.

A settlement is the one thing the keeper does that somebody gains by stopping, so it is not left to luck. The batch through the vault is the normal path: one transaction for up to six positions. A position whose settlement did not land, because someone spent the vault first, because a node refused it, or because its validity ran out, is not put in another batch. It is closed on its own with [`Decide`](#decide-a-result-nobody-can-hold-up), and so is any priced position still open 90 seconds after its expiry (15 on a devnet). A settlement that finds its position already closed, by anyone who held the signed price, is dropped as soon as a transaction in a block is seen to have spent that position, and the result is recorded from the oracle's price. And a transaction the ledger refuses, when it stands on nothing of the service's own that is still waiting, is given up after 45 seconds, not at the end of its validity: nothing built behind it waits longer than that. What those leave for the vault goes in with the next settlement, or after a minute in a transaction made for it. A priced position still open three minutes after its expiry is written to the log as an alert, and `GET /v1/health` reports how many are waiting and how many are late (`settlement.late`, which should be 0). With `refund_delay_ms` at hours, that is a signal with time to act on.

### The vault: two prices and notice

Anyone can deposit tUSD into the vault for shares. The vault keeps the stakes of losing trades and pays the winnings of winning ones; a win pays 90 to 95% of the stake (see [What a win pays](#what-a-win-pays)), so at even odds the vault keeps about $2.50 to $5 of every $100 staked, of which $0.50 is the protocol's (see [What the protocol takes](#what-the-protocol-takes)), and the share price moves with the rest, up or down. A deposit takes its tUSD from the wallet, and what the wallet does not hold from the trading account, in one transaction with one signature.

The share price counts an open trade as if nothing would happen, but each one ends one of two ways. So shares are never bought or redeemed at the share price:

| | Counts every open trade as | Value of the vault | Example |
|---|---|---|---|
| **Exit value**: a withdrawal is paid its part of this | lost by the vault | `liquid` | 930 |
| **Share value**: reported, and the return is measured on it. Nothing is paid at it. | a draw | `liquid + reserved` | 1,000 |
| **Entry value**: a deposit buys at this | won by the vault | `liquid + reserved + ceil(reserved × 10,000 / payout_min_bps)` | 1,100 |

The example is the one in the validator's tests: 930 tUSD free, 70 reserved, a lowest payout of 70%, so stakes of at most 100. With 1,000 shares a deposit pays 1.10 a share and a withdrawal receives 0.93, while the share price reads 1.00. Whatever the open trades turn out to be, the true value lies between the two, so the difference stays with the providers who remain. With nothing open all three are equal.

Traders count on the vault being there for the next round, so leaving takes notice:

```mermaid
stateDiagram-v2
  direction LR
  [*] --> Waiting: Request, shares locked with a WDR
  Waiting --> Due: the notice has passed
  Waiting --> Cancelled: Cancel, signed by the owner
  Due --> Paid: Withdraw by the keeper while the vault is quiet
  Due --> Paid: Withdraw signed by the owner, at any time
  Due --> Cancelled: Cancel, signed by the owner
  Paid --> [*]
  Cancelled --> [*]
```

- **The notice is 30 minutes and the longest trade is 20**, so every trade that was open when a provider asked to leave has ended before they are paid. What they knew when they asked is worth nothing by then.
- **A due request can always be paid.** It takes its part of what is free and never touches what is reserved, so no open trade can block it and it can never leave a trade unpaid.
- **The keeper pays it, and the provider signs nothing more**, but only while at most 1% of the vault is reserved (`auto_pay_max_bps`). The exit price falls when trades open; if anyone could pay a due request at any moment, someone could open large trades, pay a provider out cheaply and keep the difference in their own shares. Above 1% only the owner can take the payment.

The Vault page shows the record: the share price's change on a yearly scale (APY) once there is a day of it, and what the last 24 hours of trades left behind. The reasoning, the rules and the limits are in [`docs/vault-prompt.md`](docs/vault-prompt.md).

<p>
  <img src="docs/screens/vault.png" alt="The Vault page of the hosted app: the vault's size, its return since launch, the share price and open trades; where the money is, with the protocol's fees that wait in the vault listed apart; the last 24 hours of trades, with how many of them the house bots placed and what the protocol's fee took; and, on the right, a withdrawal of $99.99 that is paid by itself in 34 minutes, above the wallet's share and the note that the withdrawal was requested, with its transaction" width="80%">
</p>

*The Vault page on preprod: a withdrawal waits out its notice (top right) and is then paid without another signature, and the protocol's fees are counted apart from the vault's money (left). The instance is an hour old here, so it shows the return since launch; the APY takes its place after a day of record.*

### What a win pays

A win pays less than the stake, and that difference is all the vault earns. How thin it can be depends on how much is traded. Over a few trades the vault's result is mostly luck, and a wide margin is what keeps its providers ahead; over many, the same margin adds up faster than the luck does, and part of it can go back to the traders. So each market pays its lowest rate while it is quiet and steps up with the stakes of its last hour ([`off-chain/src/service/payout.ts`](off-chain/src/service/payout.ts)):

| Staked on the market in the last hour | A win pays | The vault keeps, per $100 staked at even odds |
|---|---|---|
| under $200 | 90% | $5.00 |
| $200 | 91% | $4.50 |
| $400 | 92% | $4.00 |
| $600 | 93% | $3.50 |
| $800 | 94% | $3.00 |
| $1,000 or more | 95% | $2.50 |

Those are the defaults (`PAYOUT_QUIET_BPS`, `PAYOUT_BUSY_BPS`, `PAYOUT_FULL_VOLUME`). The hosted instance sets the full volume to $250, a step every $50, so that the house bots and a visitor's own trades are enough to move a rate.

| | |
|---|---|
| What counts | The stakes of the trades on that market whose opening transaction is in a block, for one hour. A quote nobody signed counts for nothing, so asking for quotes cannot raise a rate. Bots' trades count like anybody's. |
| What it costs to push a rate up | More than it brings. Every trade on the way pays the margin of its own step, and the trade made at the top still leaves the vault 2.5% at even odds. |
| What the trader is promised | The rate on the ticket. The app sends it with the trade (`minPayoutBps`); if the market pays less by then, the service answers `PAYOUT_MOVED` and builds nothing. The winnings are in the transaction the trader signs. |
| What is on chain | Only the band: the validator holds every reserve between `payout_min_bps` and `payout_max_bps` of its stake (70 to 95%). Where in the band a quote falls is the operator's choice, made here; the app is told of every change over the event stream. |

Why a thin margin belongs only where there is volume: the chance that the vault's providers are behind after a number of trades of the same size, at even odds, the protocol's fee included (the exact binomial figure).

| A win pays | after 100 trades | after 1,000 | after 3,000 | after 10,000 |
|---|---|---|---|---|
| 90% | 31% | 6.9% | 0.5% | under 0.1% |
| 95% | 38% | 25% | 13% | 2.0% |

At 95% a trader has to be right 51.3% of the time to break even; at 90%, 52.6%. The narrower the margin, the less of a trader's edge the vault can absorb, which is what the exposure cap and the notice on withdrawals are there to bound.

### What the protocol takes

The protocol takes **0.5% of every stake** (`protocol_fee_bps = 50`). The trader does not pay it: the stake goes into the position whole, and a win pays what the ticket said. The vault pays it, out of its margin, when the position opens and whatever the outcome.

| Per $100 staked, at even odds | Quiet market, a win pays 90% | Busy market, 95% |
|---|---|---|
| The vault's margin | $5.00 | $2.50 |
| The protocol's fee | $0.50 | $0.50 |
| Left for the liquidity providers | $4.50 | $2.00 |

So the protocol earns on volume and carries no risk; the providers earn the rest and carry all of it. A fee on the stake rather than on the vault's profit means the protocol is paid in a losing hour too, which is why it is small and why the validator bounds it twice: the rate is at most 2%, and the fee on a position is at most that position's margin at even odds, `(stake - reserve) / 2`. No setting can make the vault pay the protocol more than a trade is expected to bring it.

| | |
|---|---|
| Where the fee is | In the vault UTxO, counted in its datum (`fees`), next to the providers' tUSD. It is in no figure of theirs: not the share price, not the entry or exit price, not the exposure limit, and a winner is never paid out of it. |
| Who takes it out | The `treasury` key in the Settings, with the vault action `Collect`. That signature moves nothing else: not the providers' tUSD, not the shares, not what is set aside for open trades. |
| When | The service's keeper collects once `COLLECT_FEES_AT` tUSD have gathered, when the operator's key is the treasury (the default; `TREASURY` names another key when an instance is deployed). `just collect` in `off-chain/` does it by hand while the service is stopped. |
| What changes it | `just set protocolFeeBps <n>` in `off-chain/`: a Settings change, for positions opened from then on. Fees already set aside stay as they are. |
| On screen | The Vault page states the fee, what waits in the vault and what was collected, and counts it in the day's result. |

### The operator service

One Node process ([`off-chain/`](off-chain/)). It holds the oracle key and a wallet that pays fees, and no user funds.

| Module | What it does |
|--------|--------------|
| [`protocol/tick.ts`](off-chain/src/protocol/tick.ts) | The protocol library: one method per transaction of the spec, each returning an unsigned transaction. |
| [`protocol/codec.ts`](off-chain/src/protocol/codec.ts), [`math.ts`](off-chain/src/protocol/math.ts), [`scripts.ts`](off-chain/src/protocol/scripts.ts) | Datums and redeemers to and from Plutus data; the validator's arithmetic, mirrored; parameters applied to the blueprint. |
| [`protocol/settings.ts`](off-chain/src/protocol/settings.ts) | The contracts-library Settings: launch, propose, apply, decode. |
| [`oracle/`](off-chain/src/oracle/) | Price sources (Binance spot, or a seeded random walk), a per-second history so the price of any expiry in the last hours can be signed, and the signer. |
| [`service/chain.ts`](off-chain/src/service/chain.ts) | The overlay of unconfirmed transactions, and the check that gives one up when someone else has spent the vault under it. |
| [`service/service.ts`](off-chain/src/service/service.ts) | Quotes, drafts and signatures; the faucet; the keeper, which settles in batches, closes without the vault what a batch missed, refunds, pays the withdrawals that are due, and collects the protocol's fees. |
| [`service/payout.ts`](off-chain/src/service/payout.ts) | What a win pays on each market: the stakes of its last hour that reached a block, and the step of the band they put the rate on. See [What a win pays](#what-a-win-pays). |
| [`service/performance.ts`](off-chain/src/service/performance.ts) | The vault's record: share price samples, the yearly figure, the last day of trades. |
| [`service/social.ts`](off-chain/src/service/social.ts) | Names and pictures, the feed of what everybody does, the leaderboard. |
| [`service/bots.ts`](off-chain/src/service/bots.ts) | The house bots: demo traders and a liquidity bot, off unless asked for. See [below](#players-the-feed-and-the-house-bots). |
| [`service/limits.ts`](off-chain/src/service/limits.ts) | Rationing of what the operator pays for, on a public network: 30 faucet grants an hour and 3 per caller, a burst of 10 one-tap trades per owner and one more every 20 seconds, and 200 ADA kept back for settlements and refunds. |
| [`service/setup.ts`](off-chain/src/service/setup.ts) | The first run: it stands in the API's place while the operator wallet waits for funds and the instance is deployed, and answers `GET /v1/health` with what the service is waiting for. |
| [`service/api.ts`](off-chain/src/service/api.ts) | The HTTP server. |

| Call | What it is for |
|------|----------------|
| `GET /v1/health`, `/v1/config` | Liveness; the network, addresses, parameters, feeds and durations. While a first instance is being set up, `health` answers `ok: false` with what the service waits for, and every other route answers 503. |
| `GET /v1/stream` | Server-sent events: prices, the owner's positions and balance, the vault, withdrawals paid, and everybody's trades as they happen. |
| `GET /v1/prices`, `/v1/balance`, `/v1/positions`, `/v1/vault` | Reads. |
| `POST /v1/faucet` | Test tUSD, and test ADA for fees. |
| `POST /v1/tx/build`, `/v1/tx/submit` | Actions the wallet signs: fund or withdraw the trading account, deposit, request, cancel or claim a withdrawal, a trade without one tap. |
| `POST /v1/trade`, `/v1/trade/sign` | A one-tap trade: the draft, then the trading key's signature of its hash. |
| `GET /v1/social`, `POST /v1/profile` | The feed, the leaderboard and the caller's own place; a name and a picture, signed by the wallet's key or its trading key. |

Two answers of the signing calls are part of the flow and not failures: `409 REBUILD` carries the same draft rebuilt on a vault that has moved, and `410 QUOTE_EXPIRED` asks for a new quote. The whole contract is in [`docs/init-prompt.md`](docs/init-prompt.md) §5.5.

The hosted instance is this service in one container behind a reverse proxy, with the built app served as static files from the same origin ([`deploy/`](deploy/README.md)):

```mermaid
flowchart LR
  U["Browser"] -- "HTTPS" --> C["Caddy<br/>caoption.nerfdev.com"]
  C -- "/v1/*, events unbuffered" --> S["Operator service<br/>one container"]
  C -- "everything else" --> W["frontend/dist<br/>static files"]
  S --> P["Blockfrost-compatible<br/>provider"]
  P --> N["Cardano preprod"]
  S --> B["Binance spot ticker"]
  S --- ST[("trade history,<br/>share price record")]
```

Between runs it keeps only its trade history, the vault's share price record, and the names people chose with the leaderboard's tallies.

### The web app

[`frontend/`](frontend/) talks to the service over HTTP and signs what it built: with a CIP-30 wallet, with a wallet kept in the browser (so the app works without an extension), or with the trading key. With no service it runs a built-in simulation that implements the same client interface, and says so on screen.

```mermaid
flowchart LR
  subgraph UI["ui/"]
    direction TB
    SCREENS["Shell, Trade, Screens, Sheets,<br/>Social, Setup"]
    CHART["Chart, chart-draw<br/>canvas, no charting library"]
  end
  STORE["store/<br/>one Store: state,<br/>trade and vault flows"]
  subgraph API["api/, one interface: ApiClient"]
    direction TB
    HTTP["HttpClient<br/>the operator service"]
    SIMC["SimService<br/>the built-in simulation"]
  end
  subgraph SIGN["Who signs"]
    direction TB
    CIP["wallet/cip30<br/>Lace, Eternl, Vespr"]
    BW["wallet/browser<br/>a key in this browser"]
    TK["lib/keys<br/>the trading key"]
  end
  LIB["lib/<br/>money, expiry grid, candles,<br/>indicators, vault maths, win rates"]
  UI --> STORE
  STORE --> API
  STORE --> SIGN
  STORE --> LIB
```

One `Store` holds the state and the trade and vault flows; the screens read it and call it. It talks to one `ApiClient`, which is either the HTTP client or the simulation, and to whatever signs: a CIP-30 extension, the wallet kept in the browser, or the trading key. Nothing in the app knows how a transaction is built.

**The chart** is drawn by the app itself on a canvas ([`chart-draw.ts`](frontend/src/ui/chart-draw.ts)), with no charting library. Drag it to look back through the last six hours, scroll or pinch to zoom, drag the price axis to stretch it, double-click to come back to now. Candles come in six sizes from 5 seconds to 5 minutes, or as a line. Indicators: a moving average, an exponential one and Bollinger Bands on the prices; RSI, MACD and the stochastic oscillator in panes below ([`indicators.ts`](frontend/src/lib/indicators.ts)). A trader can also draw trend lines and price levels; these and the settings stay in the browser. The service keeps six hours of prices for it and, when it has just started, reads them from the exchange's one-second candles. That history is for the chart only: a trade is settled on a price the oracle recorded, or looked up for that very moment.

### Players, the feed and the house bots

A market nobody else seems to be on is a dull one, so what everybody does is on everybody's screen. All of it is the service's own bookkeeping ([`social.ts`](off-chain/src/service/social.ts)): nothing here is on chain, and nothing here can move funds.

- **Names.** Every wallet has a name and a picture made from its key hash (`Rapid Wolf 86`), and can take its own. A change is a short text signed with Ed25519 by the wallet's key or by the trading key its account names on chain, with a time in it so it cannot be sent twice. A CIP-30 wallet signs transactions only, so it turns one tap on first.
- **The feed.** A trade being sent, a trade ending, liquidity going into the vault: each goes to every open page over the event stream, into a live column next to the open trades (one line above the ticket on a phone).
- **The leaderboard.** 24 hours, 7 days, all time, ranked by profit: what the vault added to winning trades, less the stakes of losing ones.

<p>
  <img src="docs/screens/leaders.png" alt="The Leaderboard page of the hosted app: the wallet's own name, place and record with an Edit profile button; twelve players ranked by profit over 24 hours, eight of them bots marked BOT; and a live list of the latest trades and vault deposits" width="80%">
</p>

*The leaderboard on preprod, an hour after the present instance went live: the eight bots and four wallets, each with its finished trades.*

**The house bots** ([`bots.ts`](off-chain/src/service/bots.ts)) are demo traders the operator can switch on (`BOTS`, see [`off-chain/.env.example`](off-chain/.env.example)) so that the hosted instance is never empty. They are on at [caoption.nerfdev.com](https://caoption.nerfdev.com) and off everywhere else by default.

| | |
|---|---|
| What they are | Eight traders and one liquidity provider, each with its own key and its own trading account. They place real trades on preprod through the same calls the web app makes, sign with their own trading keys, and are settled by the same keeper. They know only what is public: the prices so far and what is open. |
| How they are marked | `BOT`, next to the name, wherever one shows: the feed, the leaderboard, and the count of their trades on the Vault page. The names are jokes and nothing more. No bot is, speaks for, or is backed by anybody real, which is why none carries a real name or a face. |
| How they trade | Eight styles, each with its opposite or a neutral one beside it (with the last minute and against it, with the last five minutes and against it, a coin toss, the lighter side of the book, a breakout, the majors), so together they lean neither way. They take turns: one trade about every three minutes between them, $2 to $40 each. |
| What they are kept from | They stand still while trading is paused or the operator is low on ADA, and they hold at most half of what the vault may have at stake while it still pays withdrawals by itself, so a bot never keeps somebody waiting to leave. |
| Where their money comes from | Test tUSD the operator mints for them from the faucet policy, as anybody can. The liquidity bot fills the demo vault to 500,000 tUSD the same way. So the growth of the hosted vault is the house edge on the bots' trades, paid in test tokens: it shows the mechanism at work, and it is not a yield anybody earned. |

### Design decisions

| Decision | Why |
|----------|-----|
| The vault is the counterparty and locks the winnings when the trade opens | A trade never waits to be matched, and a win can always be paid: the position holds `stake + reserve` from its first block. |
| One script for the vault, the positions, the requests and all four tokens | Nothing depends on another script's hash, and the rules run once per transaction however many positions it closes. |
| Each action fixes the mint exactly and names its outputs by index | No token moves unaccounted for, and no output is counted twice. |
| The oracle co-signs the opening transaction | The entry price is the price at the tap. Neither side can wait for the block and see. |
| A trading key restricted by a script, with an expiry | One wallet signature, then no popups, and nobody has custody: the key cannot withdraw. |
| A trading account is a set of UTxOs with the same datum | A win is paid into a new UTxO, so settlement never spends the UTxO the next tap needs. |
| The operator pays the fee of a one-tap trade | The trading key must not be able to spend the account's ADA, so the fee comes from elsewhere. The service rations it. |
| Transaction chaining in the service | One vault UTxO becomes a queue, not a limit of one trade per block. |
| Two prices for liquidity, and no price from the oracle | Entering and leaving cannot take part of a result from those who stay, and both work with the oracle offline. |
| Withdrawal by request, with a notice longer than the longest trade | Traders can count on the vault for the next round. |
| What a win pays steps up with a market's volume, inside a band the validator holds | A thin margin is safe only over many trades. The rate is the operator's quote; the reserve it puts in the position is what the validator checks. |
| The protocol's fee is a part of the stake, paid by the vault and counted apart in its datum | The trader gets what the ticket said, the protocol earns on volume and carries no risk, and no figure of the providers' counts money that is not theirs. |
| Parameters in a Settings UTxO, read as a reference input | Parameters and the pause change without redeploying, and reading them does not contend with trades. |
| The pause blocks `Open` and nothing else | A switch that can stop new risk and can never trap funds. |
| The browser never builds a transaction | The frontend carries no chain code and no provider key. The HTTP contract is the seam. |
| Everything rounds against whoever is acting | The vault never gives out more than it should. |

## Security

### Who is trusted with what

| Key | Held by | It can | It cannot |
|-----|---------|--------|-----------|
| Wallet key | Trader | Everything with their own funds. | |
| Trading key | Trader's browser (localStorage) | Open positions from the trader's account that pay back into it, until it expires. | Withdraw, pay anyone else, or spend the account's ADA. |
| Oracle key | Operator service | Fix a trade's entry price by co-signing it, and decide it by signing the expiry price. A position it does not price within `refund_delay_ms` is refunded. | Move funds. A false price, or a silence longer than the refund delay, costs at most what is open: the exposure cap of the vault (25%) on one side, the open stakes on the other. |
| Operator wallet | Operator service | Pay fees for one-tap trades and settlements. | Touch user or vault funds: it holds none. |
| Settings key | Operator | Change parameters, including the oracle key, the pause, the protocol's fee (up to 2%) and the treasury. | Take funds directly. |
| Treasury key | Operator (the operator wallet's key, unless another is named at deployment) | Take the protocol's fees out of the vault: 0.5% of every stake opened. | Take anything else: `Collect` leaves the providers' tUSD, the shares and the reserves exactly as they were. |

The price oracle is a single key that signs what it reads from Binance spot's public ticker (or a simulated feed on a devnet). That is the main trust assumption, and the first thing to replace for real value: the price proof is confined to [`on-chain/lib/tick/oracle.ak`](on-chain/lib/tick/oracle.ak).

### Attacks, and the tests that refuse them

Each row is an attack on the validators and the Aiken tests that fail it. The tests are in [`market_test.ak`](on-chain/lib/tick/market_test.ak), [`account_test.ak`](on-chain/lib/tick/account_test.ak), [`oracle_test.ak`](on-chain/lib/tick/oracle_test.ak), [`fee_test.ak`](on-chain/lib/tick/fee_test.ak) and [`math.ak`](on-chain/lib/tick/math.ak).

| Attack | What refuses it | Tests |
|--------|-----------------|-------|
| Take more than the protocol's fee when a position opens, or book a fee without paying it, or skip it | `Open` fixes the fee to `floor(stake * protocol_fee_bps / 10,000)` and moves exactly that from the vault's own money into `fees`. | `open_cannot_take_more_than_the_fee`, `open_cannot_book_the_fee_without_paying_it`, `open_cannot_skip_the_fee`, `open_cannot_forget_the_fees_already_owed` |
| Set a fee that drains the vault | The rate is at most 2%, never negative, and the fee at most the position's margin at even odds. | `open_fee_is_capped_at_two_percent`, `open_fee_cannot_be_negative`, `open_fee_is_at_most_the_vault_s_margin` |
| Collect without being the treasury, or collect the providers' money, the reserves or the shares | `Collect` needs the signature of the Settings' `treasury` and requires the providers' tUSD, the shares and what is set aside to be unchanged; fees cannot go below zero. | `collect_needs_the_treasury_s_signature`, `collect_follows_the_treasury_in_the_settings`, `collect_cannot_take_from_the_vault`, `collect_cannot_release_what_is_set_aside`, `collect_cannot_change_the_shares`, `collect_cannot_leave_negative_fees` |
| Move the fees with any other action: pay a deposit, a withdrawal or a winner out of them, or book them as the vault's | Every action but `Open` and `Collect` must leave `fees` as it was, and the vault's own money is what it holds less the fees. | `deposit_cannot_be_paid_with_the_fees`, `a_withdrawal_cannot_be_paid_from_the_fees`, `open_cannot_pay_winnings_out_of_the_fees`, `a_settlement_cannot_book_the_fees_as_the_vault_s`, `a_settlement_cannot_take_the_fees_out`, `a_refund_cannot_give_the_fee_back`, `nobody_else_s_action_collects` |
| Settle with a forged or altered price | Every price is verified with Ed25519 against the oracle key in the Settings. The signed message binds the feed, the time and the price. | `settle_refuses_a_forged_price`, `refuses_a_changed_price`, `refuses_a_changed_time`, `refuses_a_changed_feed`, `refuses_another_key` |
| Settle at the price of another moment | A position closes only at the price whose time is its expiry. | `settle_needs_a_price_for_the_expiry` |
| Choose the entry price after watching the market | `Open` needs the oracle's signature on the transaction, a validity range that ends, and a quote no older than `max_quote_age_ms` at that end. | `open_needs_the_oracle_signature`, `open_quote_must_be_fresh`, `open_quote_cannot_be_from_the_future`, `open_needs_an_end_of_validity` |
| Count one payout output for two winners (double satisfaction) | Payouts are matched to inputs one to one, in input order. | `settle_two_winners_need_two_payouts`, `pay_two_requests_needs_two_outputs`, `two_inputs_cannot_share_one_output` |
| Count one payout output for a position here and one at another script, such as a second instance of the market on the same stablecoin | A transaction that pays out (`Settle`, `Refund`, `Withdraw`, `Decide`) spends from no script but the market's, and a `Decide` has no other script input at all. | `decide_shares_no_payout_with_another_market`, `settle_shares_no_payout_with_another_market`, `decide_spends_from_no_other_script`, `settle_spends_from_no_other_script`, `refund_spends_from_no_other_script`, `pay_spends_from_no_other_script` |
| Add a token or a script to somebody's payout, so that it is costly to spend or the app sets it aside | A payout holds the stablecoin and ADA only, and carries no reference script. | `settle_payout_holds_no_foreign_token`, `settle_payout_carries_no_script`, `settle_wallet_payout_holds_no_foreign_token`, `refund_payout_holds_no_foreign_token`, `decide_payout_holds_no_foreign_token`, `decide_payout_carries_no_script`, `pay_payout_holds_no_foreign_token`, `pay_payout_carries_no_script` |
| Pay a winner less, or somewhere else | The payout is at the position's payout address, with its datum, for the full amount. The vault takes exactly its part. | `settle_must_pay_the_winner_in_full`, `settle_must_pay_the_right_address`, `settle_vault_cannot_keep_a_winners_money`, `settle_account_payout_needs_the_account_datum` |
| Open a position the vault has not funded | The position holds exactly `stake + reserve`, and the vault moves exactly the reserve. | `open_position_must_be_funded`, `open_vault_gives_exactly_the_reserve`, `open_counts_the_reserve` |
| Drain the vault through oversized or overpaid trades | Stake limits, the payout band and the exposure cap. | `open_stake_limits`, `open_reserve_above_the_band`, `open_respects_the_exposure_cap` |
| Steal from a trading account with its trading key | `Trade` sums over the whole transaction: tUSD leaves only into positions of the owner that pay back to the same address and datum, and no ADA leaves. | `trading_key_cannot_take_stablecoin`, `trading_key_cannot_take_ada`, `trading_key_cannot_pay_out_elsewhere`, `trading_key_cannot_pay_out_to_another_account_datum`, `trading_key_cannot_manage` |
| Use a trading key after it expired | The validity range must end at or before `session_expiry`. | `expired_trading_key_cannot_trade`, `trading_key_needs_an_end_of_validity` |
| Pass a fake position to the account | Only outputs at the market script that hold one `POS` count, and only the owner's. | `a_position_without_the_market_token_does_not_count`, `a_position_token_elsewhere_does_not_count`, `position_must_be_the_owners` |
| Make an account or the vault costly to spend, with tokens or a script | Their outputs hold the stablecoin and ADA only, and no reference script. | `trading_key_cannot_stuff_the_account`, `trading_key_cannot_attach_a_script`, `vault_holds_no_foreign_token` |
| Mint shares, position or request tokens outside a vault action | Minting requires the vault among the inputs, and every vault action fixes the mint exactly. | `minting_follows_the_vault`, `deposit_mint_matches_the_datum`, `open_mints_one_position_token`, `request_mints_one_marker_and_nothing_else`, `a_deposit_cannot_burn_a_marker` |
| Spend a position or a request on its own, or under another action | It needs the vault in the transaction and its own token burnt. The one way without the vault is `Decide`, in the rows below. | `position_cannot_be_spent_without_the_vault`, `position_cannot_ride_along_a_deposit`, `request_input_cannot_be_spent_without_the_vault`, `request_input_cannot_ride_along_a_deposit`, `vault_refuses_the_decide_redeemer`, `request_input_refuses_the_decide_redeemer` |
| Keep a lost trade's settlement from landing, by spending the vault first, until it can be refunded | A position closes at its signed price without the vault: `Decide` spends nothing anyone else can spend. The result is the one `Settle` gives. | `decide_a_win_pays_the_trader`, `decide_a_loss_leaves_it_all_for_the_vault`, `decide_a_tie_returns_both_sides`, `decide_lower_wins_below_the_strike`, `decide_a_win_into_the_trading_account` |
| Decide with a price the oracle did not sign for that position | The same proof as `Settle`: the oracle key of the Settings, the position's feed, the position's expiry. | `decide_refuses_a_forged_price`, `decide_needs_the_price_of_the_expiry`, `decide_cannot_use_the_price_of_a_later_moment`, `decide_needs_the_price_of_the_feed`, `decide_reads_the_settings`, `decide_checks_the_price_against_the_settings_key` |
| Pay the trader less in a `Decide`, or keep part of what is the vault's | The payout is in full, at the position's payout address, with its datum. The rest of `stake + reserve`, to the unit, stays at the market under the position token. | `decide_must_pay_the_winner_in_full`, `decide_must_pay_the_right_address`, `decide_needs_the_payout_output`, `decide_account_payout_needs_the_account_datum`, `decide_cannot_keep_part_of_a_loss`, `decide_cannot_keep_the_reserve_of_a_tie` |
| Send what a decided position leaves somewhere the vault cannot collect it, or mark it wrongly | It stays at the position's own address, with no staking part, no script and no other token, holding the position token and the datum that names the reserve to release. | `decide_leaves_the_vaults_part_at_the_script`, `decide_leaves_no_staking_part`, `decide_keeps_the_position_token`, `decide_keeps_the_reserve_to_release`, `decide_cannot_leave_an_open_position`, `decide_attaches_no_script`, `decide_holds_no_foreign_token`, `decide_needs_the_output_for_the_vault`, `decide_takes_no_negative_index`, `decide_leaves_an_inline_datum` |
| Serve two positions with one payout, or mix a `Decide` with a vault action | One script input per `Decide`, and nothing minted or burnt. | `decide_one_position_at_a_time`, `decide_does_not_ride_with_the_vault`, `decide_burns_nothing`, `decide_mints_nothing_of_the_market`, `a_position_datum_without_the_token_cannot_be_decided`, `a_trade_does_not_ride_with_a_decided_position` |
| Take what a decided position left, pay it out twice, or refund it | Its only way out is into the vault, with its token burnt: the vault takes all it holds and releases exactly its reserve. It is never decided again and never refunded to the trader. | `settle_takes_in_a_decided_loss`, `settle_takes_in_a_decided_win`, `settle_takes_in_a_decided_tie`, `settle_closes_and_takes_in_together`, `take_in_gives_the_vault_all_of_it`, `take_in_releases_the_reserve`, `take_in_releases_no_more_than_the_reserve`, `take_in_burns_the_token`, `a_decided_position_is_never_refunded`, `refund_takes_in_a_decided_position_as_it_is`, `decided_input_cannot_be_spent_without_the_vault`, `decided_input_cannot_ride_along_a_deposit`, `a_decided_position_cannot_be_decided_again`, `decided_input_takes_only_the_close_redeemer`, `settle_takes_in_before_it_pays`, `a_position_token_under_another_datum_closes_nothing` |
| Pass a look-alike UTxO as the vault | A vault datum without the state token is not the vault, and the token is minted once, with the seed. | `a_vault_datum_without_the_state_token_is_not_the_vault`, `init_needs_the_seed`, `init_mints_nothing_else` |
| Enter the vault just before a gain is booked | Deposits buy at the entry price. | `deposit_cannot_buy_at_the_share_price_while_positions_are_open`, `deposit_cannot_mint_above_the_entry_price` |
| Leave the vault just before a loss is booked, or without notice | A request waits `withdraw_delay_ms` from the end of its validity. It is paid the exit price, never from what is reserved. | `request_cannot_be_due_sooner`, `request_counts_the_delay_from_the_end_of_its_validity`, `pay_not_before_it_is_due`, `pay_cannot_take_from_what_is_set_aside` |
| Open large trades to push someone's exit price down, then pay them out | Above `auto_pay_max_bps` only the request's owner can have it paid. | `only_the_owner_takes_the_exit_price_while_more_is_at_stake` |
| Cancel or redirect someone else's withdrawal | A cancellation needs each owner's signature. A payment goes to the request's own payout, in full. | `cancel_by_a_stranger`, `cancel_needs_every_owner`, `pay_goes_to_the_request_s_payout`, `pay_cannot_short_the_owner` |
| Inflate the share price through a tiny supply | The first deposit is one to one and at least 1,000,000 units, and the supply never drops to dust. | `first_deposit_is_one_to_one`, `pay_cannot_leave_a_dust_supply`, `request_has_a_least_size` |
| Leave open positions in a vault nobody owns | The last shares leave only when nothing is reserved. | `pay_cannot_empty_the_shares_while_positions_are_open` |
| Trap funds with the pause | Only `Open` reads the flag. | `open_is_blocked_while_paused` |
| The oracle goes silent | Anyone refunds after `refund_delay_ms`: stakes to traders, reserves to the vault. | `refund_after_the_delay`, `refund_not_before_the_delay`, `refund_returns_the_stake` |

The off-chain tests mirror the validator's arithmetic and sign with the keys and vectors of the Aiken fixtures, so the two sides cannot drift apart unnoticed. The devnet runs then try refusals on a real ledger: a settlement and a `Decide` at a forged price, a trade while paused, a refund before its delay, a withdrawal paid too early, and a request paid without its owner while a large trade is open. One run replays the attack of the [security review](#security-review): a stranger's deposit takes the vault from under the keeper's settlement, and the position still closes at its price, in a transaction that spends no vault ([`service.integration.test.ts`](off-chain/src/service/service.integration.test.ts)). The service, for its part, refuses a trade signed by any key but the trading key.

### Invariants

The specification states thirteen, and the tests above are written against them ([`spec/tick.md`](spec/tick.md), *Invariants*):

1. **One vault.** Exactly one `VAULT` token exists, always at the market address.
2. **Positions are fully funded** from the moment they open: the vault can never owe more than is already locked.
3. **Reserved is exact**: it equals the sum of the reserves of the positions the vault has not closed or taken in.
4. **Exposure is capped** when a position opens.
5. **Entering and leaving never take from those who stay.**
6. **Liquidity gives notice.**
7. **A due withdrawal can always be paid.**
8. **A request is its owner's.**
9. **A position ends one of three ways**: at the oracle's price at its expiry (through the vault or without it, with the same result), by refund after the delay, or not at all.
10. **A trading key cannot withdraw.**
11. **A pause stops new risk only.**
12. **Nobody can hold up a result.** A position with a signed price closes in a transaction that spends only that position and its submitter's own funds.
13. **The fee is bounded and apart.** Fees grow only when a position opens, by exactly the protocol's part of the stake, and leave only with the treasury's signature, which moves nothing else.

### Known limits

Stated in full in the spec; in short:

- **The oracle is one key.** Its worst case is bounded by what is open, and it is the first thing to replace.
- **The operator is trusted with the parameters**, the oracle key among them, and this instance applies a change with no delay. It sets the protocol's fee, up to the validator's 2%, and names the treasury.
- **The vault pays the fee whatever the outcome.** In an hour the vault loses, the protocol is still paid; the two bounds on the fee keep that small.
- **The gap between the entry and exit price grows with what is open.** At the exposure cap, leaving at once gives up to a quarter to those who stay. A provider can wait for a quieter moment.
- **The quote is a free option for a moment.** Between the quote and the signature a trader can still walk away. The validator bounds it by `max_quote_age_ms`; the service holds a quote a few seconds for the trading key and about twenty for a wallet.
- **One vault UTxO.** Deposits, trades, settlements in a batch and withdrawals are sequential. The service orders them; an independent builder has to retry. Someone who spends the vault on purpose can hold up new trades and withdrawals for as long as they pay for it. No result depends on it: a position closes without the vault.
- **A transaction that pays out stands alone.** A settlement, a refund, a withdrawal payment and a `Decide` refuse a transaction that also spends from another script, so they do not combine with another protocol's step in one transaction.
- **tUSD is a faucet token.** The market is parameterised over its stablecoin.
- **A refund needs no signature, so it rests on time.** A position the oracle has priced has to be closed within `refund_delay_ms`; after that it can be refunded whatever its price was. Closing no longer needs the vault, so nobody else can run that clock down: what is assumed is that the oracle and one keeper are not both away for the whole delay. This is what is left of the finding of the [security review](#security-review) below.
- **Not audited**, and neither is the contracts-library (pre-release). The review below is not an audit.

### Security review

On 12 December 2026 the validators were read line by line at commit [`c1b1c85`](https://github.com/tuantqse90/caoption/commit/c1b1c854a9dce9502a7c1f1fc1638ac3c01e08db) with an AI coding assistant (Claude Code's security review). One pass looked for ways to take or lock funds, to mint without backing, or to act without a required signature. A second, separate pass tried to refute what the first reported. This is a review, not a third-party audit, and nothing was run against a network for it. The 151 Aiken tests passed at that commit.

In scope: [`on-chain/validators/`](on-chain/validators), [`on-chain/lib/tick/`](on-chain/lib/tick) and [`on-chain/lib/protocol_settings.ak`](on-chain/lib/protocol_settings.ak), read against [`spec/tick.md`](spec/tick.md). Off chain, only what a conclusion depended on: where the oracle key signs an `Open`, and how the keeper submits a settlement. The Settings validator of the contracts-library was not reviewed. Line numbers are those of that commit.

**Result.** No way was found to take funds from the vault, a position, a withdrawal request or a trading account, to mint shares or markers without backing, to make one output count twice, or to act without the signature the spec asks for. One finding stood, of medium severity. It has been fixed since, as described under it, and the fixed validators are the ones [deployed](#deployed-on-preprod). The fix was then given to a separate reviewer whose only task was to break it; it found no way through the new path and two gaps of low severity in the older payout rule, both closed the same day ([below](#two-more-of-low-severity-found-while-reviewing-the-fix)).

#### Finding: a lost trade can be refunded when its settlement does not land in time

| | |
|---|---|
| Severity | Medium on this instance, where the stablecoin is a faucet token. With a real one it would be high. |
| Where | `Refund` in [`market.ak`, lines 442 to 464](https://github.com/tuantqse90/caoption/blob/c1b1c854a9dce9502a7c1f1fc1638ac3c01e08db/on-chain/lib/tick/market.ak#L442-L464) |
| Status | Fixed on 12 December: see *How it was closed*. The instance under [Deployed on preprod](#deployed-on-preprod) runs the fixed validators. The one the review read is no longer served. |

`Refund` asks one thing of each position: that the transaction's validity starts at or after `expiry + refund_delay_ms`. It needs no signature, and it cannot tell a position the oracle never priced from one whose settlement has not landed yet. The spec presented the refund as the path for a silent oracle; the validator enforces only the delay.

At the commit reviewed, every close spent the one vault UTxO, and anyone can spend it: a `Deposit` of a couple of base units passes, and so does a `Request` followed by a `Cancel` of one's own shares. A node refuses a transaction that spends an output already spent by a transaction waiting in its mempool.

So a trader whose position lost could keep a small vault transaction of their own ahead of the keeper's `Settle` until the delay had run, and then refund. A win is paid in full; a loss gives the stake back. The delay was 10 minutes. The keeper built on the vault as the indexer last saw it, and offered a refused settlement again for the 5 minutes of its validity instead of rebuilding it, so it got about two attempts in those 10 minutes.

What could be taken was bounded by the exposure cap: the reserves of one round, up to 25% of the vault, or about half of that for certain by taking both sides. The cost was the fees of the vault transactions, estimated at tens of ADA. No attacker was needed either: with the operator service down for the length of the delay, every losing trader had the same refund. The mirror case existed too: anyone could refund a position that won, and the vault kept the reserve. It was not reproduced on a network before the fix: the validator's part was read from the code, the network's part was reasoning.

**How it was closed.** Three changes, made together:

- **On chain: a position closes at its signed price without the vault.** A new redeemer on the position, [`Decide`](#decide-a-result-nobody-can-hold-up), in a transaction that has no other script input: the same price proof as `Settle`, the same result, the trader paid in the same transaction. The vault's part stays at the market under the position token, with a datum of its own (`DecidedState`), and the only thing that can spend it is a `Settle` or a `Refund`, which takes all of it into the vault and releases the reserve. So the one transaction that has to land within the delay now spends nothing an attacker can spend ([`decide` and `close_positions` in `market.ak`](on-chain/lib/tick/market.ak)).
- **Off chain: the keeper does not wait for a settlement that cannot land.** When the vault on chain was made by somebody else's transaction, the service follows that transaction's inputs back to the vault output its own settlement stands on; if they meet, the settlement is given up at once instead of being offered again until its validity ends ([`chain.ts`](off-chain/src/service/chain.ts)). The same when it is the position that is gone: a `Decide` is anyone's to send, so a settlement can find its position already closed. It is dropped as soon as a transaction in a block is seen to have spent the position, and the result is recorded from the oracle's price. That case was found by running the service, not by reading it: the hosted one, restarted with a settlement on its way, went on offering a settlement of a position that was no longer there. Its first fix was wrong in a way only a public network showed, and is told under [Proof on preprod](#proof-on-preprod). Positions whose settlement missed, and any priced position still open 90 seconds after its expiry, are closed with `Decide`, one transaction each. A priced position still open after three minutes is logged as an alert and counted in `GET /v1/health` ([`service.ts`](off-chain/src/service/service.ts)).
- **The parameter and the spec.** `refund_delay_ms` goes from 10 minutes to 6 hours on a public network (`just -f off-chain/Justfile set refundDelayMs <ms>` changes it on a running instance). The assumption the refund rests on is now written down: [`spec/tick.md`](spec/tick.md), invariants 9 and 12 and *Trust and known limits*.

**What is left of it.** The refund still asks for no signature, so it is still a rule about time: a position the oracle priced must be closed within the delay. Nobody else can run that clock down any more, so what remains is an assumption about the operator's own side: the oracle and at least one keeper are not both away for six hours. If they are, the trades that expired in that time are refunded, lost ones included. Spending the vault on purpose still delays what needs the vault (new trades, deposits, withdrawals and the vault's own bookkeeping of decided positions) for as long as someone pays for it; it no longer changes any result.

**How the fix was checked.** The new code was read against the spec the same way, and then by a separate reviewer that was given the code and the spec, not the conclusion, and asked to break it: it tried forged and replayed prices, look-alike UTxOs, index tricks, a `Decide` next to every other action, and stranding or double counting what a decided position leaves, about forty mutations and thirteen adversarial tests of its own, and got through none of them. What it did find is in the next section. The fix has 68 Aiken tests of its own, listed in the [attack table](#attacks-and-the-tests-that-refuse-them). A mutation check removes or weakens each check of `decide`, of the taking in and of the payout rule, 26 in all, one at a time: every mutant fails at least one test (the first run of it let one through, a test that passed for the wrong reason; the test was rewritten). On a devnet, the protocol run decides a win and a loss without the vault, refuses a forged price, and has the vault take both in; and the service run replays the attack, a stranger's deposit landing ahead of the keeper's settlement, and requires that the keeper notices on the chain, does not wait for the settlement's validity to end, closes the position in a transaction with no vault input, and that the vault's books come out exact. In the same run a stranger then closes the player's next position with the oracle's price before the keeper's settlement lands: the keeper has to let go of its settlement at once, record the result, and take in what the stranger's transaction left. On preprod the attack was then played against the deployed instance and its hosted service, with the same end: [the review's attack, replayed](#the-reviews-attack-replayed).

#### Two more, of low severity, found while reviewing the fix

Both are in the rule that says what a payout output is, which the first review had passed. Neither needs `Decide`, but `Decide` made both cheaper to use, because it needs no vault. Both are closed in the validators of 12 December, deployed with the fix above.

| | One payout for two markets | A payout with something added |
|---|---|---|
| Severity | Low | Low |
| What it took | Two instances of the market live on the same stablecoin (every instance on a network shares the faucet token), and the same wallet owed a payout by a position in each | A signed price, which is public from the first transaction that uses it |
| What happened | One transaction closed both positions. Each validator found an output that paid its amount to the right address, and it was the same output. The smaller payout left with whoever built the transaction | Whoever closed a winning position paid into a trading account could add one unit of any token to the payout. The app counts only plain account UTxOs, so the win was missing from the one-tap balance until the owner moved it with a transaction of their own. Nothing was lost on chain |
| How it is closed | A transaction that pays out (`Settle`, `Refund`, `Withdraw`, `Decide`) spends from no script but the market's, so no second validator can be satisfied by the same output | A payout holds the stablecoin and ADA only and carries no reference script, like the account's and the vault's own outputs |

Payouts into a trading account were never shared between instances: the account script is parameterised by its market. The first one was not reachable on the deployed instance as it ran, with one instance open for trades at a time, and would have been the day a second one opened next to it.

The same reviewer listed five weakenings of a check that no test noticed (a `Decide` at the price of a later moment, a decided input ahead of a paying one, a missing or hashed remainder output, a mint of another of the market's tokens, a position token under a foreign datum). Each now has a test, and each is among the 26 mutants above.

#### Checked and found sound

| | What holds | Where |
|---|------------|-------|
| The vault | It is its state token, minted once with the seed, alone, into an empty vault with no staking part. Every vault action fixes the policy's whole mint, so the token is never minted or burnt again and never leaves the script. | `market.ak` 85–125, 184–189, 203, 466 |
| Markers and shares | `POS` is minted only by `Open` and `WDR` only by `Request`, one a transaction, into an output of exact value and datum at the vault's address. A position or a request is spent only with the vault and its marker burnt, and the vault action counts every one. Shares are minted and burnt exactly as the vault's datum says. | `market.ak` 103, 141–158, 226–232, 250–267, 307–312, 351–384, 502 |
| Continuing outputs | The vault output keeps its whole address, holds the state token, the stablecoin and ADA only, no reference script and no less ADA. Each action fixes its next datum. A position holds exactly `stake + reserve`, and the vault moves exactly the reserve. | `market.ak` 184–189, 367–384, 503–505 |
| Double satisfaction | Each paying position and each request takes its own payout output, in input order. A payout is never an output of the market. An account's sums run over the whole transaction, and a `Trade` cannot ride on a settlement, a refund or a withdrawal: it needs a `POS` output, which only `Open` makes. This held within one instance of the market. Across two instances on one stablecoin it did not at that commit: see [the section above](#two-more-of-low-severity-found-while-reviewing-the-fix). | `market.ak` 268, 385, 534–537, 577–595, 634–643; `account.ak` 41–65, 74–97 |
| Settings | Read from the reference input that holds the Settings NFT. Only `current` counts. | `protocol_settings.ak` 23–25 |
| Oracle | The signed message binds a domain tag, the feed with its length, the time and the price, at fixed widths. Every price of a `Settle` is verified against the key in the Settings, and a position takes only the price of its own feed at its own expiry. `Open` needs the oracle's key hash among the signatories, and the service signs only a transaction it built itself: a client adds witnesses, never a body. | `oracle.ak` 16–40; `market.ak` 374, 413–420; `finish` in `service.ts` |
| Time | Bounds must be finite. `Open` and `Request` count from the end of the validity range, `Withdraw` and `Refund` from its start, and a trading key's transaction ends at or before `session_expiry`. | `market.ak` 56–65, 271, 399–403, 450, 579; `account.ak` 92–94 |
| Arithmetic | Deposits buy at the entry value and claims are paid from what is free, both rounded against whoever acts. The first deposit is one to one and at least 1,000,000, and the supply never falls below that except to zero with nothing reserved. Limits, band and cap apply to the values actually locked, and an outcome always splits exactly `stake + reserve`. | `math.ak` 9–72; `market.ak` 229–233, 267, 316, 380–393 |
| Authorisation | `Cancel` needs every owner. Above `auto_pay_max_bps` a request is paid only with its owner's signature. `Manage` needs the account's owner. A trading key moves the account's stablecoin only into a position of the owner that pays back to the same address and datum, and cannot lower the account's ADA. | `market.ak` 292, 580, 626; `account.ak` 30, 69–99, 119–133 |
| Pause, other purposes | Only `Open` reads the pause. Every purpose but spending and minting fails on the three scripts. | `market.ak` 371; `validators/*.ak` |
| Closing without the vault (added with the fix) | A `Decide` runs only on an input that holds a position token under a position datum, alone among the market's inputs, with nothing minted or burnt. The price is verified like a `Settle`'s. The trader's output and the output that keeps the vault's part are checked for address, datum, script and exact value, and can never be the same output: a payout is never at the market. What it leaves is spent only with the vault and its token burnt, counts once, pays nobody, and releases the reserve its datum names, which the validator wrote. A `Trade` cannot ride with it: it needs a position output under a position datum, and a mint. | `decide`, `close_positions` and the spend branch for `DecidedState` in `market.ak`; `account.ak` |

#### Notes below the bar

Not vulnerabilities: what the validators leave to trust or to the service, and small things worth knowing.

- **The Settings key can stop more than trades.** Every action but `Cancel` reads the Settings. A change applied there that does not decode as the parameters would stop settlements, refunds and withdrawals too. The pause cannot trap funds; the key that holds the Settings could.
- **`min_lead_ms` is counted from the quote, not from the block.** The validator alone accepts an `Open` that lands at the instant of its expiry (`market.ak` 399–403). What keeps a late landing away is the service, which stops selling a round 90 seconds before its end. Asking for `expiry - latest >= min_lead_ms` would bind it on chain.
- **`Settle` has no clock of its own.** That nothing settles early, and that a feed has one price at one time, rests on the oracle. Among the prices in the redeemer the first match counts.
- **A price message names no instance.** The same oracle key on two deployments would sign prices valid on both. One key per deployment.
- **An account guards its stablecoin and its ADA, nothing else.** Another token sitting in an account UTxO could leave with a trading-key trade. The app never puts one there.
- **The ADA next to a position or a request goes to whoever closes it.** A payout is checked for its stablecoin, not for its ADA. The same holds for what a decided position leaves: whoever takes it in gets its ADA.
- **A decided position stays in the vault's books until it is taken in.** Its reserve counts against the exposure cap and is left out of the exit price meanwhile. Anyone can take it in, and the keeper does within a minute.
- **A trading key can still lose the account's money by trading**, until it expires. That is what the delegation is.

## contracts-library (beta)

The protocol's parameters live in a **Settings** instance of IOG's [contracts-library](https://github.com/input-output-hk/contracts-library), read by the `market` validator as a reference input: the oracle key, the payout band, stake limits, the vault's exposure cap, timing limits, the notice a withdrawal gives, the protocol's fee and the treasury key that collects it, and `pause_protocol`. A proposed change counts for nothing until it is applied: the validator reads only the `current` value.

```mermaid
flowchart LR
  OP["Operator<br/>the Settings key"]
  SU["Settings UTxO<br/>holds the settings NFT<br/>current: the 15 parameters<br/>next: a proposal, or none"]
  OP -- "1. propose" --> SU
  OP -- "2. apply, after the apply delay" --> SU
  SU -. "payout_min_bps" .-> A1["Deposit"]
  SU -. "withdraw_delay_ms" .-> A2["Request"]
  SU -. "auto_pay_max_bps" .-> A3["Withdraw"]
  SU -. "pause, oracle key, limits,<br/>timing, protocol_fee_bps" .-> A4["Open"]
  SU -. "oracle key" .-> A5["Settle, Decide"]
  SU -. "refund_delay_ms" .-> A6["Refund"]
  SU -. "treasury" .-> A7["Collect"]
```

The Settings UTxO is launched once: a seed UTxO is spent, and the settings NFT is minted and locked with the parameters. A change takes two transactions signed by the Settings key, `propose` and `apply`, with the apply delay between them (none on this instance). Each action reads only the parameters it needs, from the `current` value; `Cancel` reads none.

- On-chain: `input-output-hk/contracts-library-aiken` v0.1.0 (`get_settings_datum`) in [`on-chain/lib/protocol_settings.ak`](on-chain/lib/protocol_settings.ak).
- Off-chain: `@contracts-library/meshjs` 0.2.0 launches Settings and builds the propose and apply transactions, in [`off-chain/src/protocol/settings.ts`](off-chain/src/protocol/settings.ts). The Settings validator ships precompiled in that package, so it is not in `blueprint/plutus.json`.

```bash
just -f off-chain/Justfile pause      # propose pause_protocol = true, then apply it
just -f off-chain/Justfile unpause
just -f off-chain/Justfile set protocolFeeBps 50   # any other parameter, the same way: propose, then apply
```

A pause stops new trades only. Open positions still settle, refunds still work, and liquidity providers and traders can still withdraw, so a pause never traps funds. The library is pre-release and not audited: its behavior and script hashes may change between v0.x versions, so the Aiken and npm packages are pinned and bumped together.

## Proof on preprod

A session on the deployed instance, played through the hosted service's API by a script that only signs (`just -f off-chain/Justfile smoke https://caoption.nerfdev.com 3 wait`), with live prices, on 12 December 2026 from 15:40 UTC:

| Step | Transaction |
|------|-------------|
| Faucet: 1,000 tUSD and test ADA to a new wallet | [`21748d7b…30bb5c`](https://preprod.cardanoscan.io/transaction/21748d7b452677d6c68ad48b725a5d33bea798014cee2efddb1033398b30bb5c) |
| Trading account opened with 100 tUSD and a trading key | [`161aa1c6…7451e3`](https://preprod.cardanoscan.io/transaction/161aa1c679d2bc3401c79b526cd38e90f7e7da0a7e4e6b1bfa6fd555e67451e3) |
| One tap: ADA/USD Higher, 5 tUSD at 0.12585 | [`85cf1d4e…18d4a6`](https://preprod.cardanoscan.io/transaction/85cf1d4e78cafc0ae4e9004b15525dc5261edcdae5407458265a2ff11b18d4a6) |
| One tap: BTC/USD Lower, 5 tUSD at 48,127.99 | [`7193cd29…aea099`](https://preprod.cardanoscan.io/transaction/7193cd29b1ac3e55109f9774c0779f91a6a4ae019c7367ffdffdfb67b2aea099) |
| One tap: ETH/USD Higher, 5 tUSD at 1,472.71 | [`9ea82b3a…74e4a5`](https://preprod.cardanoscan.io/transaction/9ea82b3a13d481d2cbe1388f326064834c24d86acced7f66d9de3f9c5274e4a5) |
| Settlement of all three, ended at 15:45:00 UTC: a tie (stake back), a win (9.50 tUSD), a loss (5 tUSD to the vault) | [`7490182a…8b4647`](https://preprod.cardanoscan.io/transaction/7490182ad6556b1bf44f789ed8e4a8db3a1f1c077d0360ed48b1663c038b4647) |
| Account withdrawn to the wallet: 99.50 tUSD | [`3fd52803…e43ddd`](https://preprod.cardanoscan.io/transaction/3fd5280394e650f31c958dbe5d79c06fecd60f6d7a15d1839672dbc485e43ddd) |
| Liquidity: 200 tUSD into the vault for 199.95 shares | [`9d990fb4…65930d`](https://preprod.cardanoscan.io/transaction/9d990fb4ad3bcd20fa51c3768d608a5c69a458dd1e797ca7cebed2f67565930d) |
| Withdrawal requested for half of the shares, payable from 16:20:57 UTC | [`ec018c8b…815ea2`](https://preprod.cardanoscan.io/transaction/ec018c8b4b8c953f6d533dbcf42380d09995ffcf02d2642e3565585c60815ea2) |
| Request cancelled by its owner: the shares are back | [`c265cfce…da7ce3`](https://preprod.cardanoscan.io/transaction/c265cfceddc6f8123cf0130500e6a7d91df364d69eb4a2baaf9cfa0cffda7ce3) |
| Withdrawal requested for all of the shares, payable from 16:20:59 UTC | [`900cbb2e…53fa9c`](https://preprod.cardanoscan.io/transaction/900cbb2e632e7ef307bade3425a4b1dbf70ac3d5f8c05aacdbd1e8c11e53fa9c) |
| Paid by the keeper: 200.01 tUSD to the wallet, which signed nothing | [`9d6ce8a0…6e240e`](https://preprod.cardanoscan.io/transaction/9d6ce8a0e7a6bfa34655493501e4f0802664be7db04c0828b4219086146e240e) |

The faucet grant, the account funding and the three trades are in one block, that of 15:41:06 UTC: the trades were sent in 11.8 seconds, each built on the unconfirmed outputs of the one before, the first on those of the account funding. Between the two requests the script asked to be paid at once; the service refused (`NOT_DUE`), as the validator would have. The last request was due at 16:20:59 and is paid in the block of 16:21:17.

### The protocol's fee, collected

The keeper collected the protocol's fee for the first time at 16:23 UTC: 1.11 tUSD from the vault to the treasury, in a transaction the treasury's key signed ([`b40ac1f3…c99b79`](https://preprod.cardanoscan.io/transaction/b40ac1f3665b702b4d43b8e83ea3f10e6a8b1fab6c8ee029d69aac41cdc99b79)). Nothing else moves at the market in it.

### The review's attack, replayed

The [finding of the security review](#security-review) was that a trader who lost could keep the keeper's settlement out of the chain, by spending the vault first, until an unsigned refund opened. On this instance a stranger's wallet did that, through the public API and the chain, on 12 December from 16:08 UTC. It is the play of the devnet scenario in [`service.integration.test.ts`](off-chain/src/service/service.integration.test.ts), against the hosted service:

| Step | Transaction |
|------|-------------|
| A trade from a new trading account: ADA/USD Higher, 5 tUSD, ending 16:12:00 UTC | [`95938651…bc6b60`](https://preprod.cardanoscan.io/transaction/95938651f273348f325811bdb6fd30cfc36587d991f725165542c1ba58bc6b60) |
| The attacker's deposit of 1 tUSD into the vault, sent six seconds before the end | [`56a94f4e…11a3b1`](https://preprod.cardanoscan.io/transaction/56a94f4eba633761a8cfae4093fb2b558639dbaa8b4e0794bc86e038d411a3b1) |
| The trade, a loss, closed by `Decide` at the oracle's price: no vault among its inputs | [`ad318d0f…d4171a`](https://preprod.cardanoscan.io/transaction/ad318d0f08086379016b39ef07554b86aea3256a7706c2ff36b6adbb31d4171a) |
| Two other positions of that round, closed the same way: a tie and a loss | [`bad61af3…0550ab`](https://preprod.cardanoscan.io/transaction/bad61af3f8e6f92b5f19d93e73588cfc6fe89084899198da5c6f5fa5690550ab), [`b5ed37ae…9acc7f`](https://preprod.cardanoscan.io/transaction/b5ed37ae1a24a82f6d35326931a4306d781a85e2e1364432c7ce425aa69acc7f) |
| The attacker's second deposit, in the same block as the three closes | [`d61c5414…eb348f`](https://preprod.cardanoscan.io/transaction/d61c541463a43ac8be7d687f320db978c36f9d69b4f02eb242d58d1de4eb348f) |
| What the three left, 26.30 tUSD, taken into the vault by the keeper, and the three position tokens burnt | [`2ebe8ced…acc531`](https://preprod.cardanoscan.io/transaction/2ebe8ced45866bc0621ceb0e026a6d775df00f0f33b8825884e0ba3ac2acc531) |

The keeper's settlement of that round (`5d4be093…`, in no block) stood on the vault output the first deposit spent, and the node refused it. By 16:12:19 the service had found the deposit on chain among the transactions that made the vault, and dropped the settlement; by 16:12:22 it had sent the three `Decide`s. They are in the next block, at 16:13:06. The second deposit is in that block too, and changed nothing: a `Decide` spends nothing a stranger can spend.

### What preprod showed that the devnet had not

Two faults of the service in this instance's first hour. Neither is in the validators, and no funds moved wrongly.

- **Two live transactions given up.** At 15:46:04 UTC the service dropped the cancellation and the second request of the session above, seconds after sending them. Both are in the block of 15:46:26. The check for a position or a request that somebody else has spent believed a listing that did not show an output yet: the provider's listing of an address ran 8 to 15 seconds behind its own index of transactions. The check now asks for a transaction in a block that spent the output (`goneBy` in [`chain.ts`](off-chain/src/service/chain.ts)).
- **One refused transaction held the rest.** From 15:46:53 a node refused a trade (`e44e4828…`, in no block). The service offered it again until its validity ended, two and a half minutes, and built four more trades and a settlement behind it. None reached a block, and no stake left an account. The position that came due meanwhile was closed without the vault as soon as the settlement was given up ([`99814640…2fb891`](https://preprod.cardanoscan.io/transaction/99814640c8ae5274b9eaf8bbab389a6c033769be60bf52d40dd7bd8d1d2fb891)), and taken in ([`49d7fc37…ea976e`](https://preprod.cardanoscan.io/transaction/49d7fc374e8f438a0cd1b7258add81cb02e0f8951cccf2b25c8fd5ded0ea976e)). Why the node refused that trade is not known: the log kept the library's sentence, not the node's. It now keeps the node's own words, and a refused transaction that stands on nothing of the service's own is given up after 45 seconds.

The service was rebuilt with both changes at 16:08 UTC, before the replay above.

### The pause switch

Exercised on the deployed instance through the contracts-library Settings (`just -f off-chain/Justfile pause`, then `unpause`). The instance is unpaused.

| Settings update | Transaction |
|-----------------|-------------|
| Propose `pause_protocol = true` | [`39c778d2…a8f348`](https://preprod.cardanoscan.io/transaction/39c778d2a37d8a051fdaa92ddef314c14856d67b12f823bc2648e131b1a8f348) |
| Apply it: the protocol is paused | [`bc66ee9b…9fddf2`](https://preprod.cardanoscan.io/transaction/bc66ee9b0b4d4e1adfc0a0900d394b20fe4f8092739c3431231772d61c9fddf2) |
| Propose `pause_protocol = false` | [`5b9e4a48…d04977`](https://preprod.cardanoscan.io/transaction/5b9e4a4845266c244497c54718ea3ea55d90b7dc923ca9d90f8aac2060d04977) |
| Apply it: trading is open again | [`73202ba6…4baf7f`](https://preprod.cardanoscan.io/transaction/73202ba6836665429c67081ced3679659a6d38b3e6c02ddb544afe6eff4baf7f) |

### The owner rule, on the instance this one replaced

The same script, on the previous instance earlier that day, showed the keeper holding a payment back: a request due at 10:47:44 UTC ([`6de1a19f…76185d`](https://preprod.cardanoscan.io/transaction/6de1a19f5fe3a459399f2c62da25f63fbdd26da4600d3b2abeaf3a68a276185d)) was paid at 10:50 ([`49d1fa3f…2b645b`](https://preprod.cardanoscan.io/transaction/49d1fa3f858ff567023be4fee29659a52f02ce7de43f00698f46d408b92b645b)). Two opposite trades of 500 tUSD, placed through the hosted app, were open from 10:44 to 10:50: 840 tUSD set aside, more than 1% of the vault, and an exit price of 0.9835 against a share price of 1.0000. The keeper is not allowed to pay anyone out at that price, so it waited, and paid in the transaction after their settlement. A request made in the app that came due in the same minutes shows the other half of the rule: its owner could, and did, take it at once.

| In the app, while those trades were open | Transaction |
|------------------------------------------|-------------|
| Higher, 500 tUSD on BTC/USD, signed by the wallet | [`522a0dab…30ceda`](https://preprod.cardanoscan.io/transaction/522a0dab67cc009fe3b3b89240133a0c51e123836ecf3f319995bb622d30ceda) |
| Lower, 500 tUSD on BTC/USD | [`9d031e96…7ba179`](https://preprod.cardanoscan.io/transaction/9d031e96a81b86f92f50205a3e2ef538b3257b46cf9a00d6c63defe1c97ba179) |
| A due request taken by its owner at the exit price: 98.36 tUSD for 100.02 shares | [`c4fd082c…a0e589`](https://preprod.cardanoscan.io/transaction/c4fd082c49ea2074705a2faa7e3caf288a7861177fb182ccd94683cfa6a0e589) |
| Settlement of the two trades at 10:50:00 UTC | [`e644bfae…591c41`](https://preprod.cardanoscan.io/transaction/e644bfaef374f64ffead98c49cf0658b9ecf135349151244b5002ce21b591c41) |

## Tests

| Where | What | Run |
|-------|------|-----|
| `on-chain/` | 266 Aiken tests of our validators: 175 of the market, 44 of the protocol's fee, 24 of the trading account, 11 of the arithmetic, 7 of the oracle's proof, 5 of the stablecoin. Every action's happy path and the attacks on it, as listed under [Security](#attacks-and-the-tests-that-refuse-them). | `just test-on-chain` |
| `off-chain/` | 162 unit tests: codecs against the on-chain data shapes, the vault arithmetic and its two prices, the protocol's fee and its bounds, the vault's record (APY, the last day, the fee on every stake), what a win pays at each volume, the oracle's signatures against the same vectors the Aiken tests use, price rounding, the price history for the chart, the expiry grid, how long a trade may take to reach a block, when the overlay gives up a transaction that someone else outran, whose position someone else closed, or that the ledger refuses, and when it must not, the rationing of the faucet and of one-tap trades, the API's compression of long answers, names, the feed and the leaderboard, the house bots against a service that checks every signature, what the service answers while it sets up a first instance, and the order its environment files are read in. | `just test-off-chain` |
| `frontend/` | 158 unit tests: money and expiry maths, keys and addresses, candles and the chart's indicators, the built-in simulation, the store's trade and vault flows, what a win pays and the rate promised on the ticket, the protocol's fee and its collection in the simulation, signed profiles, the feed and the leaderboard, the HTTP client, and waiting for a service that is still setting up. | `just test-frontend` |
| devnet | Three end-to-end runs on a throwaway Yaci DevKit chain. The **protocol**: deploy, liquidity, three chained one-tap trades, batch settlement (win, loss, tie), positions closed without the vault and taken in by it afterwards, pause and unpause, refund, and leaving the vault: a request, a payment the validator refuses as too early, a cancellation, a request that nobody but its owner can have paid while a large trade is open, and a last request paid after the notice; and at the end the protocol's fee: turned on through Settings, set aside when a position opens, refused to anyone but the treasury key, and collected by it. The **service**, driven over HTTP as the app drives it: faucet, account, six one-tap trades, a rebuild after the vault moved, a forged signature, settlement by the keeper, the win rate stepping up with the stakes that landed and a trade refused because its page showed a rate the market no longer pays, a wallet-signed trade, liquidity in from the wallet and from the trading account, a withdrawal request, its cancellation, and a second one the keeper pays by itself, the protocol's fees counted apart from the vault's value and taken out by the keeper; then the feed and the leaderboard of all that, a name taken with the trading key and the forged, stale and repeated changes that are refused, and two house bots and a liquidity bot funding themselves, trading and being settled. The **attack of the security review**: a stranger's deposit takes the vault from under the keeper's settlement, and the keeper closes the position at its price in a transaction that spends no vault; then a stranger closes a second position with the oracle's price before the keeper does, and the keeper drops its own settlement, records the result and takes in what was left. | `just test-integration` |

`just test` runs all of them; the devnet part takes a few minutes.

## Repository

```
caoption/
├── Justfile        build, test, clean, frontend
├── .env.example    what you provide: a preprod provider key, copied to .env.local
├── on-chain/       Aiken: validators/ (thin wrappers), lib/tick/ (rules and tests)
├── off-chain/      MeshJS: src/protocol/ (library), src/service/ + src/oracle/ (operator service)
├── frontend/       Vite + React: the CAOPTION web app
├── devnet/         Yaci DevKit: local chain and the end-to-end test runner
├── blueprint/      plutus.json, written by the on-chain build
├── spec/           tick.md: the protocol specification
├── docs/           init-prompt.md: the build brief (architecture, HTTP API contract); vault-prompt.md: the vault as a business; pitch/: the source of pitch.pdf
├── deploy/         how the hosted instance runs: container, reverse-proxy block
├── pitch.pdf       the pitch, eight pages
└── AGENTS.md       guidance for AI coding agents (CLAUDE.md imports it)
```

| Component | Size |
|-----------|------|
| `on-chain/` | About 1,600 lines of validators and rules, and 3,600 of tests and fixtures. |
| `off-chain/` | About 12,300 lines of TypeScript, 4,000 of them tests. |
| `frontend/` | About 12,900 lines of TypeScript and 3,000 of CSS, 2,700 of them tests. |

The folders cardano-init generated (`on-chain/`, `off-chain/`, `devnet/`, `blueprint/`, `spec/`) are where it put them. Three were added: `frontend/`, a component like the others with its own `Justfile` (`build`, `test`, `clean`, `dev`); `docs/`, the build briefs, the screenshots and the source of the pitch; and `deploy/`, how the hosted instance runs. The last two are not needed to build, test or run the project.

`tick` in the code (`lib/tick/`, the `Tick` class) and in on-chain names (the `TICK-LP` token, the `TICK` prefix of an oracle message) is the project's working name. The deployed validators carry it, so it stays there.

The active network is `CARDANO_NETWORK` in [`.env`](.env) (preprod). Connection details in that file are written by the component that provides them and are blank otherwise. What you provide yourself, a provider key, goes in `.env.local`, made from [`.env.example`](.env.example) and never committed.

## Credits and pre-existing code

- The first commit is the project generated by [cardano-init](https://github.com/input-output-hk/cardano-init) v0.6.1 with `cardano-init -n caoption --contracts-library -d yaci`: the component layout, the Justfiles, the devnet runner (`devnet/`), `AGENTS.md`, and a worked example (a gift-card validator with its off-chain code, tests and spec). The example has been replaced by this protocol. What remains of the scaffold: the layout and Justfile structure, `devnet/` (two comments aside), `off-chain/scripts/bundle-blueprint.mjs`, and the parts of `off-chain/src/node.ts` and `off-chain/src/protocol/settings.ts` that load the environment and wrap the Settings package.
- [contracts-library](https://github.com/input-output-hk/contracts-library) by IOG provides the Settings protocol, on-chain and off-chain.
- Libraries: [Aiken stdlib](https://github.com/aiken-lang/stdlib), [MeshJS](https://meshjs.dev), [Yaci DevKit](https://devkit.yaci.xyz), [noble-curves and noble-hashes](https://paulmillr.com/noble/) (Ed25519, BLAKE2b), React, Vite, Vitest, and the Roboto typeface.
- Prices on public networks are read from Binance's public market-data API.
- The Bitcoin, Ethereum, Cardano and Solana logos in the app are drawn from the paths of [cryptocurrency-icons](https://github.com/spothq/cryptocurrency-icons) (CC0 1.0); the marks themselves belong to their projects.

Everything else (the validators and their tests, the off-chain library and operator service, the web app, the spec) is new work for this hackathon, written with the help of an AI coding assistant.

## Status

Working end to end on a local devnet and on preprod. The instance above, deployed on 12 December 2026, was run through the service's API (the session above, the first collection of the protocol's fee, the replay of the review's attack) and through the hosted app, with a wallet made in the browser: the faucet, one tap, a deposit into the trading account, trades and their settlement, opened at 90, 91 and 92% as the market's volume grew, liquidity into the vault from the wallet and from the trading account at the entry price, and a withdrawal request. The withdrawal of the trading account, the cancellation of a request and the keeper's payment of a due one were run on this instance through the API; in the app they were run on the instance it replaced.

The feed, the leaderboard and the house bots were watched in the hosted app on 12 December, on the previous instance and again on this one. On this one the eight bots were seen trading and being settled, and the liquidity bot adding to the vault, in the live column and on the leaderboard next to people's trades. On the previous one the bots funded themselves and opened their trading accounts under watch, a name was taken with the wallet kept in the browser, a person's trade arrived on another page's event stream as it was sent, and the keeper paid a withdrawal by itself while the bots were trading; those were not repeated on the present instance.

The first-run path (a fresh copy of this repository holding nothing but a provider key, which deploys an instance of its own) was run end to end on preprod before the vault's withdrawal rules changed. Since then the same deployment code has launched the instance above. On 12 December a fresh copy holding only a provider key was started again on preprod, as far as the wait for test ADA: it made its keys, and the app opened at once on the page that shows the address to fund. The deployment that follows was not repeated on preprod from that copy; on a local devnet it was followed from the same page, step by step, until the app took over.

Not done or not verified:

- The **CIP-30** path (connect, `getUtxos`, `signTx`) was run in the app on preprod with a headless wallet standing in for the extension. It has not been tried with a real Lace, Eternl or Vespr extension.
- Why a preprod node refused one trade on 12 December at 15:46:53 UTC is not known. What the service did wrong around it was fixed the same hour: see [What preprod showed that the devnet had not](#what-preprod-showed-that-the-devnet-had-not).
- Not audited, and not meant for real value: the stablecoin is a faucet token, the oracle is one key, and the operator service is a single process that keeps only its trade history and the vault's share price record between runs.
