# Build brief: the vault as a business

This brief covers one part of CAOPTION: the liquidity vault, seen from the
people who put money into it. It adds to [`init-prompt.md`](init-prompt.md),
which describes the whole product. Where the two disagree about the vault,
this one is right.

## 1. The problem

The vault is the other side of every trade. Liquidity providers (LPs) deposit
tUSD and hold shares; when traders lose, the vault keeps their stakes, and
when they win, the vault pays them. Three things were wrong with the first
version:

1. **Money could leave at once.** A share could be redeemed in the same block
   it was asked for. Traders need the vault to be there for the next round,
   and an LP who can walk out at any second is not capital the market can
   count on.
2. **An LP could move around a result they could already see.** The share
   price counted an open trade as if nothing had happened yet. Seconds before
   a round ends its result is all but known, so an LP could leave just before
   a loss was booked, or come in just before a gain was, and the LPs who
   stayed paid for it.
3. **An LP could not see how the vault was doing.** No return figure, no
   record of what trades left behind.

## 2. The business

| Who | Puts in | Gets |
|-----|---------|------|
| Trader | A stake | Stake plus 90 to 95% of it when right, nothing when wrong |
| LP | tUSD, for shares | A part of everything the vault keeps, and of everything it pays |
| Protocol | The service: prices, settlement, fees in ADA | 0.5% of every stake, paid by the vault out of its margin when a trade opens (added after this brief was built: `spec/tick.md`, `Collect`). It may hold shares like anyone else |

**Where the return comes from.** A win pays less than the stake: 90% on a quiet
market, a point more for every 200 tUSD staked on it in the last hour, 95% from
1,000 on (the protocol allows 70 to 95%). On a market where up and down are
equally likely, out of every 100 tUSD staked the vault keeps 100 half the time
and pays 90 to 95 the other half: **2.5 to 5 tUSD per 100 staked, on
average**. The LPs' return is that edge times the volume, divided by the size
of the vault. The edge is widest where few trades are made, because there luck
counts most, and narrows where many are (first built with fixed rates of 80 to
84% per market; the schedule is in `off-chain/src/service/payout.ts`).

**What can go wrong for LPs.** The edge is an average. Over a few trades the
vault can lose; a market that trends while everyone bets with it loses more.
Three limits keep a bad run from being fatal, all enforced on chain: a largest
trade, a cap on how much of the vault may be at stake at once (25% here), and
the oracle key, whose worst case is bounded by that cap.

## 3. The rules

### 3.1 Two prices

The vault has what is **free** (tUSD in the vault) and what is **set aside**
(the winnings it has locked into open trades). Each open trade ends one of two
ways: the vault gets its set-aside back together with the trader's stake, or
it loses the set-aside.

- **Exit price**: free / shares. It counts every open trade as lost. An LP
  who leaves is paid this, so leaving can never dodge a loss that is about to
  be booked.
- **Entry price**: (free + set aside + the stakes of open trades) / shares. It
  counts every open trade as won. A deposit buys shares at this, so coming in
  can never buy a gain that is about to be booked. The stakes are not in the
  vault's datum; the validator uses the most they can be, which is the
  set-aside divided by the lowest payout the protocol allows.
- **Share price**: (free + set aside) / shares, the figure in between. It is
  what the vault reports and what its return is measured on. Nothing is paid
  at it.

With no trade open the three are the same. The gap is the vault's open risk,
and whoever pays it leaves it to the LPs who stay.

### 3.2 Leaving takes notice

1. **Request.** The LP locks shares in a withdrawal request. Its datum says
   who owns it, where to pay, how many shares, and the time from which it can
   be paid. That time is at least `withdraw_delay_ms` after the last moment the
   request can land, so it cannot be backdated.
2. **Wait.** The shares are still shares: they earn and lose with the vault
   until they are paid. The LP can cancel and take them back.
3. **Paid.** From that time on the shares are burnt and the LP receives their
   part of what is free, at the exit price of that moment. The operator's
   keeper does it as soon as the time comes, and pays the fee; the LP signs
   nothing more.

**A request that is due can always be paid.** It takes its part of what is
free, and never touches what is set aside for open trades. So a trader is
always paid, and an LP never waits behind a trade.

**Nobody can pay an LP out at a bad price.** The exit price falls when trades
open. If anyone could pay a due request at any time, someone could open large
trades just before it is due, pay the LP out at the low price, and leave the
difference to the remaining shares, their own among them. So a request is paid
without its owner's signature only while at most `auto_pay_max_bps` of the
vault is set aside (1% here: the exit price is then within 1% of the share
price). Above that the keeper waits for a quieter moment, and the owner alone
can take the payment at once, or cancel.

The delay on the hosted instance is **30 minutes**, and the longest option the
protocol allows there is 20 minutes (the longest sold is a 15 minute round,
bought up to 17 minutes before it ends). So every trade that was open when an
LP asked to leave has ended before they are paid: what they knew when they
asked is worth nothing by then. An instance holding real money would use days.

### 3.3 What an LP sees

- **APY**: the share price's change over the last seven days (since launch,
  while the vault is younger), compounded to a year. It is a record, not a
  forecast, and it can be negative. The window it covers is shown next to it.
  No yearly figure for a window under a day: until then the return since
  launch is shown as it is.
- **Last 24 hours**: trades settled, what was staked, what the vault kept from
  losing trades, what it paid to winning ones, and the difference.
- **The edge**, in words, with this instance's payouts.
- Entry price and exit price next to the amount, before signing.
- Their requests: shares, what they are worth now, when they are paid, and a
  way to cancel.

## 4. Parameters

Two new fields in the Settings parameters, changed like the others (by the
Settings owner, through the contracts-library):

| Parameter | Hosted instance | Meaning |
|-----------|-----------------|---------|
| `withdraw_delay_ms` | 1,800,000 (30 min) | The least time between a request and its payment |
| `auto_pay_max_bps` | 100 (1%) | A due request is paid without its owner's signature only while at most this part of the vault is set aside |

Used by the new rules: `payout_min_bps` (the entry price). Set with them in
mind: `max_duration_ms`, 1,200,000 (20 min) on the hosted instance, shorter
than the delay.

## 5. On chain

All in the `market` validator; the `account` and `tusd` validators do not
change (the account's hash does, because it names the market).

**Assets.** A new token under the market policy, `WDR`: the marker of a
withdrawal request, as `POS` marks a position. One per request, minted when it
is made and burnt when it is paid or cancelled. It never leaves the script.

**Datum.** `MarketDatum` gains `WithdrawalState { withdrawal }` with
`Withdrawal { owner, payout: Payout, shares, claimable_at }`.

**Vault actions.**

| Redeemer | Must hold |
|----------|-----------|
| `Deposit { vault_out }` | As before, but against the entry price: with `ask = liquid + reserved + ceil(reserved * 10,000 / payout_min_bps)`, `issued * ask <= amount * shares`. Reads the Settings. |
| `Request { vault_out, request_out }` | The vault does not change. Exactly one `WDR` is minted. The output at `request_out` is at the market script, has no reference script, and holds the `WDR`, exactly `shares` LP shares and ADA. `shares >= 1,000,000`, the payout address is not the market script, and `claimable_at >= latest + withdraw_delay_ms`, with `latest` the end of the validity range. |
| `Withdraw { vault_out, payouts_from }` | Walk the inputs: every input holding a `WDR` is a request. Each must be due (`claimable_at <= earliest`, the start of the validity range) and takes the next output from `payouts_from`, which pays its `payout` at least `shares * liquid / shares_total`, rounded down and more than zero. Unless `reserved * 10,000 <= auto_pay_max_bps * (liquid + reserved)`, each request's owner has signed. Exactly the requests' shares and their `WDR`s are burnt, at least one. `liquid' = liquid - paid`, `shares' = shares - burnt`, `reserved' = reserved`. The last shares only leave when nothing is at stake. Reads the Settings. |
| `Cancel { vault_out }` | The vault does not change. Every input holding a `WDR` is signed for by its `owner`. Exactly their `WDR`s are burnt, at least one, and nothing else is minted. |

A request input is spent with `Close`, like a position: the vault must be in
the transaction and a `WDR` must be burnt, so the vault action accounts for it.
Every other vault action fixes its mint exactly and so refuses a request input.

**Invariants to test.**

- A deposit never buys a share below the entry price; with trades open, a
  deposit at the old share price is refused.
- A request cannot be made with a shorter wait, with fewer or more shares than
  it holds, without its marker, or to a payout at the script.
- A request cannot be paid early, paid more than its part of what is free,
  paid to another address, or paid twice (two requests, one output).
- With more than `auto_pay_max_bps` set aside, a request cannot be paid
  without its owner; its owner can be paid at any time once it is due.
- A payment cannot leave a request's marker unburnt or burn shares that are
  not in a request.
- A request cannot be cancelled by someone else.
- A request input cannot ride along with a deposit, an open, a settlement or
  a refund.
- Opening, settling and refunding work as before.

## 6. Off chain

**Protocol library** (`off-chain/src/protocol/`): `vaultRequest`,
`vaultClaim` (a batch), `vaultCancel`; `vaultDeposit` reads the Settings and
mints at the entry price; the instant `vaultWithdraw` is gone. Codec for the
new datum, the new redeemers and the new parameters. `math.ts` mirrors the
validator: `entryNav`, `claimAmount`, `quiet`.

**Service.**

- `vault.withdraw { shares }` builds a request for the wallet to sign. The
  wait is the delay plus the time the request has to land (five minutes on a
  public network); `GET /v1/config` reports the sum as `withdrawWaitMs`.
- `vault.cancel { request }` builds the cancellation, `vault.claim { request }`
  the payment its owner signs when the keeper is not allowed to pay.
- The keeper pays every request that is due, up to four per transaction,
  oldest first, once the chain's clock has passed their time and the vault is
  quiet enough. It tells the owner's open app (`withdrawal` event). A request
  it failed to pay three times is left to its owner.
- It samples the share price every ten minutes and keeps a month of it next to
  the closed trades.

**HTTP** (adds to §5.5 of the build brief):

```
GET /v1/config  params gains withdrawDelayMs and autoPayMaxBps; withdrawWaitMs
GET /v1/vault?address=<addr> -> Vault
  Vault = { address, liquid, reserved, nav, shares,
            sharePrice, entryPrice, exitPrice, autoPay,
            openPositions, exposureBps, yourShares, yourValue,
            performance: { since, sharePriceThen, change, apy: number | null } | null,
            day: { trades, staked, kept, paid },
            requests: [{ id, shares, value, claimableAt, state: "waiting" | "due" }] }
  address: whose share this is (null without one). autoPay: whether a due
  request is paid without its owner right now. yourValue and a request's
  value are at the exit price.
POST /v1/tx/build
  vault.deposit  { amount, fromAccount? }
  vault.withdraw { shares }            // a request; summary.claimableAt says when it is due
  vault.cancel   { request }           // the request's id
  vault.claim    { request }           // paid now, signed by its owner; 409 NOT_DUE before its time
GET /v1/stream  gains  event: withdrawal  data: { id, shares, amount, txHash }
```

## 7. The app

The Vault screen is for an LP deciding whether to put money in, and for one
who has.

- Four figures on top: vault size, APY with its window (the return since
  launch during the first day), share price, open trades.
- **Where the money is**: free, set aside, the cap, the largest trade.
- **Last 24 hours**: the five lines of §3.3.
- **How it earns** and **Leaving**: the edge and the rules of §3.2, in plain
  words, with this instance's numbers.
- **Your share**: its value at the exit price, a Deposit tab (entry price,
  shares, where the tUSD comes from) and a Withdraw tab (shares, exit price
  now, "paid by itself, in about 35 min").
- **Your withdrawals**: one line per request with a countdown and Cancel; when
  one is due and the vault is too busy for the keeper, "Take $X now"; a notice
  when one is paid.
- The built-in simulation behaves the same way, with a two minute delay.

## 8. Done when

- `just build` and `just test` pass: Aiken tests for every rule and every
  attack in §5, unit tests for the arithmetic and the keeper's choices, and
  the devnet run does deposit, request, an early payment that is refused,
  cancel, request again, and the keeper's payment.
- The instance on preprod is redeployed with the new validators, and the
  README, `deployments/preprod.json` and the hosted app point at it.
- On the hosted app: a deposit, a request, its payment after the notice
  without touching anything, and a cancelled request.
- `spec/tick.md` describes the rules above and the limits below.

## 9. Known limits

- **The gap between the prices grows with open risk.** At the cap an LP who
  must leave at once gives up to a quarter, and one who enters pays a similar
  premium. Both can wait for a quieter moment. A vault that marks open trades
  with the oracle's price would have a narrower gap; this one needs no price
  to enter or leave.
- **A request names its shares.** One that would leave less than one share in
  the vault cannot be paid as it is: its owner cancels it and asks again.
- **The entry price uses the lowest payout the Settings allow now.** Trades
  opened under a lower one, before a change, would be undercounted.
- **The last LP cannot leave while trades are open.** Pausing stops new trades;
  once the open ones settle the last shares can go.
- **Notice is not a lock.** An LP can ask to leave the moment they deposit and
  be out after one delay. A minimum stay would need per-deposit records.
- **A due request stands.** It stays valid until it is paid or cancelled, so
  while the vault is too busy for the keeper its owner can take it at any
  later moment, at the exit price of that moment. A window after which a
  request lapses would make the notice a firmer signal of what is leaving.
- **The APY of a young vault is noise.** Seven days of a few hundred small
  trades say little about a year.
