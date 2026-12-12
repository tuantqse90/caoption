# CAOPTION: short-term Higher/Lower options

## Overview

A **trader** stakes a stablecoin on whether a price will be **higher** or
**lower** than it is now when a short round ends (three minutes by default). A
**liquidity vault** takes the other side: when the trade opens it locks the
trader's possible winnings next to the stake. At expiry the position pays the
trader stake plus winnings, or pays both to the vault.

**Liquidity providers** own the vault through shares. They earn what traders
lose and pay what traders win.

Prices come from an **oracle** key. It co-signs every trade when it opens, which
fixes the entry price, and signs the price at expiry, which decides the trade.

An **operator** owns a Settings instance of the
[contracts-library](https://github.com/input-output-hk/contracts-library)
(beta). It holds the protocol's parameters, among them the oracle key and
`pause_protocol`. While that flag is `True` no trade can open; closing trades,
refunds and withdrawals are unaffected, so a pause never traps funds.

A trader may keep funds in a **trading account**: a script that lets a key in
their browser open trades with those funds, and do nothing else with them. That
is what makes a trade one tap, with no wallet popup.

## Actors

| Actor | Role |
|-------|------|
| Trader | Opens positions from a wallet or from a trading account. Owns the account. |
| Trading key | A key the trader names in their account. It can open positions that pay back into that account, until the account's `session_expiry`. |
| Liquidity provider | Deposits the stablecoin into the vault for shares, and burns shares to withdraw. |
| Oracle | An Ed25519 key in the Settings. Signs each opening transaction and signs expiry prices. |
| Keeper | Anyone. Submits the transactions that settle or refund expired positions. |
| Operator | Owns the Settings: proposes and applies parameter changes, including the pause. |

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
| Position token | `POS` | One per open position, held in the position's UTxO, burnt when it closes. |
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
| `refund_delay_ms` | How long after expiry a position without a price may be refunded. |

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
MarketDatum = VaultState { shares: Int, reserved: Int }      -- constructor 0
            | PositionState { position: Position }           -- constructor 1

Position { owner: VerificationKeyHash,
           payout: Payout { address: Address, datum: Option<Data> },
           feed: ByteArray, side: Higher | Lower,
           strike: Int, opened_at: Int, expiry: Int,
           stake: Int, reserve: Int }
```

`reserved` is the sum of the reserves of the open positions. The vault's **net
asset value** is `NAV = liquid + reserved`, where `liquid` is the stablecoin in
the vault UTxO.

Mint redeemer `MintAction`:

| Redeemer | Must hold |
|----------|-----------|
| `Init` | `seed` is spent. Exactly one `VAULT` is minted and nothing else under the policy. An output at the market address (no staking part) holds it with ADA only, the datum `VaultState { 0, 0 }` and no reference script. |
| `Follow` | The vault is among the inputs. The vault's spend action then fixes the exact mint. |

Spend redeemer `MarketAction`. A UTxO with a `VaultState` datum must hold the
state token and is spent with one of the first five actions. A UTxO with a
`PositionState` datum is spent with `Close`. A UTxO without a datum cannot be
spent (reference scripts are stored that way).

Every vault action names the output that continues the vault (`vault_out`).
That output must keep the vault's address, hold the state token, the stablecoin
and ADA only, no less ADA than before, a `VaultState` datum and no reference
script. Below, `liquid'`, `shares'` and `reserved'` are its values.

| Action | Must hold |
|--------|-----------|
| `Deposit { vault_out }` | `reserved' = reserved`. With `amount = liquid' - liquid` and `issued = shares' - shares`: exactly `issued` shares are minted and nothing else. If `shares = 0`: `issued = amount` and `amount >= 1,000,000`. Otherwise `amount > 0`, `issued > 0`, `NAV > 0` and `issued * NAV <= amount * shares`. |
| `Withdraw { vault_out }` | `reserved' = reserved`. With `amount = liquid - liquid'` and `burnt = shares - shares'`: exactly `burnt` shares are burnt and nothing else. `amount > 0`, `0 < burnt <= shares` and `amount * shares <= burnt * NAV`. Either `shares' >= 1,000,000`, or `shares' = 0` and `reserved = 0`. |
| `Open { vault_out, position_out }` | See below. |
| `Settle { vault_out, payouts_from, prices }` | Every price in `prices` is signed by the oracle key. Positions close as described below, each at the price for its `feed` whose `time` is its `expiry`; a position without such a price fails the transaction. A position pays the trader `stake + reserve` if it won, nothing if it lost, and `stake` if the price equals the strike; the rest of `stake + reserve` goes to the vault. |
| `Refund { vault_out, payouts_from }` | The validity range starts at or after `expiry + refund_delay_ms` of every position closed. Each pays the trader `stake` and the vault `reserve`. |
| `Close` | Only for a position input: the vault is among the inputs and position tokens are burnt in the transaction. |

**`Open`** must hold all of:

- The Settings are not paused.
- The oracle's key hash is among the transaction's signatories. The oracle signs
  only transactions whose `strike` is its price at `opened_at`, so the entry
  price is fixed at the quote and cannot be chosen after seeing the market move.
- Exactly one position token is minted and nothing else under the policy.
- `shares' = shares`, `liquid' = liquid - reserve`, `reserved' = reserved + reserve`.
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
takes the next output from `payouts_from` on, which must be at the position's
payout address, hold at least the amount in the stablecoin, and carry the payout
datum inline when there is one. An output is therefore never counted for two
positions. Then:

- At least one position is closed, and exactly that many position tokens are
  burnt and nothing else under the policy.
- `shares' = shares`.
- `liquid' = liquid + (the sum paid to the vault)`.
- `reserved' = reserved - (the sum of the closed positions' reserves)`.

Neither action checks who submits it or whether the protocol is paused.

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
  this address with this datum.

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
| Deposit | vault (`Deposit`), LP's tUSD | `TICK-LP` +issued (`Follow`) | vault, shares to the LP | LP |
| Deposit from an account | vault (`Deposit`), account UTxOs (`Manage`), optionally more of the LP's tUSD | `TICK-LP` +issued (`Follow`) | vault, shares to the LP, optionally a new account UTxO | owner |
| Withdraw | vault (`Withdraw`), LP's shares | `TICK-LP` −burnt (`Follow`) | vault, tUSD to the LP | LP |
| Fund account | trader's tUSD | none | account UTxO with the trader's datum | trader |
| Withdraw from account | account UTxOs (`Manage`) | none | tUSD to the trader, optionally a new account UTxO | owner |
| Open from a wallet | vault (`Open`), trader's tUSD; Settings as reference | `POS` +1 (`Follow`) | vault, position | trader, oracle |
| Open from an account | vault (`Open`), account UTxOs (`Trade`); Settings as reference | `POS` +1 (`Follow`) | vault, position, account change | trading key (or owner), oracle, fee payer |
| Settle | vault (`Settle`), positions (`Close`); Settings as reference | `POS` −n (`Follow`) | vault, one payout per position that pays | keeper |
| Refund | vault (`Refund`), positions (`Close`); Settings as reference | `POS` −n (`Follow`) | vault, one payout per position | keeper |
| Pause, unpause, change parameters | Settings | none | Settings (propose, then apply) | operator |

## Invariants

1. **One vault.** Exactly one `VAULT` token exists, always at the market
   address with a `VaultState` datum.
2. **Positions are fully funded.** Every position UTxO holds `stake + reserve`
   from the moment it opens, so a win can always be paid: the vault can never
   owe more than is already locked.
3. **Reserved is exact.** The vault's `reserved` equals the sum of `reserve`
   over the UTxOs holding a position token.
4. **Exposure is capped** when a position opens: reserves are at most
   `max_exposure_bps` of the net asset value.
5. **Shares never gain from rounding.** A deposit never mints more shares, and
   a withdrawal never pays more, than the net asset value per share allows.
6. **A position ends one of three ways**: at the oracle's price for its feed at
   its expiry, by refund after the delay, or not at all. Nobody, the operator
   included, can take its funds another way.
7. **A trading key cannot withdraw.** Funds leave an account without the
   owner's signature only into positions that pay back into the account.
8. **A pause stops new risk only.** Settling, refunding, withdrawing liquidity
   and withdrawing from accounts work while paused.

## Trust and known limits

- **The oracle is trusted** for prices. A compromised or dishonest oracle key
  can sign a false expiry price, or co-sign trades at a false strike. The loss
  is bounded by what is open: `max_exposure_bps` of the vault on one side, the
  stakes on the other. Replacing the single key with a decentralised price
  proof is confined to `lib/tick/oracle.ak`.
- **The operator is trusted** with the parameters, including the oracle key.
  The Settings instance is launched with no delay between proposing and
  applying a change.
- **If the oracle disappears**, positions are refunded after
  `refund_delay_ms`: traders get their stake, the vault its reserve.
- **Liquidity timing.** Shares are priced at `liquid + reserved`, as if every
  open position were a draw. Someone who knows a round's result before it is
  settled can deposit or withdraw around the settlement and take part of the
  result from the other liquidity providers. The exposure cap bounds the
  amount. A withdrawal delay or pricing shares at the expected value of open
  positions would close this; neither is implemented.
- **The quote is held for a moment.** Between the quote and the signature the
  trader can still walk away, which is a free option on the price for as long
  as the oracle is willing to co-sign that quote. The validator bounds it by
  `max_quote_age_ms`; the operator service holds a quote for a few seconds for
  the trading key and about twenty for a wallet.
- **Contention.** Every deposit, withdrawal, open and close spends the one vault
  UTxO, so they are sequential. The operator service orders them and chains
  transactions on unconfirmed outputs; independent builders must retry.
- **tUSD is a test token** anyone can mint. The market is parameterised over
  the stablecoin; a deployment with real value needs a real one.
- The contracts-library is pre-release and not audited. Neither is this
  protocol.
