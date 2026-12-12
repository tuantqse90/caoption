//// tUSD, the test stablecoin of the protocol: a faucet anyone can mint from.
//// It has no value and exists so the protocol can be tried on a testnet.

use aiken/collection/dict
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{Transaction, placeholder}

/// The most one transaction may mint: 10,000 tUSD (6 decimals).
pub const faucet_limit = 10_000_000_000

validator tusd(name: AssetName) {
  mint(_redeemer: Data, policy_id: PolicyId, tx: Transaction) {
    // One asset name only, at most the faucet limit; burning is free.
    when assets.tokens(tx.mint, policy_id) |> dict.to_pairs is {
      [Pair(minted_name, quantity)] ->
        (minted_name == name)? && (quantity <= faucet_limit)?
      _ -> False
    }
  }

  else(_) {
    fail
  }
}

const policy: PolicyId =
  #"a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1"

fn minting(name: AssetName, quantity: Int) -> Transaction {
  Transaction { ..placeholder, mint: assets.from_asset(policy, name, quantity) }
}

test mints_up_to_the_limit() {
  tusd.mint("tUSD", Void, policy, minting("tUSD", faucet_limit))
}

test burns_any_amount() {
  tusd.mint("tUSD", Void, policy, minting("tUSD", -50_000_000_000))
}

test refuses_more_than_the_limit() {
  !tusd.mint("tUSD", Void, policy, minting("tUSD", faucet_limit + 1))
}

test refuses_another_asset_name() {
  !tusd.mint("tUSD", Void, policy, minting("USDC", 1))
}

test refuses_two_asset_names() {
  let tx = Transaction {
    ..placeholder,
    mint: assets.from_asset(policy, "tUSD", 1)
      |> assets.add(policy, "tUSE", 1),
  }
  !tusd.mint("tUSD", Void, policy, tx)
}
