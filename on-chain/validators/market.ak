//// The market: vault, positions, LP shares and position tokens under one
//// script hash. The rules are in `lib/tick/market.ak`.

use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{OutputReference, Transaction}
use tick/market as rules
use tick/types.{MarketAction, MarketDatum, MintAction}

validator market(
  seed: OutputReference,
  stable_policy: PolicyId,
  stable_name: AssetName,
  settings_policy: PolicyId,
  settings_token_name: AssetName,
) {
  mint(redeemer: MintAction, policy_id: PolicyId, tx: Transaction) {
    rules.mint(seed, redeemer, policy_id, tx)
  }

  spend(
    datum: Option<MarketDatum>,
    redeemer: MarketAction,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    rules.spend(
      rules.Config {
        stable_policy,
        stable_name,
        settings_policy,
        settings_token_name,
      },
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
