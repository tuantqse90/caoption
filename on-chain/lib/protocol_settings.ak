//// The protocol's view of the contracts-library Settings UTxO.

use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{Transaction}
use contracts_library/settings/utils.{get_settings_datum}
use tick/types.{Params}

/// The value the Settings UTxO holds. The typed Settings validator
/// (`settings_typed`) only accepts a record with exactly one field, so the
/// parameters are one record inside it.
pub type ProtocolSettings {
  params: Params,
}

/// The current parameters, from the reference input that holds the settings
/// NFT. Fails when the transaction does not reference it. A proposed change
/// (`next`) counts for nothing until it is applied.
pub fn read(
  tx: Transaction,
  settings_policy: PolicyId,
  settings_token_name: AssetName,
) -> Params {
  let datum = get_settings_datum(tx, settings_policy, settings_token_name)
  expect settings: ProtocolSettings = datum.current
  settings.params
}
