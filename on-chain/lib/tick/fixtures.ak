//// Shared values for the validator tests: fixed hashes, default parameters and
//// builders for the UTxOs the protocol uses. Not part of any validator.

use aiken/crypto.{VerificationKey, VerificationKeyHash}
use aiken/interval
use cardano/address.{Address}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction, placeholder,
}
use contracts_library/settings/types.{SettingsDatum} as settings_types
use protocol_settings.{ProtocolSettings}
use tick/market.{Config}
use tick/types.{
  Account, DecidedState, Higher, Params, Payout, Position, PositionState, Side,
  SignedPrice, VaultState, Withdrawal, WithdrawalState,
}

pub const market_hash: PolicyId =
  #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

pub const account_hash: PolicyId =
  #"dddddddddddddddddddddddddddddddddddddddddddddddddddddddd"

pub const stable_policy: PolicyId =
  #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

pub const stable_name: AssetName = "tUSD"

pub const settings_policy: PolicyId =
  #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

pub const settings_name: AssetName = "settings"

pub const owner: VerificationKeyHash =
  #"01010101010101010101010101010101010101010101010101010101"

pub const session: VerificationKeyHash =
  #"02020202020202020202020202020202020202020202020202020202"

pub const stranger: VerificationKeyHash =
  #"03030303030303030303030303030303030303030303030303030303"

/// The key that collects the protocol's fees.
pub const treasury: VerificationKeyHash =
  #"04040404040404040404040404040404040404040404040404040404"

/// The oracle key of the signed test prices below: the Ed25519 key whose seed
/// is 32 bytes of 0x07.
pub const oracle_key: VerificationKey =
  #"ea4a6c63e29c520abef5507b132ec5f9954776aebebe7b92421eea691446d22c"

/// The quote time, the expiry three minutes later, and the end of the
/// validity range of the opening transaction.
pub const opened_at = 1_800_000_000_000

pub const expiry = 1_800_000_180_000

pub const lands_by = 1_800_000_060_000

pub const strike = 45_210_000

pub const stake = 10_000_000

pub const reserve = 8_000_000

/// ADA/USD at the expiry, signed by the oracle key: above the strike, below
/// it, and exactly on it.
pub const price_above =
  SignedPrice {
    feed: "ADA/USD",
    time: 1_800_000_180_000,
    price: 45_300_000,
    signature: #"6ab5dd3725b1c68cc9a342ab07fe58f8c87854f285fa513f4fe0de2fc9cb236bb3f5de82a84db290782124ebe38e315ff375ac76332a2e39a92cb8d9c4b7fc0a",
  }

pub const price_below =
  SignedPrice {
    feed: "ADA/USD",
    time: 1_800_000_180_000,
    price: 45_100_000,
    signature: #"c61227e06f696f3139287c804b1f897055392130a5abd0f2de20f4b561bd7d846e09bc4c1201d0b77933e24a4b29d65bc6b788d82e5db8798f5da30e37196c09",
  }

pub const price_equal =
  SignedPrice {
    feed: "ADA/USD",
    time: 1_800_000_180_000,
    price: 45_210_000,
    signature: #"c4045a613a8bd734c17f624b63ad5ae4508a0ba2e76e790659ea7572de48b73a328938c237c9ee47c02665af04189d845eb9271d6115f0edadabab49fd658a0a",
  }

pub fn config() -> Config {
  Config {
    stable_policy,
    stable_name,
    settings_policy,
    settings_token_name: settings_name,
  }
}

pub fn params() -> Params {
  Params {
    pause_protocol: False,
    oracle: oracle_key,
    payout_min_bps: 7_000,
    payout_max_bps: 9_000,
    min_stake: 1_000_000,
    max_stake: 1_000_000_000,
    max_exposure_bps: 2_500,
    min_lead_ms: 30_000,
    max_duration_ms: 3_600_000,
    max_quote_age_ms: 120_000,
    refund_delay_ms: 600_000,
    withdraw_delay_ms: 1_800_000,
    auto_pay_max_bps: 100,
    // No fee by default: the tests of the fee turn it on (`fee_test.ak`).
    protocol_fee_bps: 0,
    treasury,
  }
}

pub fn oracle_hash() -> VerificationKeyHash {
  crypto.blake2b_224(oracle_key)
}

pub fn ref(index: Int) -> OutputReference {
  OutputReference {
    transaction_id: #"0000000000000000000000000000000000000000000000000000000000000000",
    output_index: index,
  }
}

pub fn input(index: Int, output: Output) -> Input {
  Input { output_reference: ref(index), output }
}

pub fn market_address() -> Address {
  address.from_script(market_hash)
}

pub fn account_address() -> Address {
  address.from_script(account_hash)
}

pub fn wallet(key: VerificationKeyHash) -> Address {
  address.from_verification_key(key)
}

/// The Settings UTxO, as a reference input.
pub fn settings(current: Params) -> Input {
  let datum = SettingsDatum {
    current: ProtocolSettings { params: current },
    next: None,
    next_apply: None,
  }
  input(
    90,
    Output {
      address: address.from_script(settings_policy),
      value: assets.from_lovelace(2_000_000)
        |> assets.add(settings_policy, settings_name, 1),
      datum: InlineDatum(datum),
      reference_script: None,
    },
  )
}

pub fn vault(liquid: Int, shares: Int, reserved: Int) -> Output {
  vault_owing(liquid, shares, reserved, 0)
}

/// A vault that keeps `fees` for the protocol on top of its `liquid`.
pub fn vault_owing(liquid: Int, shares: Int, reserved: Int, fees: Int) -> Output {
  Output {
    address: market_address(),
    value: assets.from_lovelace(3_000_000)
      |> assets.add(market_hash, market.vault_name, 1)
      |> assets.add(stable_policy, stable_name, liquid + fees),
    datum: InlineDatum(VaultState { shares, reserved, fees }),
    reference_script: None,
  }
}

pub fn to_wallet() -> Payout {
  Payout { address: wallet(owner), datum: None }
}

pub fn account() -> Account {
  Account { owner, session, session_expiry: 1_800_003_600_000 }
}

/// A payout into the owner's trading account.
pub fn to_account() -> Payout {
  let datum: Data = account()
  Payout { address: account_address(), datum: Some(datum) }
}

pub fn position(side: Side, payout: Payout) -> Position {
  Position {
    owner,
    payout,
    feed: "ADA/USD",
    side,
    strike,
    opened_at,
    expiry,
    stake,
    reserve,
  }
}

pub fn higher() -> Position {
  position(Higher, to_wallet())
}

pub fn position_output(position: Position) -> Output {
  Output {
    address: market_address(),
    value: assets.from_lovelace(2_000_000)
      |> assets.add(market_hash, market.position_name, 1)
      |> assets.add(
          stable_policy,
          stable_name,
          position.stake + position.reserve,
        ),
    datum: InlineDatum(PositionState { position }),
    reference_script: None,
  }
}

/// A position of the default size after it was decided without the vault:
/// the position token, and `left` of the stablecoin for the vault.
pub fn decided_output(left: Int) -> Output {
  Output {
    address: market_address(),
    value: assets.from_lovelace(2_000_000)
      |> assets.add(market_hash, market.position_name, 1)
      |> assets.add(stable_policy, stable_name, left),
    datum: InlineDatum(DecidedState { reserve }),
    reference_script: None,
  }
}

/// A withdrawal request of the owner's, paid to their wallet.
pub fn withdrawal(shares: Int, claimable_at: Int) -> Withdrawal {
  Withdrawal { owner, payout: to_wallet(), shares, claimable_at }
}

pub fn request_output(request: Withdrawal) -> Output {
  Output {
    address: market_address(),
    value: assets.from_lovelace(2_000_000)
      |> assets.add(market_hash, market.request_name, 1)
      |> assets.add(market_hash, market.share_name, request.shares),
    datum: InlineDatum(WithdrawalState { withdrawal: request }),
    reference_script: None,
  }
}

pub fn stable_output(to: Address, amount: Int) -> Output {
  Output {
    address: to,
    value: assets.from_lovelace(1_500_000)
      |> assets.add(stable_policy, stable_name, amount),
    datum: NoDatum,
    reference_script: None,
  }
}

pub fn account_output(amount: Int, lovelace: Int) -> Output {
  Output {
    address: account_address(),
    value: assets.from_lovelace(lovelace)
      |> assets.add(stable_policy, stable_name, amount),
    datum: InlineDatum(account()),
    reference_script: None,
  }
}

/// A transaction valid from `from` until `until`.
pub fn tx_between(from: Int, until: Int) -> Transaction {
  Transaction { ..placeholder, validity_range: interval.between(from, until) }
}
