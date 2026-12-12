//// The market script: the liquidity vault, the open positions, the LP share
//// policy and the position token policy. One script plays all four roles, so
//// none of them depends on another script's hash.
////
//// The vault UTxO carries the state token and is the only place where rules
//// are checked: a position input just requires the vault to be spent with it,
//// and the vault action validates the whole transaction once.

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
  Close, Deposit, Follow, Init, MarketAction, MarketDatum, MintAction, Open,
  Payout, Position, PositionState, Refund, Settle, VaultState, Withdraw,
}

/// The state token of the vault.
pub const vault_name = "VAULT"

/// The LP share.
pub const share_name = "TICK-LP"

/// The marker of an open position.
pub const position_name = "POS"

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
    // Shares and position tokens move only with the vault, whose action
    // fixes the exact mint.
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
      datum == VaultState { shares: 0, reserved: 0 },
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
    Some(VaultState { shares, reserved }) ->
      vault(config, own_hash, own_input.output, shares, reserved, action, tx)
    Some(PositionState { .. }) ->
      // The vault is spent in this transaction and positions are being
      // closed: `Settle` and `Refund` are the only vault actions that burn a
      // position token, and they account for every position input.
      and {
        (action == Close)?,
        has_vault(tx.inputs, own_hash)?,
        (assets.quantity_of(tx.mint, own_hash, position_name) < 0)?,
      }
    None -> False
  }
}

/// The vault as it is after the transaction: (liquid, shares, reserved).
/// The output keeps the address, holds the state token, the stablecoin and
/// ADA only, and no less ADA than before.
fn next_vault(
  config: Config,
  own_hash: PolicyId,
  own_output: Output,
  outputs: List<Output>,
  index: Int,
) -> (Int, Int, Int) {
  expect Some(output) = list.at(outputs, index)
  expect InlineDatum(data) = output.datum
  expect datum: MarketDatum = data
  expect VaultState { shares, reserved } = datum
  let liquid = assets.quantity_of(
    output.value,
    config.stable_policy,
    config.stable_name,
  )
  let expected = assets.from_asset(own_hash, vault_name, 1)
    |> assets.add(config.stable_policy, config.stable_name, liquid)
  expect and {
      (output.address == own_output.address)?,
      (output.reference_script == None)?,
      (assets.without_lovelace(output.value) == expected)?,
      (assets.lovelace_of(output.value) >= assets.lovelace_of(own_output.value))?,
    }
  (liquid, shares, reserved)
}

fn vault(
  config: Config,
  own_hash: PolicyId,
  own_output: Output,
  shares: Int,
  reserved: Int,
  action: MarketAction,
  tx: Transaction,
) -> Bool {
  // A UTxO with a vault datum and no state token is not the vault.
  expect assets.quantity_of(own_output.value, own_hash, vault_name) == 1
  let liquid = assets.quantity_of(
    own_output.value,
    config.stable_policy,
    config.stable_name,
  )
  let nav = liquid + reserved
  let minted = assets.tokens(tx.mint, own_hash) |> dict.to_pairs
  when action is {
    Deposit { vault_out } -> {
      let (next_liquid, next_shares, next_reserved) = next_vault(
        config,
        own_hash,
        own_output,
        tx.outputs,
        vault_out,
      )
      let amount = next_liquid - liquid
      let issued = next_shares - shares
      and {
        (next_reserved == reserved)?,
        (minted == [Pair(share_name, issued)])?,
        math.deposit_ok(nav, shares, amount, issued)?,
      }
    }

    Withdraw { vault_out } -> {
      let (next_liquid, next_shares, next_reserved) = next_vault(
        config,
        own_hash,
        own_output,
        tx.outputs,
        vault_out,
      )
      let amount = liquid - next_liquid
      let burnt = shares - next_shares
      and {
        (next_reserved == reserved)?,
        (minted == [Pair(share_name, -burnt)])?,
        math.withdraw_ok(nav, shares, amount, burnt)?,
        // Either enough shares stay, or the vault empties with nothing at
        // risk, so open positions never settle into a vault without owners.
        (next_shares >= math.min_shares || next_shares == 0 && reserved == 0)?,
      }
    }

    Open { vault_out, position_out } -> {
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
      let latest = upper_bound(tx.validity_range)
      and {
        (!params.pause_protocol)?,
        // The oracle signs the transaction: its strike is the oracle's price
        // at `opened_at`.
        list.has(tx.extra_signatories, crypto.blake2b_224(params.oracle))?,
        (minted == [Pair(position_name, 1)])?,
        // The vault moves exactly the reserve into the position.
        (next_shares == shares)?,
        (next_liquid == liquid - reserve)?,
        (next_reserved == reserved + reserve)?,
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
        (liquid, shares, reserved),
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
        (liquid, shares, reserved),
        minted,
        vault_out,
        payouts_from,
        resolve,
        tx,
      )
    }

    Close -> False
  }
}

/// Close every position input: `resolve` says what each pays the trader and
/// the vault. The vault takes exactly its part, releases the reserves, and
/// every position token is burnt.
fn close(
  config: Config,
  own_hash: PolicyId,
  own_output: Output,
  before: (Int, Int, Int),
  minted: Pairs<AssetName, Int>,
  vault_out: Int,
  payouts_from: Int,
  resolve: fn(Position) -> (Int, Int),
  tx: Transaction,
) -> Bool {
  let (liquid, shares, reserved) = before
  let (next_liquid, next_shares, next_reserved) = next_vault(
    config,
    own_hash,
    own_output,
    tx.outputs,
    vault_out,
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
  }
}

/// Walk the inputs. Each position (an input at this script holding a position
/// token) that pays its trader takes the next payout output, so no output
/// serves two positions. Returns (to the vault, reserves released, positions).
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
        expect PositionState { position } = datum
        let (to_trader, to_vault) = resolve(position)
        let (vault_total, released, count) = totals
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
      } else {
        close_positions(config, own_hash, rest, payouts, resolve, totals)
      }
  }
}

fn pays(config: Config, output: Output, target: Payout, amount: Int) -> Bool {
  and {
    (output.address == target.address)?,
    (assets.quantity_of(output.value, config.stable_policy, config.stable_name) >= amount)?,
    when target.datum is {
      Some(data) -> (output.datum == InlineDatum(data))?
      None -> True
    },
  }
}
