# CAOPTION: short-term Higher/Lower options

## Overview

A **trader** stakes a stablecoin on whether a price will be **higher** or
**lower** than it is now when a short round ends (three minutes by default). A
**liquidity vault** takes the other side: when the trade opens it locks the
trader's possible winnings next to the stake. At expiry the position pays the
trader stake plus winnings, or pays both to the vault.

**Liquidity providers** own the vault through shares. They earn what traders
lose and pay what traders win. Money does not leave the vault at once: a
provider asks to withdraw, the shares wait for a notice period, and then they
are paid. Entering and leaving are priced so that neither can take part of a
result from the providers who stay (see *Two prices*).

The **protocol** takes a fee: a part of every stake, which the vault sets aside
when the trade opens and a **treasury** key collects. It is the same whether
the trade is won or lost, and it is no part of what the providers own.

Prices come from an **oracle** key. It co-signs every trade when it opens, which
fixes the entry price, and signs the price at expiry, which decides the trade.
With that signed price a position can be closed in a transaction of its own,
one that does not touch the vault, so nobody who keeps the vault busy can keep
a result from landing (see *`Decide`*).

An **operator** owns a Settings instance of the
[contracts-library](https://github.com/input-output-hk/contracts-library)
(beta). It holds the protocol's parameters, among them the oracle key and
`pause_protocol`. While that flag is `True` no trade can open; closing trades,
refunds, deposits and withdrawals are unaffected, so a pause never traps funds.

A trader may keep funds in a **trading account**: a script that lets a key in
their browser open trades with those funds, and do nothing else with them. That
is what makes a trade one tap, with no wallet popup.

## Actors

| Actor | Role |
|-------|------|
| Trader | Opens positions from a wallet or from a trading account. Owns the account. |
| Trading key | A key the trader names in their account. It can open positions that pay back into that account, until the account's `session_expiry`. |
| Liquidity provider | Deposits the stablecoin into the vault for shares. To withdraw, locks shares in a request, which is paid after the notice period or cancelled. |
| Oracle | An Ed25519 key in the Settings. Signs each opening transaction and signs expiry prices. |
| Keeper | Anyone. Submits the transactions that settle, decide or refund expired positions, and that pay withdrawal requests that are due. |
| Operator | Owns the Settings: proposes and applies parameter changes, including the pause. |
| Treasury | A key hash in the Settings. Takes the protocol's fees out of the vault. |

## Units

- Amounts are integers of the stablecoin's base unit (tUSD has 6 decimals).
- Prices are integers: the price times 10^8.
- Times are POSIX milliseconds.
- Rates are basis points (1/10,000).

## Assets

All of the market's tokens are under one policy: the hash of the `market`
script, which is also the payment credential of the market address.

| Asset | Name | Meaning |
|-------|------|---------|
| State token | `VAULT` | Exactly one exists. The UTxO holding it is the vault. |
| Share | `TICK-LP` | A claim on the vault: `shares` in the vault datum is the supply. |
| Position token | `POS` | One per position the vault has not closed. Held in the position's UTxO, then, if the position is decided without the vault, in the UTxO that leaves behind. Burnt when the vault closes the position or takes it in. |
| Request token | `WDR` | One per withdrawal request, held in the request's UTxO, burnt when it is paid or cancelled. It never leaves the market address. |
| Stablecoin | `tUSD` | Under the `tusd` policy. A test token with a public faucet. |

## Settings

The Settings UTxO holds `ProtocolSettings { params: Params }`. Validators read
it as a reference input, identified by the settings NFT, and use only its
`current` value: a proposed change counts for nothing until it is applied.

| Field | Meaning |
|-------|---------|
| `pause_protocol: Bool` | While `True`, `Open` fails. |
| `oracle: VerificationKey` | The oracle's Ed25519 public key. |
| `payout_min_bps`, `payout_max_bps` | The band the reserve must be in, relative to the stake. |
| `min_stake`, `max_stake` | The band the stake must be in. |
| `max_exposure_bps` | The most the vault may have reserved, relative to its net asset value. |
| `min_lead_ms`, `max_duration_ms` | The shortest and longest time from the quote to the expiry. |
| `max_quote_age_ms` | How old the quote may be at the end of the transaction's validity. |
| `refund_delay_ms` | How long after expiry a position may be refunded without a price. It is the time the oracle and the keeper have to close it at its price: see *Trust and known limits*. |
| `withdraw_delay_ms` | The notice a withdrawal gives: the least time between a request and its payment. |
| `auto_pay_max_bps` | A request that is due is paid without its owner's signature only while at most this part of the vault is reserved. |
| `protocol_fee_bps` | What the protocol takes of every stake when a position opens. `Open` fails unless it is between 0 and 200 (2%). |
| `treasury: VerificationKeyHash` | The key that signs `Collect`. |

`max_duration_ms` is meant to be shorter than `withdraw_delay_ms`, so that
every position that was open when a provider asked to leave has expired before
they are paid. The validators do not relate the two; the deployed instance sets
20 minutes and 30 minutes.

## Validators

### `tusd` (minting policy)

Parameter: `name: ByteArray`, the asset name.

A faucet for a test stablecoin. A transaction may mint at most 10,000 tUSD
(10^10 units) of `name` and nothing else under the policy; burning is free. It
has no value and no owner by design.

### `market` (minting policy and spending validator)

Parameters:

- `seed: OutputReference`: spent when the state token is minted, so the token
  is unique.
- `stable_policy: PolicyId`, `stable_name: AssetName`: the stablecoin.
- `settings_policy: PolicyId`, `settings_token_name: AssetName`: the Settings
  instance.

Datum, on every UTxO at the market address:

```
MarketDatum = VaultState { shares: Int, reserved: Int,
                           fees: Int }                       -- constructor 0
            | PositionState { position: Position }           -- constructor 1
            | WithdrawalState { withdrawal: Withdrawal }     -- constructor 2
            | DecidedState { reserve: Int }                  -- constructor 3

Position { owner: VerificationKeyHash,
           payout: Payout { address: Address, datum: Option<Data> },
           feed: ByteArray, side: Higher | Lower,
           strike: Int, opened_at: Int, expiry: Int,
           stake: Int, reserve: Int }

Withdrawal { owner: VerificationKeyHash,
             payout: Payout { address: Address, datum: Option<Data> },
             shares: Int, claimable_at: Int }
```

`reserved` is the sum of the reserves of the positions the vault has not closed:
the open ones, and the ones decided without it that it has not taken in yet (a
`DecidedState` carries the reserve for that). `fees` is the part of the
stablecoin in the vault UTxO that is the protocol's: fees set aside when
positions opened and not collected yet. `liquid` is the rest: the stablecoin in
the vault UTxO less `fees`. The vault's **net asset value** is
`NAV = liquid + reserved`. The fees are in no value, price or limit below.

**Two prices.** `NAV` counts an open position as if it were a draw. Each one
really ends one of two ways: the vault gets its reserve back with the trader's
stake, or it loses the reserve. Shares are therefore never bought or redeemed
at `NAV`:

- A deposit buys shares against the **entry value**
  `ask = liquid + reserved + ceil(reserved * 10,000 / payout_min_bps)`: every
  open position counted as won by the vault. The stakes are not in the vault's
  datum; `reserved * 10,000 / payout_min_bps` is the most they can be, since
  every reserve is at least `payout_min_bps` of its stake.
- A withdrawal is paid from the **exit value** `liquid`: every open position
  counted as lost. A request for `n` shares is paid `floor(n * liquid / shares)`.

With nothing open both equal `NAV`. Otherwise `liquid <= true value <= ask`, so
whoever enters or leaves around a result they can already see gets no part of
it: the difference stays with the providers who remain. `NAV / shares` is the
share price the vault reports and its return is measured on; nothing is paid
at it.

A decided position the vault has not taken in is counted exactly like an open
one, and the bounds hold for it: what it left for the vault is between nothing
(the trader won) and `stake + reserve` (the trader lost).

Mint redeemer `MintAction`:

| Redeemer | Must hold |
|----------|-----------|
| `Init` | `seed` is spent. Exactly one `VAULT` is minted and nothing else under the policy. An output at the market address (no staking part) holds it with ADA only, the datum `VaultState { 0, 0 }` and no reference script. |
| `Follow` | The vault is among the inputs. The vault's spend action then fixes the exact mint. |

Spend redeemer `MarketAction`. A UTxO with a `VaultState` datum must hold the
state token and is spent with any action but `Close` and `Decide`. A UTxO with
a `PositionState` datum is spent with `Close` or with `Decide`. A UTxO with a
`DecidedState` or a `WithdrawalState` datum is spent with `Close`. A UTxO
without a datum cannot be spent (reference scripts are stored that way).

Every vault action names the output that continues the vault (`vault_out`).
That output must keep the vault's address, hold the state token, the stablecoin
and ADA only, no less ADA than before, a `VaultState` datum and no reference
script. Below, `liquid'`, `shares'`, `reserved'` and `fees'` are its values;
`liquid'` is what it holds less `fees'`, as `liquid` is what the input holds
less `fees`. `fees' >= 0` and `liquid' >= 0`, so the vault never owes the
protocol more than it holds and never pays anything out of the fees. Every
action but `Open` and `Collect` must leave `fees' = fees`.

| Action | Must hold |
|--------|-----------|
| `Deposit { vault_out }` | `reserved' = reserved`. With `amount = liquid' - liquid` and `issued = shares' - shares`: exactly `issued` shares are minted and nothing else. If `shares = 0`: `issued = amount` and `amount >= 1,000,000`. Otherwise `amount > 0`, `issued > 0`, `ask > 0` and `issued * ask <= amount * shares`, with `ask` the entry value above. Reads the Settings. |
| `Request { vault_out, request_out }` | See below. |
| `Withdraw { vault_out, payouts_from }` | See below. |
| `Cancel { vault_out }` | See below. |
| `Open { vault_out, position_out }` | See below. |
| `Settle { vault_out, payouts_from, prices }` | Every price in `prices` is signed by the oracle key. Positions close as described below, each at the price for its `feed` whose `time` is its `expiry`; a position without such a price fails the transaction. A position pays the trader `stake + reserve` if it won, nothing if it lost, and `stake` if the price equals the strike; the rest of `stake + reserve` goes to the vault. |
| `Refund { vault_out, payouts_from }` | The validity range starts at or after `expiry + refund_delay_ms` of every position closed. Each pays the trader `stake` and the vault `reserve`. |
| `Collect { vault_out }` | Signed by the Settings' `treasury`. Nothing is minted or burnt under the policy. `liquid' = liquid`, `shares' = shares`, `reserved' = reserved` and `fees' < fees`: what leaves the vault UTxO is fees, at most all of them, and where it goes is up to the treasury. Reads the Settings. |
| `Close` | Only for a position input, decided or not, or a request input: the vault is among the inputs and tokens of that kind (`POS`, or `WDR`) are burnt in the transaction. Every vault action fixes its mint exactly, so a position can only ride with `Settle` or `Refund`, and a request only with `Withdraw` or `Cancel`. |
| `Decide { price, payout_out, rest_out }` | Only for a position input that is not decided yet, in a transaction without the vault. See below. |

**`Open`** must hold all of:

- The Settings are not paused.
- The oracle's key hash is among the transaction's signatories. The oracle signs
  only transactions whose `strike` is its price at `opened_at`, so the entry
  price is fixed at the quote and cannot be chosen after seeing the market move.
- Exactly one position token is minted and nothing else under the policy.
- With `fee = floor(stake * protocol_fee_bps / 10,000)`: `shares' = shares`,
  `liquid' = liquid - reserve - fee`, `reserved' = reserved + reserve` and
  `fees' = fees + fee`. The vault pays the fee out of its own money and keeps
  it in its UTxO for the protocol; the trader's stake and winnings are as they
  would be without it.
- `0 <= protocol_fee_bps <= 200`, and `fee = 0` or `2 * fee <= stake - reserve`:
  the fee is at most the vault's margin on the position at even odds, so no
  setting makes the vault pay the protocol more than a trade is expected to
  bring it.
- `reserved' * 10,000 <= NAV * max_exposure_bps`.
- The output `position_out` is at the vault's address, holds one position token,
  exactly `stake + reserve` of the stablecoin and ADA, has no reference script,
  and carries the position as a `PositionState` datum.
- The payout address is not the market script.
- `min_stake <= stake <= max_stake`.
- `stake * payout_min_bps <= reserve * 10,000 <= stake * payout_max_bps`.
- `strike > 0`, and `feed` is 1 to 32 bytes.
- With `latest` the end of the validity range (which must be finite):
  `opened_at <= latest`, `latest - opened_at <= max_quote_age_ms`,
  `latest <= expiry`, and `min_lead_ms <= expiry - opened_at <= max_duration_ms`.

**Closing** (`Settle` and `Refund`). Walk the inputs in order. Every input that
holds a position token is a position being closed. If it pays its trader, it
takes the next output from `payouts_from` on, which must be a payout of the
amount to the position's payout (see *A payout* below). An output is therefore
never counted for two positions. An input with a `DecidedState` datum is a
position that has already paid its trader (see `Decide`): under either action it
pays nobody, all the stablecoin it holds goes to the vault, and the `reserve` in
its datum is released. It needs no price and no delay (`Refund` still asks for a
validity range with a start). Then:

- At least one position is closed or taken in, and exactly that many position
  tokens are burnt and nothing else under the policy.
- `shares' = shares`.
- `liquid' = liquid + (the sum paid to the vault)`, both less the fees, which
  stay as they are.
- `reserved' = reserved - (the sum of the closed positions' reserves)`.
- The transaction spends from no script but the market's (see *A payout*).

Neither action checks who submits it or whether the protocol is paused. A
`Settle` with no prices and only decided inputs is how the vault takes them in
when there is nothing else to settle. The fee a
position paid when it opened stays the protocol's however it closes, a refund
included.

**A payout** of an amount to a `Payout { address, datum }` is an output at that
address that holds at least the amount in the stablecoin, holds nothing else
but ADA, carries no reference script, and carries the datum inline when there
is one. Whoever submits a closing or a withdrawal builds these outputs for
other people, so they can add nothing to them: a token or a script would make
the output costly to spend, and the trading account's own rules would keep its
trading key from using it. And every transaction that pays out (`Settle`,
`Refund`, `Withdraw`, `Decide`) spends from no script other than the market's:
a payout is checked by this script only, and with a second script among the
inputs, such as another instance of this market on the same stablecoin, one
output could pass as what each of them owes the same address.

**`Decide`** closes one position at the oracle's price without the vault. The
vault is a single UTxO that anyone can spend (a deposit of one base unit does
it), so a close that needs the vault can be outrun, block after block, by
someone who would rather see the position refunded. `Decide` spends the
position and nothing else of the market's, so only the chain itself can delay
it. It must hold all of:

- The input holds one position token and carries a `PositionState` datum.
- It is the only script input of the transaction. So the vault is not there,
  and two positions, of this market or of another, cannot share one payout or
  one remainder.
- Nothing is minted or burnt under the market's policy: the position token
  moves on.
- `price` is signed by the oracle key in the Settings, its `feed` is the
  position's and its `time` is the position's `expiry`.
- The result is the one `Settle` would give: the trader gets `stake + reserve`
  if the position won, nothing if it lost, `stake` if the price equals the
  strike. When that is more than zero, the output `payout_out` is a payout of
  it to the position's payout.
- The output `rest_out` is at the position's own address (the market, no
  staking part), has no reference script, carries the datum
  `DecidedState { reserve }` with the position's reserve, and holds, ADA aside,
  exactly the position token and the rest of `stake + reserve`: the vault's
  part. Nothing else may be in it.

It checks no signer, no time and no pause: the oracle signs a price only once
its moment has passed. The UTxO it leaves can only be spent together with the
vault, by `Settle` or `Refund`, which take it in as described above. Until then
the vault's `reserved` still counts its reserve. It cannot be decided again and
it is never refunded to the trader.

**`Request`** locks shares for the notice period. It must hold all of:

- The vault does not change: `liquid' = liquid`, `shares' = shares`,
  `reserved' = reserved`.
- Exactly one request token is minted and nothing else under the policy.
- The output `request_out` is at the vault's address, has no reference script,
  carries the withdrawal as a `WithdrawalState` datum, and holds the request
  token, exactly `withdrawal.shares` shares, and ADA.
- `withdrawal.shares >= 1,000,000`.
- The payout address is not the market script.
- With `latest` the end of the validity range (which must be finite):
  `claimable_at >= latest + withdraw_delay_ms`. The wait is counted from the
  last moment the request can land, so it cannot be backdated.

Nobody has to sign a request in particular: whoever locks the shares names the
owner.

**`Withdraw`** pays requests. Walk the inputs in order. Every input that holds
a request token is a request being paid. It takes the next output from
`payouts_from` on, which must be a payout of
`floor(withdrawal.shares * liquid / shares)` to its payout (see *A payout*
above). For each request:

- `claimable_at <= earliest`, the start of the validity range (which must be
  finite).
- The amount is more than zero.
- Either `reserved * 10,000 <= auto_pay_max_bps * NAV`, or the request's owner
  signed the transaction. While little is at stake the exit value is close to
  `NAV` and anyone may pay a due request; above that only its owner can take
  the exit price, so nobody can open positions to push it down and then pay
  them out.

Then:

- At least one request is paid. Exactly the sum of their shares and one request
  token each are burnt, and nothing else under the policy.
- `reserved' = reserved`, `shares' = shares - (shares burnt)`,
  `liquid' = liquid - (the sum of the amounts)`. Every request in one
  transaction is paid at the price before it.
- Either `shares' >= 1,000,000`, or `shares' = 0` and `reserved = 0`: the last
  shares only leave when nothing is at stake.
- The transaction spends from no script but the market's.

A payment takes nothing from `reserved` and needs no price, so a request that
is due can be paid whatever is open.

**`Cancel`** gives requests back. Every input that holds a request token is
signed for by its owner. The vault does not change. At least one request is
cancelled, exactly one request token each is burnt, and nothing else under the
policy. Where the shares go is up to the owner.

### `account` (spending validator)

Parameters: `market_hash: PolicyId`, `stable_policy: PolicyId`,
`stable_name: AssetName`.

Datum: `Account { owner: VerificationKeyHash, session: VerificationKeyHash,
session_expiry: Int }`.

A trader's balance is the set of UTxOs at the account address that carry their
datum. Wins are paid into new UTxOs with the same datum, so a settlement never
spends the UTxO the trader's next tap needs.

| Redeemer | Must hold |
|----------|-----------|
| `Manage` | The owner signed the transaction. |
| `Trade` | The owner signed it, or the trading key signed it and the validity range ends at or before `session_expiry`. And, taken over the whole transaction: `staked > 0`, `stable_out + staked >= stable_in`, and `ada_out >= ada_in`. |

For `Trade`:

- `stable_in`, `ada_in`: the stablecoin and ADA in every input with this
  UTxO's address and datum.
- `stable_out`, `ada_out`: the same in every output with this address and
  datum. Each such output must hold nothing but the stablecoin and ADA, and no
  reference script.
- `staked`: the sum of `stake` over outputs at the market script that hold one
  position token, whose position has `owner = account.owner` and pays back to
  this address with this datum. Every such output must carry a `PositionState`
  datum: one that holds a position token under another datum fails the
  transaction.

The sums run over all of the account's inputs, so when several are spent
together each validates the same totals and no output is counted twice.

The effect: a trading key can only turn the account's stablecoin into positions
that the market accepted in the same transaction (so with an oracle-attested
strike and a reserve inside the payout band) and that pay back into the same
account. It cannot send funds anywhere else, and it cannot take the account's
ADA.

## Oracle messages

The oracle signs, with Ed25519, the bytes

```
"TICK" ‖ len(feed) as 1 byte ‖ feed ‖ time as 8 bytes big-endian ‖ price as 8 bytes big-endian
```

`lib/tick/oracle.ak` is the only module that knows how a price is proven, so
another proof can replace it without changing the market rules.

## Transactions

Fees and collateral are paid by whoever builds the transaction. Reference
scripts for `market` and `account` are stored at the market address.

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

## Invariants

1. **One vault.** Exactly one `VAULT` token exists, always at the market
   address with a `VaultState` datum.
2. **Positions are fully funded.** Every position UTxO holds `stake + reserve`
   from the moment it opens, so a win can always be paid: the vault can never
   owe more than is already locked.
3. **Reserved is exact.** The vault's `reserved` equals the sum of `reserve`
   over the UTxOs holding a position token: the positions, and what decided
   positions left for the vault.
4. **Exposure is capped** when a position opens: reserves are at most
   `max_exposure_bps` of the net asset value.
5. **Entering and leaving never take from those who stay.** A deposit never
   mints more shares than the entry value per share allows, and a withdrawal
   never pays more than the exit value per share. Since
   `exit <= true value <= entry` whatever the open positions turn out to be,
   neither can lower what a remaining share is worth. Rounding goes the same
   way.
6. **Liquidity gives notice.** Shares are redeemed only through a request, and
   a request is paid no sooner than `withdraw_delay_ms` after the last moment
   it could have been made.
7. **A due withdrawal can always be paid.** It takes its part of what is free
   and never touches the reserves, so no open position can block it and it can
   never leave a position unpaid. Only the last shares wait for the positions
   to close and to be taken in.
8. **A request is its owner's.** Only the owner can cancel it, and it pays only
   the address it names. Paid or cancelled, its token is burnt.
9. **A position ends one of three ways**: at the oracle's price for its feed at
   its expiry, by refund after the delay, or not at all. Nobody, the operator
   included, can take its funds another way. At the oracle's price it ends
   through the vault (`Settle`) or on its own (`Decide`), with the same result
   either way. The refund asks for no price: it is the right ending only for a
   position nobody could close at its price within `refund_delay_ms`, which is
   an assumption about the oracle and the keeper, stated under *Trust and
   known limits*.
10. **A trading key cannot withdraw.** Funds leave an account without the
   owner's signature only into positions that pay back into the account.
11. **A pause stops new risk only.** Settling, deciding, refunding, depositing,
    asking for and paying withdrawals, and withdrawing from accounts work while
    paused.
12. **Nobody can hold up a result.** A position that has a signed price can be
    closed in a transaction that spends only that position and its submitter's
    own funds. Spending the vault, however often, does not delay it; and what
    a decided position leaves for the vault can go nowhere but into the vault.
13. **The fee is bounded and apart.** Fees grow only when a position opens, by
    exactly `floor(stake * protocol_fee_bps / 10,000)`, at most 2% of the stake
    and at most the vault's margin on it at even odds. They leave only with the
    treasury's signature, and that signature moves nothing else: shares are
    never bought, redeemed or valued with the fees in the count, and no
    reserve, stake or free liquidity can be taken as a fee.

## Trust and known limits

- **The oracle is trusted** for prices. A compromised or dishonest oracle key
  can sign a false expiry price, or co-sign trades at a false strike. The loss
  is bounded by what is open: `max_exposure_bps` of the vault on one side, the
  stakes on the other. Replacing the single key with a decentralised price
  proof is confined to `lib/tick/oracle.ak`.
- **The operator is trusted** with the parameters, including the oracle key.
  The Settings instance is launched with no delay between proposing and
  applying a change.
- **The operator sets the fee and names the treasury.** It can raise the fee to
  the cap for positions opened from then on, and point `treasury` at any key,
  which then collects every fee not yet collected. It cannot reach anything
  else through either.
- **The vault pays the fee whatever the outcome.** A position that ends in a
  draw or a refund has cost the providers its fee and brought them nothing.
- **If the oracle disappears**, positions are refunded after
  `refund_delay_ms`: traders get their stake, the vault its reserve.
- **A refund needs no signature, so it rests on time.** `Refund` cannot tell a
  position the oracle never priced from one whose price did not reach the chain
  in time, and a trader who lost is better off refunded. The rule is therefore
  only as good as this assumption: *for every position the oracle has priced,
  a `Settle` or a `Decide` lands within `refund_delay_ms` of its expiry.* A
  `Settle` alone could not carry that: it spends the vault, and whoever spends
  the vault first, for the price of a small deposit, sends it back to be built
  again. That is what `Decide` is for: it spends nothing anyone else can spend,
  so the assumption comes down to the oracle signing the price, somebody
  submitting it (anyone who has the signed price can), and the chain taking one
  transaction, all within the delay. The delay is a parameter and should be
  long against any outage one expects to notice and repair: six hours in the
  deployed instance, which is also how far back the operator service can still
  price a position. An outage of the oracle or of every keeper that outlasts it
  turns the trades that expired in it into refunds, lost ones included; the
  vault then misses those stakes, up to `max_exposure_bps` of it.
- **A decided position waits for the vault.** Until a `Settle` or a `Refund`
  takes it in, its reserve stays in `reserved`: it counts against the exposure
  cap, it is left out of the exit value, and the last shares wait for it. Its
  trader is already paid. Anyone can take it in, and keeping the vault busy
  only postpones that.
- **A signed price is public once used.** It is in the transaction that settled
  or decided with it, and anyone may use it to decide another position of the
  same feed and expiry. That changes no result.
- **The gap between the two prices grows with what is open.** With the vault
  at its exposure cap, leaving gives up the reserved part (up to
  `max_exposure_bps`) and entering pays a similar premium; both go to the
  providers who stay. A provider can wait for a quieter moment: a request stays
  valid after it is due, and above `auto_pay_max_bps` nobody else can pay it. A
  vault that valued open positions at the oracle's price would have a narrower
  gap; this one needs no price to enter or leave.
- **The entry value uses the current `payout_min_bps`.** Positions opened under
  a lower one, before a change of the Settings, would be undercounted until
  they close.
- **Notice is not a lock.** A provider can ask to leave the moment they
  deposit and be out one notice period later. A minimum stay would need a
  record per deposit.
- **A request names its shares.** One that would leave fewer than 1,000,000
  shares in the vault, or the last shares while positions are open, cannot be
  paid as it is: its owner cancels it and asks again for another amount.
- **The quote is held for a moment.** Between the quote and the signature the
  trader can still walk away, which is a free option on the price for as long
  as the oracle is willing to co-sign that quote. The validator bounds it by
  `max_quote_age_ms`; the operator service holds a quote for a few seconds for
  the trading key and about twenty for a wallet.
- **Contention.** Every deposit, withdrawal request, payment, cancellation,
  open and settlement spends the one vault UTxO, so they are sequential. The
  operator service orders them and chains transactions on unconfirmed outputs;
  independent builders must retry. Someone spending the vault on purpose can
  hold those up for as long as they pay for it: trades fail to open and
  withdrawals are paid later, but no position's result depends on it (`Decide`).
- **A transaction that pays out stands alone.** A settlement, a refund, a
  withdrawal payment and a `Decide` refuse a transaction that also spends from
  another script, so they cannot be combined with another protocol's step in
  one transaction. Deposits, requests and trades are not restricted this way.
- **tUSD is a test token** anyone can mint. The market is parameterised over
  the stablecoin; a deployment with real value needs a real one.
- The contracts-library is pre-release and not audited. Neither is this
  protocol.
