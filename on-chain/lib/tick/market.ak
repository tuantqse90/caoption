//// The market script: the liquidity vault, the open positions, the withdrawal
//// requests, the LP share policy and the policy of the position and request
//// tokens. One script plays all the roles, so none of them depends on another
//// script's hash.
////
//// The vault UTxO carries the state token and is where rules are checked: a
//// position or request input just requires the vault to be spent with it,
//// and the vault action validates the whole transaction once.
////
//// One thing does not wait for the vault: a position whose expiry the oracle
//// has priced can be decided on its own (`Decide`). The trader is paid at
//// once, and the vault's part waits in a marked UTxO that a later `Settle`
//// or `Refund` takes in. So nobody can keep a priced position from closing
//// by keeping the vault busy.

use aiken/collection/dict
use aiken/collection/list
use aiken/crypto
use aiken/interval.{Finite}
use aiken/primitive/bytearray
use cardano/address.{Address, Script}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Transaction, ValidityRange,
}
use protocol_settings
use tick/math
use tick/oracle
use tick/types.{
  Cancel, Close, Collect, Decide, DecidedState, Deposit, Follow, Init,
  MarketAction, MarketDatum, MintAction, Open, Payout, Position, PositionState,
  Refund, Request, Settle, SignedPrice, VaultState, Withdraw, WithdrawalState,
}

/// The state token of the vault.
pub const vault_name = "VAULT"

/// The LP share.
pub const share_name = "TICK-LP"

/// The marker of an open position.
pub const position_name = "POS"

/// The marker of a withdrawal request.
pub const request_name = "WDR"

/// The longest feed name a position may carry.
pub const max_feed_length = 32

/// The script's parameters other than its seed.
pub type Config {
  /// The stablecoin stakes, reserves and payouts are in.
  stable_policy: PolicyId,
  stable_name: AssetName,
  /// The contracts-library Settings instance holding the parameters.
  settings_policy: PolicyId,
  settings_token_name: AssetName,
}

/// The end of the validity range. A transaction that can land at any time in
/// the future has none and is refused.
pub fn upper_bound(range: ValidityRange) -> Int {
  expect Finite(time) = range.upper_bound.bound_type
  time
}

/// The start of the validity range; a range open to the past is refused.
pub fn lower_bound(range: ValidityRange) -> Int {
  expect Finite(time) = range.lower_bound.bound_type
  time
}

/// Does the transaction spend from no script but this one? A transaction
/// that pays out is checked by this script alone: with another script among
/// the inputs, say a second instance of this market, one output could pass
/// for what each of them owes the same address.
fn no_other_script(inputs: List<Input>, own_hash: PolicyId) -> Bool {
  list.all(
    inputs,
    fn(input) {
      when input.output.address.payment_credential is {
        Script(hash) -> hash == own_hash
        _ -> True
      }
    },
  )
}

fn has_vault(inputs: List<Input>, policy_id: PolicyId) -> Bool {
  list.any(
    inputs,
    fn(input) {
      assets.quantity_of(input.output.value, policy_id, vault_name) == 1
    },
  )
}

// ----------------------------------------------------------------------- mint

pub fn mint(
  seed: OutputReference,
  redeemer: MintAction,
  policy_id: PolicyId,
  tx: Transaction,
) -> Bool {
  when redeemer is {
    Init -> {
      let seed_spent = list.any(
        tx.inputs,
        fn(input) { input.output_reference == seed },
      )
      let minted = assets.tokens(tx.mint, policy_id) |> dict.to_pairs
      let vault_created = list.any(
        tx.outputs,
        fn(output) { is_new_vault(output, policy_id) },
      )
      and {
        seed_spent?,
        (minted == [Pair(vault_name, 1)])?,
        vault_created?,
      }
    }
    // Shares, position tokens and request tokens move only with the vault,
    // whose action fixes the exact mint.
    Follow -> has_vault(tx.inputs, policy_id)?
  }
}

/// An empty vault at the script's own address, with no staking part, holding
/// the state token and nothing else but ADA.
fn is_new_vault(output: Output, policy_id: PolicyId) -> Bool {
  if output.address == Address(Script(policy_id), None) {
    expect InlineDatum(data) = output.datum
    expect datum: MarketDatum = data
    and {
      datum == VaultState { shares: 0, reserved: 0, fees: 0 },
      assets.without_lovelace(output.value) == assets.from_asset(
        policy_id,
        vault_name,
        1,
      ),
      output.reference_script == None,
    }
  } else {
    False
  }
}

// ---------------------------------------------------------------------- spend

pub fn spend(
  config: Config,
  datum: Option<MarketDatum>,
  action: MarketAction,
  own_ref: OutputReference,
  tx: Transaction,
) -> Bool {
  expect Some(own_input) = transaction.find_input(tx.inputs, own_ref)
  expect Script(own_hash) = own_input.output.address.payment_credential
  when datum is {
    Some(VaultState { shares, reserved, fees }) ->
      vault(
        config,
        own_hash,
        own_input.output,
        shares,
        reserved,
        fees,
        action,
        tx,
      )
    Some(PositionState { position }) ->
      when action is {
        // The vault is spent in this transaction and positions are being
        // closed: `Settle` and `Refund` are the only vault actions that burn
        // a position token, and they account for every position input.
        Close -> and {
            has_vault(tx.inputs, own_hash)?,
            (assets.quantity_of(tx.mint, own_hash, position_name) < 0)?,
          }
        // Or on its own, at the oracle's price for its expiry.
        Decide { price, payout_out, rest_out } ->
          decide(
            config,
            own_hash,
            own_input.output,
            position,
            price,
            payout_out,
            rest_out,
            tx,
          )
        _ -> False
      }
    Some(DecidedState { .. }) ->
      // A decided position leaves only into the vault: `Settle` and `Refund`
      // take in every one among the inputs and burn its token.
      and {
        (action == Close)?,
        has_vault(tx.inputs, own_hash)?,
        (assets.quantity_of(tx.mint, own_hash, position_name) < 0)?,
      }
    Some(WithdrawalState { .. }) ->
      // The same for a withdrawal request: `Withdraw` and `Cancel` are the
      // only vault actions that burn a request token, and they account for
      // every request input.
      and {
        (action == Close)?,
        has_vault(tx.inputs, own_hash)?,
        (assets.quantity_of(tx.mint, own_hash, request_name) < 0)?,
      }
    None -> False
  }
}

/// Decide one position without the vault. The oracle's signed price for the
/// position's feed at its expiry says what the trader gets; it is paid in
/// full where the position says. What is left for the vault stays at the
/// script next to the position token, under a datum that keeps the reserve to
/// release, until a vault action takes it in.
///
/// The position is the only script input of the transaction, so the vault is
/// not in it, no output can serve two positions, of this market or of
/// another, and nothing is minted or burnt: the token it holds is the one
/// that ends in the output checked here.
fn decide(
  config: Config,
  own_hash: PolicyId,
  own_output: Output,
  position: Position,
  price: SignedPrice,
  payout_out: Int,
  rest_out: Int,
  tx: Transaction,
) -> Bool {
  let params = protocol_settings.read(
    tx,
    config.settings_policy,
    config.settings_token_name,
  )
  let (to_trader, to_vault) = math.outcome(
    position.side,
    position.strike,
    price.price,
    position.stake,
    position.reserve,
  )
  expect Some(rest) = list.at(tx.outputs, rest_out)
  expect InlineDatum(data) = rest.datum
  expect datum: MarketDatum = data
  let holds = assets.from_asset(own_hash, position_name, 1)
    |> assets.add(config.stable_policy, config.stable_name, to_vault)
  let alone = list.count(
    tx.inputs,
    fn(input) {
      when input.output.address.payment_credential is {
        Script(_) -> True
        _ -> False
      }
    },
  ) == 1
  and {
    // A UTxO with a position datum and no position token is not a position.
    (assets.quantity_of(own_output.value, own_hash, position_name) == 1)?,
    alone?,
    (assets.tokens(tx.mint, own_hash) == dict.empty)?,
    // The oracle's price, for this feed, at this expiry.
    oracle.verify(params.oracle, price)?,
    (price.feed == position.feed)?,
    (price.time == position.expiry)?,
    // The trader's part.
    or {
      to_trader == 0,
      pays_at(config, tx.outputs, payout_out, position.payout, to_trader),
    }?,
    // The vault's part: at this script, the marker and exactly what is owed.
    (rest.address == own_output.address)?,
    (rest.reference_script == None)?,
    (datum == DecidedState { reserve: position.reserve })?,
    (assets.without_lovelace(rest.value) == holds)?,
  }
}

/// The vault as it is after the transaction: (liquid, shares, reserved,
/// fees). The output keeps the address, holds the state token, the stablecoin
/// and ADA only, and no less ADA than before. Of the stablecoin it holds,
/// `fees` is the protocol's and `liquid` is the rest; neither is negative.
fn next_state(
  config: Config,
  own_hash: PolicyId,
  own_output: Output,
  outputs: List<Output>,
  index: Int,
) -> (Int, Int, Int, Int) {
  expect Some(output) = list.at(outputs, index)
  expect InlineDatum(data) = output.datum
  expect datum: MarketDatum = data
  expect VaultState { shares, reserved, fees } = datum
  let held = assets.quantity_of(
    output.value,
    config.stable_policy,
    config.stable_name,
  )
  let liquid = held - fees
  let expected = assets.from_asset(own_hash, vault_name, 1)
    |> assets.add(config.stable_policy, config.stable_name, held)
  expect and {
      (output.address == own_output.address)?,
      (output.reference_script == None)?,
      (assets.without_lovelace(output.value) == expected)?,
      (assets.lovelace_of(output.value) >= assets.lovelace_of(own_output.value))?,
      (fees >= 0)?,
      (liquid >= 0)?,
    }
  (liquid, shares, reserved, fees)
}

/// The same, for an action that leaves the protocol's fees alone: it fails
/// unless they are still `fees`. Returns (liquid, shares, reserved).
fn next_vault(
  config: Config,
  own_hash: PolicyId,
  own_output: Output,
  outputs: List<Output>,
  index: Int,
  fees: Int,
) -> (Int, Int, Int) {
  let (liquid, shares, reserved, next_fees) = next_state(
    config,
    own_hash,
    own_output,
    outputs,
    index,
  )
  expect (next_fees == fees)?
  (liquid, shares, reserved)
}

fn vault(
  config: Config,
  own_hash: PolicyId,
  own_output: Output,
  shares: Int,
  reserved: Int,
  fees: Int,
  action: MarketAction,
  tx: Transaction,
) -> Bool {
  // A UTxO with a vault datum and no state token is not the vault.
  expect assets.quantity_of(own_output.value, own_hash, vault_name) == 1
  // What the vault holds, less the fees it keeps for the protocol.
  let liquid = assets.quantity_of(
    own_output.value,
    config.stable_policy,
    config.stable_name,
  ) - fees
  let nav = liquid + reserved
  let minted = assets.tokens(tx.mint, own_hash) |> dict.to_pairs
  when action is {
    Deposit { vault_out } -> {
      let params = protocol_settings.read(
        tx,
        config.settings_policy,
        config.settings_token_name,
      )
      let (next_liquid, next_shares, next_reserved) = next_vault(
        config,
        own_hash,
        own_output,
        tx.outputs,
        vault_out,
        fees,
      )
      let amount = next_liquid - liquid
      let issued = next_shares - shares
      // Shares are bought at the entry price: every open position counts as
      // won, so a deposit cannot buy a gain that is about to be booked.
      let ask = math.entry_nav(liquid, reserved, params.payout_min_bps)
      and {
        (next_reserved == reserved)?,
        (minted == [Pair(share_name, issued)])?,
        math.deposit_ok(ask, shares, amount, issued)?,
      }
    }

    Request { vault_out, request_out } -> {
      let params = protocol_settings.read(
        tx,
        config.settings_policy,
        config.settings_token_name,
      )
      let (next_liquid, next_shares, next_reserved) = next_vault(
        config,
        own_hash,
        own_output,
        tx.outputs,
        vault_out,
        fees,
      )
      expect Some(output) = list.at(tx.outputs, request_out)
      expect InlineDatum(data) = output.datum
      expect datum: MarketDatum = data
      expect WithdrawalState { withdrawal } = datum
      let holds = assets.from_asset(own_hash, request_name, 1)
        |> assets.add(own_hash, share_name, withdrawal.shares)
      let latest = upper_bound(tx.validity_range)
      and {
        // The vault itself does not move.
        (next_liquid == liquid)?,
        (next_shares == shares)?,
        (next_reserved == reserved)?,
        (minted == [Pair(request_name, 1)])?,
        // The request: at this script, the marker and exactly its shares.
        (output.address == own_output.address)?,
        (output.reference_script == None)?,
        (assets.without_lovelace(output.value) == holds)?,
        (withdrawal.shares >= math.min_shares)?,
        (withdrawal.payout.address.payment_credential != Script(own_hash))?,
        // It waits the whole delay, counted from the last moment this
        // transaction can land.
        (withdrawal.claimable_at >= latest + params.withdraw_delay_ms)?,
      }
    }

    Withdraw { vault_out, payouts_from } -> {
      let params = protocol_settings.read(
        tx,
        config.settings_policy,
        config.settings_token_name,
      )
      let (next_liquid, next_shares, next_reserved) = next_vault(
        config,
        own_hash,
        own_output,
        tx.outputs,
        vault_out,
        fees,
      )
      let earliest = lower_bound(tx.validity_range)
      // With little at stake the exit price is close to the share price and
      // anyone may pay a due request. With more, its owner decides: nobody
      // can open positions to push the price down and then pay them out.
      let unsigned = math.quiet(liquid, reserved, params.auto_pay_max_bps)
      let (paid, burnt, count) = pay_requests(
        config,
        own_hash,
        tx.inputs,
        list.drop(tx.outputs, payouts_from),
        Due { earliest, unsigned, signatories: tx.extra_signatories },
        liquid,
        shares,
        (0, 0, 0),
      )
      and {
        (count > 0)?,
        // Exactly the requests' shares and markers are burnt. The ledger
        // orders asset names; either order is the same mint.
        or {
          minted == [Pair(share_name, -burnt), Pair(request_name, -count)],
          minted == [Pair(request_name, -count), Pair(share_name, -burnt)],
        }?,
        (next_reserved == reserved)?,
        (next_shares == shares - burnt)?,
        (next_liquid == liquid - paid)?,
        // Either enough shares stay, or the vault empties with nothing at
        // risk, so open positions never settle into a vault without owners.
        (next_shares >= math.min_shares || next_shares == 0 && reserved == 0)?,
        // Nothing else is paid out of these outputs.
        no_other_script(tx.inputs, own_hash)?,
      }
    }

    Cancel { vault_out } -> {
      let (next_liquid, next_shares, next_reserved) = next_vault(
        config,
        own_hash,
        own_output,
        tx.outputs,
        vault_out,
        fees,
      )
      let count = cancel_requests(own_hash, tx.inputs, tx.extra_signatories, 0)
      and {
        (count > 0)?,
        (minted == [Pair(request_name, -count)])?,
        (next_liquid == liquid)?,
        (next_shares == shares)?,
        (next_reserved == reserved)?,
      }
    }

    Open { vault_out, position_out } -> {
      let params = protocol_settings.read(
        tx,
        config.settings_policy,
        config.settings_token_name,
      )
      let (next_liquid, next_shares, next_reserved, next_fees) = next_state(
        config,
        own_hash,
        own_output,
        tx.outputs,
        vault_out,
      )
      expect Some(output) = list.at(tx.outputs, position_out)
      expect InlineDatum(data) = output.datum
      expect datum: MarketDatum = data
      expect PositionState { position } = datum
      let  
          Position {
            payout,
            feed,
            strike,
            opened_at,
            expiry,
            stake,
            reserve,
            ..
          }
        = position
      let holds = assets.from_asset(own_hash, position_name, 1)
        |> assets.add(config.stable_policy, config.stable_name, stake + reserve)
      // What the protocol takes of this stake.
      let fee = math.protocol_fee(stake, params.protocol_fee_bps)
      let latest = upper_bound(tx.validity_range)
      and {
        (!params.pause_protocol)?,
        // The oracle signs the transaction: its strike is the oracle's price
        // at `opened_at`.
        list.has(tx.extra_signatories, crypto.blake2b_224(params.oracle))?,
        (minted == [Pair(position_name, 1)])?,
        // The vault moves exactly the reserve into the position, and sets
        // exactly the protocol's fee aside. The fee stays in the vault's
        // UTxO until it is collected, and counts for nothing in its worth.
        (next_shares == shares)?,
        (next_liquid == liquid - reserve - fee)?,
        (next_reserved == reserved + reserve)?,
        (next_fees == fees + fee)?,
        math.fee_ok(stake, reserve, fee, params.protocol_fee_bps)?,
        math.exposure_ok(next_reserved, nav, params.max_exposure_bps)?,
        // The position: at this script, the marker, stake and reserve.
        (output.address == own_output.address)?,
        (output.reference_script == None)?,
        (assets.without_lovelace(output.value) == holds)?,
        (payout.address.payment_credential != Script(own_hash))?,
        (stake >= params.min_stake)?,
        (stake <= params.max_stake)?,
        math.reserve_ok(
          stake,
          reserve,
          params.payout_min_bps,
          params.payout_max_bps,
        )?,
        (strike > 0)?,
        (bytearray.length(feed) > 0)?,
        (bytearray.length(feed) <= max_feed_length)?,
        // Timing: the quote is fresh when the transaction lands, it lands
        // before the expiry, and the expiry is neither too close nor too far.
        (opened_at <= latest)?,
        (latest - opened_at <= params.max_quote_age_ms)?,
        (latest <= expiry)?,
        (expiry - opened_at >= params.min_lead_ms)?,
        (expiry - opened_at <= params.max_duration_ms)?,
      }
    }

    Settle { vault_out, payouts_from, prices } -> {
      let params = protocol_settings.read(
        tx,
        config.settings_policy,
        config.settings_token_name,
      )
      expect
        list.all(prices, fn(signed) { oracle.verify(params.oracle, signed) })
      let resolve = fn(position: Position) {
        expect Some(price) = oracle.price_at(
          prices,
          position.feed,
          position.expiry,
        )
        math.outcome(
          position.side,
          position.strike,
          price,
          position.stake,
          position.reserve,
        )
      }
      close(
        config,
        own_hash,
        own_output,
        (liquid, shares, reserved, fees),
        minted,
        vault_out,
        payouts_from,
        resolve,
        tx,
      )
    }

    Refund { vault_out, payouts_from } -> {
      let params = protocol_settings.read(
        tx,
        config.settings_policy,
        config.settings_token_name,
      )
      let earliest = lower_bound(tx.validity_range)
      let resolve = fn(position: Position) {
        expect earliest >= position.expiry + params.refund_delay_ms
        (position.stake, position.reserve)
      }
      close(
        config,
        own_hash,
        own_output,
        (liquid, shares, reserved, fees),
        minted,
        vault_out,
        payouts_from,
        resolve,
        tx,
      )
    }

    // The protocol takes fees it is owed. Nothing that is the providers'
    // moves, and nothing rides along: with no mint, no position and no
    // request can be spent in this transaction.
    Collect { vault_out } -> {
      let params = protocol_settings.read(
        tx,
        config.settings_policy,
        config.settings_token_name,
      )
      let (next_liquid, next_shares, next_reserved, next_fees) = next_state(
        config,
        own_hash,
        own_output,
        tx.outputs,
        vault_out,
      )
      and {
        list.has(tx.extra_signatories, params.treasury)?,
        (minted == [])?,
        (next_liquid == liquid)?,
        (next_shares == shares)?,
        (next_reserved == reserved)?,
        // Something is taken; `next_state` keeps what is left from going
        // below zero.
        (next_fees < fees)?,
      }
    }

    // Redeemers of a position or request input, never of the vault.
    Close -> False
    Decide { .. } -> False
  }
}

/// Close every position input: `resolve` says what each open one pays the
/// trader and the vault, and a decided one gives the vault what it holds. The
/// vault takes exactly its part, releases the reserves, and every position
/// token is burnt.
fn close(
  config: Config,
  own_hash: PolicyId,
  own_output: Output,
  before: (Int, Int, Int, Int),
  minted: Pairs<AssetName, Int>,
  vault_out: Int,
  payouts_from: Int,
  resolve: fn(Position) -> (Int, Int),
  tx: Transaction,
) -> Bool {
  let (liquid, shares, reserved, fees) = before
  let (next_liquid, next_shares, next_reserved) = next_vault(
    config,
    own_hash,
    own_output,
    tx.outputs,
    vault_out,
    fees,
  )
  let (to_vault, released, count) = close_positions(
    config,
    own_hash,
    tx.inputs,
    list.drop(tx.outputs, payouts_from),
    resolve,
    (0, 0, 0),
  )
  and {
    (count > 0)?,
    (minted == [Pair(position_name, -count)])?,
    (next_shares == shares)?,
    (next_liquid == liquid + to_vault)?,
    (next_reserved == reserved - released)?,
    // Nothing else is paid out of these outputs.
    no_other_script(tx.inputs, own_hash)?,
  }
}

/// Walk the inputs. Each position (an input at this script holding a position
/// token) that pays its trader takes the next payout output, so no output
/// serves two positions. A position already decided has paid its trader: the
/// vault takes what it holds. Returns (to the vault, reserves released,
/// positions).
fn close_positions(
  config: Config,
  own_hash: PolicyId,
  inputs: List<Input>,
  payouts: List<Output>,
  resolve: fn(Position) -> (Int, Int),
  totals: (Int, Int, Int),
) -> (Int, Int, Int) {
  when inputs is {
    [] -> totals
    [input, ..rest] ->
      if assets.quantity_of(input.output.value, own_hash, position_name) == 1 {
        expect InlineDatum(data) = input.output.datum
        expect datum: MarketDatum = data
        let (vault_total, released, count) = totals
        when datum is {
          PositionState { position } -> {
            let (to_trader, to_vault) = resolve(position)
            let next = (
              vault_total + to_vault,
              released + position.reserve,
              count + 1,
            )
            if to_trader > 0 {
              expect [output, ..others] = payouts
              expect pays(config, output, position.payout, to_trader)
              close_positions(config, own_hash, rest, others, resolve, next)
            } else {
              close_positions(config, own_hash, rest, payouts, resolve, next)
            }
          }
          DecidedState { reserve } -> {
            let held = assets.quantity_of(
              input.output.value,
              config.stable_policy,
              config.stable_name,
            )
            close_positions(
              config,
              own_hash,
              rest,
              payouts,
              resolve,
              (vault_total + held, released + reserve, count + 1),
            )
          }
          _ -> fail
        }
      } else {
        close_positions(config, own_hash, rest, payouts, resolve, totals)
      }
  }
}

/// What decides whether a request may be paid in this transaction.
type Due {
  /// The start of the validity range.
  earliest: Int,
  /// Whether requests may be paid without their owner's signature.
  unsigned: Bool,
  signatories: List<ByteArray>,
}

/// Walk the inputs. Each withdrawal request (an input holding a request
/// token) must be due and takes the next payout output, which pays it its
/// part of what is free. Returns (paid, shares to burn, requests).
fn pay_requests(
  config: Config,
  own_hash: PolicyId,
  inputs: List<Input>,
  payouts: List<Output>,
  due: Due,
  liquid: Int,
  shares: Int,
  totals: (Int, Int, Int),
) -> (Int, Int, Int) {
  when inputs is {
    [] -> totals
    [input, ..rest] ->
      if assets.quantity_of(input.output.value, own_hash, request_name) == 1 {
        expect InlineDatum(data) = input.output.datum
        expect datum: MarketDatum = data
        expect WithdrawalState { withdrawal } = datum
        let amount = math.claim_amount(liquid, shares, withdrawal.shares)
        expect [output, ..others] = payouts
        expect and {
            (withdrawal.claimable_at <= due.earliest)?,
            (due.unsigned || list.has(due.signatories, withdrawal.owner))?,
            // Shares are never burnt for nothing.
            (amount > 0)?,
            pays(config, output, withdrawal.payout, amount)?,
          }
        let (paid, burnt, count) = totals
        pay_requests(
          config,
          own_hash,
          rest,
          others,
          due,
          liquid,
          shares,
          (paid + amount, burnt + withdrawal.shares, count + 1),
        )
      } else {
        pay_requests(
          config,
          own_hash,
          rest,
          payouts,
          due,
          liquid,
          shares,
          totals,
        )
      }
  }
}

/// Walk the inputs. Each withdrawal request must be signed for by its owner.
/// Returns how many there are.
fn cancel_requests(
  own_hash: PolicyId,
  inputs: List<Input>,
  signatories: List<ByteArray>,
  count: Int,
) -> Int {
  when inputs is {
    [] -> count
    [input, ..rest] ->
      if assets.quantity_of(input.output.value, own_hash, request_name) == 1 {
        expect InlineDatum(data) = input.output.datum
        expect datum: MarketDatum = data
        expect WithdrawalState { withdrawal } = datum
        expect list.has(signatories, withdrawal.owner)
        cancel_requests(own_hash, rest, signatories, count + 1)
      } else {
        cancel_requests(own_hash, rest, signatories, count)
      }
  }
}

/// Does the output at `index` pay `amount` to `target`?
fn pays_at(
  config: Config,
  outputs: List<Output>,
  index: Int,
  target: Payout,
  amount: Int,
) -> Bool {
  expect Some(output) = list.at(outputs, index)
  pays(config, output, target, amount)
}

/// Does `output` pay `amount` to `target`? It holds the stablecoin and ADA
/// only and carries no script, so whoever submits can attach nothing that
/// makes it costly to spend or that an application would set aside.
fn pays(config: Config, output: Output, target: Payout, amount: Int) -> Bool {
  let paid = assets.quantity_of(
    output.value,
    config.stable_policy,
    config.stable_name,
  )
  and {
    (output.address == target.address)?,
    (paid >= amount)?,
    (assets.without_lovelace(output.value) == assets.from_asset(
      config.stable_policy,
      config.stable_name,
      paid,
    ))?,
    (output.reference_script == None)?,
    when target.datum is {
      Some(data) -> (output.datum == InlineDatum(data))?
      None -> True
    },
  }
}
