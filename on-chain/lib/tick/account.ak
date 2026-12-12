//// The trading account: funds a trader has set aside so that a key in their
//// browser can place trades without a wallet popup.
////
//// A trader's balance is every UTxO at the account script that carries their
//// datum. Settlement pays wins into a new UTxO with the same datum, so it
//// never contends with the trader's next tap.

use aiken/collection/list
use cardano/address.{Script}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{InlineDatum, Output, OutputReference, Transaction}
use tick/market
use tick/types.{
  Account, AccountAction, Manage, MarketDatum, Payout, PositionState, Trade,
}

pub fn spend(
  market_hash: PolicyId,
  stable_policy: PolicyId,
  stable_name: AssetName,
  datum: Option<Account>,
  action: AccountAction,
  own_ref: OutputReference,
  tx: Transaction,
) -> Bool {
  expect Some(account) = datum
  let signed_by = fn(key) { list.has(tx.extra_signatories, key) }
  when action is {
    // The owner does as they like with their own funds.
    Manage -> signed_by(account.owner)?
    Trade -> {
      expect Some(own_input) = transaction.find_input(tx.inputs, own_ref)
      let own = own_input.output
      expect InlineDatum(own_datum) = own.datum
      let is_own = fn(output: Output) {
        output.address == own.address && output.datum == own.datum
      }
      // What leaves: every input of this account, by its datum. Summing over
      // all of them, and not just this one, means two inputs cannot both
      // count the same output.
      let (stable_in, ada_in) = list.foldl(
        tx.inputs,
        (0, 0),
        fn(input, total) {
          if is_own(input.output) {
            add(total, input.output, stable_policy, stable_name)
          } else {
            total
          }
        },
      )
      // What comes back: outputs with the same address and datum, holding
      // only the stablecoin and ADA.
      let (stable_out, ada_out) = list.foldl(
        tx.outputs,
        (0, 0),
        fn(output, total) {
          if is_own(output) {
            expect is_plain(output, stable_policy, stable_name)
            add(total, output, stable_policy, stable_name)
          } else {
            total
          }
        },
      )
      // What is staked: positions the market accepted in this transaction
      // (they hold its position token) that are this owner's and pay back
      // to this very account. The token under any other datum is a position
      // decided without the vault: a trade never rides with one, and the
      // transaction fails.
      let back_here = Payout { address: own.address, datum: Some(own_datum) }
      let staked = list.foldl(
        tx.outputs,
        0,
        fn(output, total) {
          if output.address.payment_credential == Script(market_hash) && assets.quantity_of(
            output.value,
            market_hash,
            market.position_name,
          ) == 1 {
            expect InlineDatum(data) = output.datum
            expect market_datum: MarketDatum = data
            expect PositionState { position } = market_datum
            if position.owner == account.owner && position.payout == back_here {
              total + position.stake
            } else {
              total
            }
          } else {
            total
          }
        },
      )
      let authorised = signed_by(account.owner) || signed_by(account.session) && market.upper_bound(
        tx.validity_range,
      ) <= account.session_expiry
      and {
        authorised?,
        (staked > 0)?,
        (stable_out + staked >= stable_in)?,
        (ada_out >= ada_in)?,
      }
    }
  }
}

fn add(
  total: (Int, Int),
  output: Output,
  stable_policy: PolicyId,
  stable_name: AssetName,
) -> (Int, Int) {
  (
    total.1st + assets.quantity_of(output.value, stable_policy, stable_name),
    total.2nd + assets.lovelace_of(output.value),
  )
}

/// Only ADA and the stablecoin, and no reference script: nothing a trading
/// key could attach to make the output costly or impossible to spend.
fn is_plain(
  output: Output,
  stable_policy: PolicyId,
  stable_name: AssetName,
) -> Bool {
  let stable = assets.quantity_of(output.value, stable_policy, stable_name)
  and {
    assets.without_lovelace(output.value) == assets.from_asset(
      stable_policy,
      stable_name,
      stable,
    ),
    output.reference_script == None,
  }
}
