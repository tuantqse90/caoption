# CAOPTION: init prompt

This is the build brief for the project. Hand it, together with `AGENTS.md`, to
whoever (person or coding agent) builds or extends the system. It states what
the product is, how it is split, the contracts between the parts, and what
"done" means. The protocol rules themselves are specified in
[`spec/tick.md`](../spec/tick.md); when the two disagree, the spec wins and this
file is corrected.

## 1. Product

CAOPTION is short-term **Higher/Lower** options on Cardano. A trader picks a market
(ADA/USD, BTC/USD, ETH/USD, SOL/USD), a stake in **tUSD** and an expiry 3, 5 or
15 minutes away, then taps Higher or Lower. A **liquidity vault** is the
counterparty: it locks the possible winnings next to the stake when the trade
opens, and the trade settles itself at expiry from a signed price.

The experience has to feel like a centralised app while every trade is a real
transaction:

1. **One tap.** The trader signs once to move funds into a trading account and
   to name a trading key that lives in the browser. After that a tap places a
   trade with no wallet popup. The trading key can place trades with the
   account's funds until it expires. It can never withdraw.
2. **Price locked at the tap.** The entry price is the price at the moment of
   the tap, not the price when the block lands. The oracle co-signs the
   transaction at that moment and the operator submits it at once, so neither
   side can wait and see.
3. **Optimistic UI.** The trade line is drawn immediately as "Confirming" and
   turns "On chain" when the transaction is in a block (about 20 s on public
   networks, at times a minute or two). A trade that cannot land is removed
   and the stake is untouched.
4. **Tap again.** Trades can follow each other without waiting for a block:
   each transaction spends the outputs of the previous unconfirmed one.

Target network: **Preprod**. Local development and the end-to-end tests run on
a Yaci DevKit devnet.

## 2. Hard constraints

- Keep the cardano-init interface contract in `AGENTS.md`: components meet only
  through `blueprint/plutus.json` and the root `.env`; every component has
  `build`, `test`, `clean`; long-running modes are per component.
- Replace the gift-card worked example. Do not grow around it.
- Use the contracts-library Settings instance for protocol parameters and the
  pause switch, read on-chain as a reference input, changed off-chain through
  `@contracts-library/meshjs` (propose, wait, apply).
- `just build` and `just test` pass from a clean checkout, including the devnet
  end-to-end test.
- Validators have their own tests, positive and negative.
- No secret is committed. Secrets live in `off-chain/.env.local`.
- Pin `@meshsdk/core` exactly; bump `contracts-library-aiken` and
  `@contracts-library/meshjs` together.

## 3. System overview

```
                       ┌──────────────────────── browser ────────────────────────┐
                       │  frontend/  (Vite + React)                              │
                       │  wallet: CIP-30 (Lace, Eternl, Vespr) or in-browser key │
                       │  trading key: Ed25519 in localStorage, signs tx hashes  │
                       └───────────────┬───────────────────────▲─────────────────┘
                              HTTP JSON │                       │ SSE (prices, positions)
                       ┌───────────────▼───────────────────────┴─────────────────┐
                       │  off-chain/  operator service  (Node, MeshJS)           │
                       │  api      builds transactions, collects signatures      │
                       │  oracle   price feed (exchange or simulated), signer    │
                       │  chain    pending-transaction overlay (tx chaining)     │
                       │  keeper   settles expired positions, refunds stale ones │
                       │  sdk      Tick class: every transaction of the protocol │
                       └───────────────┬─────────────────────────────────────────┘
                 blueprint/plutus.json  │  root .env (INDEXER_URL …, API_URL)
                       ┌───────────────▼─────────────────────────────────────────┐
                       │  on-chain/  (Aiken, Plutus V3)                          │
                       │  tusd     faucet minting policy of the test stablecoin  │
                       │  market   vault + positions + LP shares (one script)    │
                       │  account  trading account with a session key           │
                       │  Settings (contracts-library, precompiled): parameters  │
                       └─────────────────────────────────────────────────────────┘
```

The browser is a thin client. It never builds a transaction: it asks the
operator service for one, signs its hash, and sends the signature back. What a
compromised operator service could do with a signature is bounded by the
validators, not by the browser (section 5.4).

## 4. On-chain design

Three validators in `on-chain/validators/`, shared types and maths in
`on-chain/lib/tick/`. Amounts are integers: tUSD has 6 decimals, prices are
scaled by 10^8, times are POSIX milliseconds.

### 4.1 `tusd` (mint)

Test stablecoin. Anyone may mint up to a fixed amount per transaction; burning
is free. Parameter: asset name.

### 4.2 `market` (mint + spend, one script hash)

One script plays four roles so that nothing depends on another script's hash:
the vault UTxO, the position UTxOs, the LP share policy and the position token
policy all share it.

Parameters: `seed: OutputReference`, `stable_policy`, `stable_name`,
`settings_policy`, `settings_token_name`.

Tokens under the script's policy:

| Name | Role |
|------|------|
| `VAULT` | State token. Minted once (the seed is spent). Marks the one vault UTxO. |
| `TICK-LP` | LP shares. Minted on deposit, burnt when a withdrawal is paid. |
| `POS` | Position marker. One per open position, minted when it opens, burnt when it closes. |
| `WDR` | Withdrawal request marker. One per request, minted when shares are locked, burnt when the request is paid or cancelled. |

Datums:

```
Vault      { shares: Int, reserved: Int }
Position   { owner, payout: { address, datum: Option<Data> }, feed, side,
             strike, opened_at, expiry, stake, reserve }
Withdrawal { owner, payout: { address, datum: Option<Data> }, shares, claimable_at }
```

`liquid` is the tUSD in the vault UTxO; `reserved` is the sum of the reserves
the vault has locked in open positions; `NAV = liquid + reserved`.

Liquidity enters at once and leaves with notice, at two prices that keep both
fair to the providers who stay. The business reasoning, the rules and the
limits are a brief of their own: [`vault-prompt.md`](vault-prompt.md).

Vault actions (redeemer of the vault input; every action re-creates the vault
with the state token, an exact tUSD amount and an exact mint):

| Action | Rule |
|--------|------|
| `Deposit` | Add `a` tUSD, mint `s` shares at the entry price: `s * ask <= a * shares`, where `ask = NAV + ceil(reserved * 10,000 / payout_min_bps)` counts every open position as won by the vault (first deposit: `s = a`). |
| `Request` | Lock `s` shares and one `WDR` in a UTxO at the market address, payable from `claimable_at >= end of validity + withdraw_delay_ms`. The vault does not change. |
| `Withdraw` | Pay a batch of requests that are due: each gets `floor(s * liquid / shares)`, the exit price, never from `reserved`; their shares and markers are burnt. Without the owner's signature only while at most `auto_pay_max_bps` of the vault is reserved. |
| `Cancel` | Signed by the request's owner: the marker is burnt, the shares go back. The vault does not change. |
| `Open` | Create one position holding `stake + reserve` tUSD and one `POS`. Settings not paused, oracle key signed the transaction, `reserve` within the payout band of the stake, stake within limits, total exposure within the cap, quote fresh, expiry in range. |
| `Collect` | Signed by the Settings' `treasury`: take some of `fees` out of the vault. The vault's own tUSD, `shares` and `reserved` do not change, and nothing is minted. `Open` is the only action that adds to `fees`: exactly `floor(stake * protocol_fee_bps / 10,000)`, out of the vault's own tUSD. |
| `Settle` | Close a batch of positions against oracle-signed prices at their expiry. Winner gets `stake + reserve`, the vault gets it on a loss, a tie returns each side its own. |
| `Refund` | After `expiry + refund_delay` with no price: each side gets its own back. Anyone may do it. |

A position input, and likewise a request input, only checks that the vault is
spent in the same transaction; the vault validates the whole batch once. The
exception, added after the security review, is the position redeemer `Decide`:
one position closed at its oracle-signed price in a transaction without the
vault. The trader is paid as `Settle` would pay, and the vault's part stays at
the market under the `POS` token with a `DecidedState` datum until a `Settle`
or a `Refund` takes it in. It exists so that nobody can hold up a result by
spending the vault first (`spec/tick.md`, *`Decide`*). Payout outputs are matched to
position inputs one to one, in order, so one output cannot satisfy two
positions.

Settlement is permissionless: anyone holding the signed price can settle. The
signed message is `"TICK" ‖ len(feed) ‖ feed ‖ time (8 bytes) ‖ price (8 bytes)`,
verified with `verify_ed25519_signature` against the oracle key in Settings.
The oracle interface is one module (`lib/tick/oracle.ak`), so another price
proof (a signed pull-oracle update, for example) can replace it without touching the market rules.

### 4.3 `account` (spend)

Parameters: `market_hash`, `stable_policy`, `stable_name`.
Datum: `{ owner, session, session_expiry }`. A trader's balance is the set of
UTxOs at the account address that carry their datum; settlement pays wins into
a new UTxO with the same datum, so it never contends with the trader's taps.

| Redeemer | Rule |
|----------|------|
| `Manage` | Signed by `owner`. Anything goes. |
| `Trade` | Signed by `session` before `session_expiry` (or by `owner`). Summed over the inputs and outputs that carry this datum: the tUSD that leaves equals the stakes of genuine positions that pay back to this same account, and no ADA leaves. |

### 4.4 Settings

`ProtocolSettings { params }` in the contracts-library Settings UTxO, where
`params` holds: `pause_protocol`, `oracle` (verification key),
`payout_min_bps`, `payout_max_bps`, `min_stake`, `max_stake`,
`max_exposure_bps`, `min_lead_ms`, `max_duration_ms`, `max_quote_age_ms`,
`refund_delay_ms`, `withdraw_delay_ms`, `auto_pay_max_bps`,
`protocol_fee_bps` (the protocol's part of every stake, at most 200) and
`treasury` (the key that collects it). Pausing blocks
`Open` only: deposits, withdrawals, settlement and refunds always work, so
funds can always leave.

### 4.5 Invariants to test

- The vault's tUSD only changes by the exact amount each action allows.
- Shares are never minted above, or redeemed above, their NAV value.
- `reserved` equals the sum of `reserve` over open positions.
- Every position UTxO with a `POS` token was validated when it opened, and can
  only be consumed by `Settle`, `Refund` or `Decide`. What a `Decide` leaves
  holds the `POS` too, and can only go into the vault.
- A winning or refunded position always pays its `payout` target in full.
- A payout holds only tUSD and ADA and no reference script, and a transaction
  that pays out spends from no script but the market's, so one output never
  satisfies two validators.
- A session key cannot move funds anywhere except into positions that pay back
  to the same account.
- A paused protocol opens no position and blocks nothing else.

## 5. Off-chain design (`off-chain/`, TypeScript, MeshJS)

### 5.1 Modules

| Module | Responsibility |
|--------|----------------|
| `src/blueprint.generated.ts` | Blueprint inlined at build time (generated, may be the null placeholder). |
| `src/protocol/scripts.ts` | Apply parameters, script hashes, addresses, asset units. |
| `src/protocol/codec.ts` | Datums and redeemers to and from Plutus data. |
| `src/protocol/math.ts` | Share pricing, reserve, exposure, outcome: the same formulas as on-chain. |
| `src/protocol/tick.ts` | `Tick`: one method per transaction, each returning an unsigned `BuiltTx`. |
| `src/protocol/settings.ts` | Settings launch, propose, apply, decode. |
| `src/oracle/` | `PriceSource` (Binance spot, simulated), price history, message signing. |
| `src/service/chain.ts` | Pending overlay: spent and created outputs of unconfirmed transactions. |
| `src/service/service.ts` | Quotes, drafts, signatures, the faucet, and the keeper (settle in batches, close without the vault what a batch missed, refund, pay the withdrawal requests that are due). |
| `src/service/performance.ts` | The vault's record: share price samples, the yearly figure, the last day of trades. |
| `src/service/social.ts` | Names and pictures, the feed of what everybody does, and the leaderboard (24 hours, 7 days, all time). |
| `src/service/payout.ts` | What a win pays, by a market's volume: 90% while it is quiet, a point more for every fifth of `PAYOUT_FULL_VOLUME` staked on it in the last hour, 95% from there on. The service's quote, inside the band the validator holds. |
| `src/service/bots.ts` | The house bots, off unless asked for (`BOTS`): demo traders with their own keys that trade through the same calls as the web app, and a liquidity bot. Marked as bots wherever they show. |
| `src/service/api.ts` | HTTP + SSE server. |
| `src/service/run.ts` | Start-up: connect, deploy on a devnet, publish `API_URL`. |
| `src/node.ts`, `src/cli.ts` | Environment, deployment file, commands. |

`src/protocol/**` and `src/oracle/sign.ts` have no Node-only imports.

### 5.2 Transactions

`initMarket`, `faucet`, `vaultDeposit`, `vaultRequest`, `vaultClaim` (batch),
`vaultCancel`, `accountFund`,
`accountWithdraw`, `open` (from a wallet or from an account), `settle` (batch),
`refund` (batch), `deployReferenceScripts`. Scripts are attached through
reference scripts once deployed, inline before that.

### 5.3 Transaction chaining

All trades and settlements spend the single vault UTxO, so the service
sequences them. It keeps the transactions it has submitted and that are not yet
confirmed, and builds the next one on top: the vault output, the account
outputs and the operator's change of pending transactions are spendable at
once (`after` in Mesh's build options). A pending transaction that passes its
validity end without landing is dropped together with everything built on it,
and the affected trades are reported as not placed.

Blocks come about 20 s apart but unevenly (one wait in a hundred is over
100 s), so lifetimes are long on a public network: five minutes for a
settlement, a faucet payment or a wallet's transaction, and for a trade as long
as its quote may live (`max_quote_age_ms` less 5 s, and never past its round).
Buying into a round closes 90 s before it ends (120 s for the 15 minute one),
which is the least a trade ever has to reach a block. The API's state name for
a trade that waits is still `sending`.

### 5.4 Trust and signing

| Key | Held by | Can do |
|-----|---------|--------|
| Owner key | The trader's wallet | Everything with the trader's funds. |
| Trading key | The browser (localStorage) | Open positions from the account that pay back to it, until it expires. |
| Oracle key | Operator service | Attest entry prices (co-sign `Open`), sign expiry prices. |
| Operator wallet | Operator service | Pays fees and collateral for one-tap trades and settlements. Holds no user funds. |
| Settings key | Operator (admin) | Propose and apply parameter changes, after the apply delay. |

The oracle is trusted for prices; nothing else is. If the oracle disappears,
`Refund` returns every stake and reserve after the delay. The refund asks for
no signature, so the delay is also the time the oracle and the keeper have to
close a priced position: hours, not minutes.

### 5.5 HTTP API (`API_URL`, default `http://127.0.0.1:8787`)

All bodies are JSON. Amounts are decimal strings in base units (tUSD 6
decimals, lovelace). Prices are numbers (USD). Times are POSIX milliseconds.
Errors: HTTP 4xx/5xx with `{ "error": { "code": string, "message": string } }`.

```
GET  /v1/health            -> { ok: true, network, tip: { slot, time } }
                              + settlement: { due, late, oldestMs }: priced positions the
                              keeper has still to close; late > 0 means settlements do not land
                           // Before an instance exists (a first run: the operator wallet
                           // waits for funds, then the deployment takes minutes) the
                           // service already answers here, and 503 SETTING_UP elsewhere:
                           -> { ok: false, network, setup: {
                                phase: "funding" | "deploying",
                                address: string,            // the operator wallet
                                needed: string, held: string, // lovelace
                                faucet: string | null,      // null on a devnet
                                log: string[],              // the steps the deployment has finished
                                doing: string } }           // what the service is doing now

GET  /v1/config            -> {
  network: "devnet" | "preprod" | "preview" | "mainnet",
  explorer: string | null,            // tx URL prefix, null on devnet
  priceSource: string,                // shown in the UI, e.g. "Binance spot", "Simulated"
  oracle: string,                     // the oracle's public key
  tusd:    { unit, policyId, assetName, decimals: 6 },
  market:  { address, scriptHash, vaultUnit, shareUnit, positionUnit },
  account: { address, scriptHash },
  settings:{ address, policyId, paused: boolean },
  params:  { payoutMinBps, payoutMaxBps, minStake, maxStake, maxExposureBps,
             minLeadMs, maxDurationMs, maxQuoteAgeMs, refundDelayMs,
             withdrawDelayMs, autoPayMaxBps,
             protocolFeeBps,          // the protocol's part of every stake; the vault pays it
             treasury },              // payment key hash that may collect it
  withdrawWaitMs: number,             // from asking to leave the vault to being paid, at most
  feeds:   [{ id: "ADA/USD", name, group: "Crypto", decimals,
              payoutBps,              // what a win adds to the stake right now
              volume,                 // the stakes that landed on this market in the last hour
              next: { payoutBps, volume } | null }],   // the next step up and the volume it takes
  payout:  { quietBps, busyBps, stepBps, fullVolume, windowMs },   // how payoutBps follows volume
  durations: [{ seconds: 180, cutoff: 90 }, { seconds: 300, cutoff: 90 }, { seconds: 900, cutoff: 120 }],
  quoteHoldMs: number,                // how long a wallet-signed quote is held
  faucet:  { tusd: string, ada: string | null },
  blockTimeMs: number,                // expected time to a block, for the UI
  avatars: string[]                   // the pictures a profile may take
}

GET  /v1/stream?owner=<keyHash>       (text/event-stream)
  event: price     data: { feed, price, t }
  event: position  data: Position      // every state change of the owner's positions
  event: balance   data: Balance       // after any change of the owner's funds
  event: vault     data: Vault         // the listener's own when it holds shares or
                                       //   requests (address set), else the shared one
  event: withdrawal data: { id, shares, amount, txHash }   // the owner's request was paid
  event: feed      data: FeedEvent     // to everybody: a trade was sent or ended,
                                       //   liquidity went into the vault
  event: profile   data: Profile       // to everybody: somebody took a name
  event: payout    data: { feed, payoutBps, volume, next }   // to everybody: a market pays more
                                       //   or less, or its volume changed

GET  /v1/prices?feed=<id>&seconds=<n> -> { feed, points: [[t, price], ...] }
  // n up to 21,600: the six hours the chart can be dragged back through

GET  /v1/balance?owner=<keyHash>&address=<addr> -> Balance
  Balance = {
    wallet:  { tusd, lovelace } | null,      // of `address`, when given
    account: { tusd, lovelace, utxos: number,
               session: { keyHash, expiry } | null },
    shares:  string                          // LP shares held by `address`
  }

GET  /v1/positions?owner=<keyHash>    -> { open: Position[], closed: Position[] }
  Position = {
    id: string,                 // opaque and stable for the life of the position
    owner, feed, side: "higher" | "lower",
    stake, reserve, payout,     // payout = stake + reserve
    strike: number, openedAt, expiry,
    state: "sending" | "open" | "settling" | "won" | "lost" | "tie" | "refunded" | "failed",
    openTx, closeTx: string | null,
    closePrice: number | null,
    oneTap: boolean
  }

GET  /v1/vault?address=<addr>         -> Vault
  Vault = { address: string | null,   // whose share this is
            liquid, reserved, nav, shares,
            sharePrice: number,        // nav / shares: reported, nothing is paid at it
            entryPrice: number,        // what a deposit pays per share
            exitPrice: number,         // what a withdrawal is paid per share
            autoPay: boolean,          // a due request is paid without its owner right now
            fees,                      // the protocol's fees waiting in the vault: not the
                                       //   providers', and in none of the figures above
            feesCollected,             // what this service took out for the treasury so far
            protocolFeeBps: number,
            openPositions: number, exposureBps: number,
            performance: { since, sharePriceThen, change, apy: number | null } | null,
            day: { trades: number, staked, kept, paid,      // trades ended in the last 24 h
                   fees,                                    //   the protocol's fee on their stakes
                   bots: number },                          //   how many of them the house bots placed
            yourShares: string, yourValue: string,          // at the exit price
            requests: [{ id, shares, value, claimableAt, state: "waiting" | "due" }] }

POST /v1/faucet   { address }         -> { txHash, tusd, ada }
  Operator-paid: mints test tUSD to the address and, where configured, sends
  test ADA for fees.

Wallet-signed transactions (owner actions and trades without one tap):

POST /v1/tx/build {
  action: "account.fund" | "account.withdraw" | "vault.deposit" | "vault.withdraw"
        | "vault.cancel" | "vault.claim" | "trade",
  params: { ... },                    // per action, below
  wallet: { changeAddress, utxos?: string[] }   // CIP-30 shapes (hex); without utxos
                                                //   the service reads the address itself
}                                     -> { id, tx, txHash, expiresAt, summary }
POST /v1/tx/submit { id, witnessSet?: string, signatures?: [{ vkey, signature }] }
                                      -> { txHash, position?: Position }

  account.fund     { amount, session: { keyHash, expiry } }
  account.withdraw { amount }                      // "all" allowed
  vault.deposit    { amount, fromAccount? }        // fromAccount of amount comes out of the
                                                   // trading account, the rest from the wallet
  vault.withdraw   { shares }                      // a withdrawal request: paid by the keeper
                                                   // from summary.claimableAt on
  vault.cancel     { request }                     // a request's id: the shares come back
  vault.claim      { request }                     // paid now, signed by its owner;
                                                   // 409 NOT_DUE before its time
  trade            { feed, side, stake, duration } // price locked at build, held quoteHoldMs

One-tap trades (signed by the trading key, no wallet):

POST /v1/trade      { owner, feed, side, stake, duration, minPayoutBps? }
                                      -> { id, txHash, position: Position }   // state "sending"
  // minPayoutBps: the rate the page showed. 409 PAYOUT_MOVED when the market pays
  // less now, and nothing is built. The `trade` action of /v1/tx/build takes it too.
POST /v1/trade/sign { id, vkey, signature }       // Ed25519 signature of the 32 bytes of txHash
                                      -> { position: Position }

Everybody else: names, the feed, the leaderboard.

GET  /v1/social?owner=<keyHash>       -> {
  feed:    FeedEvent[],               // the last 40, newest first, under each player's current name
  leaders: { day: LeaderRow[], week: LeaderRow[], all: LeaderRow[] },   // 20 each, by profit
  you:     (Profile & { rows: { day, week, all: LeaderRow | null } }) | null,   // with `owner`
  online:  number,                    // streams open right now
  players: number,                    // everybody with a finished trade
  bots:    number                     // how many house bots this service runs
}
  Player    = { owner, name, avatar, bot: boolean }
  Profile   = Player & { custom: boolean }          // false: the name made from the key
  FeedEvent = Player & { id, t, kind: "open" | "won" | "lost" | "tie" | "deposit",
                         feed: string | null, side: "higher" | "lower" | null,
                         stake: string | null,
                         amount: string | null,     // won: what the vault added; deposit: how much
                         txHash: string | null }
  LeaderRow = Player & { rank, trades, wins, staked, pnl, streak }
              // pnl: what the vault added to winning trades, less the stakes of losing ones

POST /v1/profile  { owner, name, avatar, issuedAt, vkey, signature }   -> { profile: Profile }
  The signature is Ed25519 over the UTF-8 bytes of
    "CAOPTION profile\n<owner>\n<issuedAt>\n<avatar>\n<name>"
  by the owner's payment key, or by the trading key its account names now.
  `issuedAt` is within ten minutes of the service's clock (else 400 STALE) and
  later than the owner's last change (else 409 STALE), so a signed change
  cannot be sent twice. 400 BAD_SIGNATURE, 403 NOT_YOURS, 400 BAD_NAME (2 to
  20 letters, digits, spaces, dots, dashes, underscores; not a bot's name),
  400 BAD_AVATAR, 429 SLOW_DOWN (six changes an hour).
```

`owner` is a payment key hash (28 bytes hex). A CIP-30 wallet signs with
`signTx(tx, true)` and sends the witness set; the in-browser wallet and the
trading key sign the transaction hash and send `{ vkey, signature }`.

Two answers of the signing calls (`/v1/tx/submit`, `/v1/trade/sign`) are part
of the flow and not failures to show:

- **409 `REBUILD`**: an input of the draft was spent since it was built (the
  vault moved, usually). The body carries the same draft rebuilt on the new
  state, `{ error: { code: "REBUILD" }, draft: { id, tx, txHash, expiresAt } }`.
  The price, the expiry and the position id are unchanged. The client signs
  the new hash and calls again; the trading key does it silently.
- **410 `QUOTE_EXPIRED`**: the draft was held too long. The client asks for a
  new quote.

### 5.6 Oracle

`PriceSource` has two implementations: `binance` (the mid price of Binance
spot's public book ticker, no key) and `sim` (a seeded random walk, for a
devnet without internet and for tests). `PRICE_SOURCE` picks one; by default a
public network uses `binance` and a devnet uses it when it can be reached. The
service keeps a per-second history so it can sign the price at any expiry in
the last hours, and after a restart `binance` looks the price up in the
exchange's one-second candles.

For the chart the service serves six hours of prices. One that has just
started reads them from the same one-second candles (`PriceSource.series`).
That history is kept apart and never settles a trade.

Pyth's Hermes endpoints were the first choice and now answer 401 without an
API key, so they are not used. The price proof on chain is the oracle key's
signature either way.

### 5.7 Environment

Root `.env` (committed, the seam): `CARDANO_NETWORK`, `INDEXER_URL`,
`YACI_ADMIN_URL` (devnet), and `API_URL`/`API_PORT`, written by the operator
service's `dev` and cleared by its `clean`.

`off-chain/.env.local` (never committed): `MNEMONIC` (operator wallet),
`ORACLE_KEY` (32 bytes hex), and one provider key: `BLOCKFROST_PROJECT_ID` or
`DEMETER_API_KEY`. The provider key may instead sit in a root `.env.local`
(made from the root `.env.example`) or in the process environment; among the
files the first value wins, and a blank `KEY=` is not a value. On a devnet all three are optional: keys are generated and
funded from the devnet faucet, and the protocol is deployed on first start.

Deployments are recorded in `off-chain/deployments/<network>.json` (public
data: seeds, hashes, addresses, reference script outputs, oracle public key).
The preprod file is committed; the devnet one is not.

## 6. Frontend (`frontend/`, Vite + React + TypeScript)

A component of its own with `build`, `test`, `clean`, `dev`. It reads `API_URL`
from the root `.env` and talks to the operator service over HTTP only. With no
service reachable it runs on a built-in simulation and says so on screen.

Screens (the design canvas is the reference for layout, copy and states):
Welcome and connect; Trade (chart, ticket, open positions, history); One tap
setup; Wallet with deposit and withdraw between wallet and trading account;
test faucet; Vault with its record (APY, the last day), deposit, withdrawal
requests and their countdown; trade details with both
transactions; Account; Leaderboard with the live feed and the profile sheet.
Desktop and phone layouts.

What everybody does shows on everybody's screen: a live column next to the
open trades (one line above the ticket on a phone), fed by the stream's `feed`
events. Every wallet has a name and a picture made from its key, and can take
its own: the change is signed by the trading key, or by the wallet kept in the
browser; a CIP-30 wallet signs transactions only, so it turns one tap on first.
A house bot carries a BOT tag wherever its name shows.

Wallets: CIP-30 (`window.cardano.*`) and a wallet in the browser (an Ed25519
key in localStorage with an enterprise address) so the app is usable without an
extension. The trading key is a separate Ed25519 key.

Trade states on the chart, exactly as designed: dashed line and "Confirming"
from the tap, solid line and "On chain" once in a block, then the result at expiry;
"Not placed" removes the line.

The chart is the app's own canvas drawing (`src/ui/chart-draw.ts`), no
charting library. It follows the clock until it is dragged into the past, then
holds still until the trader comes back ("Live", or a double-click). Wheel and
pinch zoom; dragging the price axis stretches it. Candle sizes from 5 s to
5 min, or a line. Indicators are pure functions over the candles
(`src/lib/indicators.ts`): SMA, EMA and Bollinger Bands over the prices; RSI,
MACD and the stochastic oscillator in panes below. Trend lines and price
levels can be drawn, moved and removed. Settings and drawings are kept in
localStorage, per browser.

## 7. Commands

```
just build                          all components (on-chain first)
just test                           unit tests, validator tests, devnet end-to-end
just frontend                       the app: operator service + web UI
just -f devnet/Justfile dev         persistent local devnet
just -f off-chain/Justfile dev      operator service alone
just -f off-chain/Justfile deploy   launch Settings, the market and reference scripts
just -f off-chain/Justfile status   deployment, vault and settings state
just -f off-chain/Justfile pause | unpause
```

## 8. Order of work

1. Spec (`spec/tick.md`), then validators with tests; `aiken check` green.
2. SDK codecs and maths with unit tests against vectors from the Aiken tests.
3. `Tick` transactions and the devnet end-to-end test: deploy, faucet, LP
   deposit, fund account, one-tap trades chained in one block, settle a win, a
   loss and a tie, refund, pause, and an LP leaving: request, a payment refused
   as too early, cancel, a request only its owner can have paid while much is
   at stake, request again, paid after the notice.
4. Oracle, chain overlay, API, keeper.
5. Frontend against the API contract above.
6. Preprod deployment; README with addresses and policy IDs.

## 9. Definition of done

- `just build` and `just test` green from a clean checkout.
- A trade placed with one tap on the devnet through the real UI ends as won or
  lost with both transactions visible.
- Validators deployed on Preprod, addresses and policy IDs in the README.
- README states what is trusted, what is not tested, and which code predates
  the project.
