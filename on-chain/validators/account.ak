//// The trading account. The rules are in `lib/tick/account.ak`.

use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{OutputReference, Transaction}
use tick/account as rules
use tick/types.{Account, AccountAction}

validator account(
  market_hash: PolicyId,
  stable_policy: PolicyId,
  stable_name: AssetName,
) {
  spend(
    datum: Option<Account>,
    redeemer: AccountAction,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    rules.spend(
      market_hash,
      stable_policy,
      stable_name,
      datum,
      redeemer,
      own_ref,
      tx,
    )
  }

  else(_) {
    fail
  }
}
