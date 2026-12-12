//// Datums, redeemers and settings of the Tick protocol. Amounts are integers:
//// the stablecoin in its base unit, prices scaled by 10^8, times in POSIX
//// milliseconds.

use aiken/crypto.{Signature, VerificationKey, VerificationKeyHash}
use cardano/address.{Address}

/// The side a trader takes: the price at expiry is above (`Higher`) or below
/// (`Lower`) the strike.
pub type Side {
  Higher
  Lower
}

/// Where a position pays: an address and, for a script address, the inline
/// datum the output must carry.
pub type Payout {
  address: Address,
  datum: Option<Data>,
}

pub type Position {
  /// The trader. Informational on the market side; the account validator
  /// requires it to be the account's owner.
  owner: VerificationKeyHash,
  payout: Payout,
  /// The price feed, e.g. "ADA/USD".
  feed: ByteArray,
  side: Side,
  /// The entry price the oracle attested when the position opened.
  strike: Int,
  /// The time of that quote.
  opened_at: Int,
  expiry: Int,
  /// What the trader put in.
  stake: Int,
  /// What the vault locked next to it: the trader's winnings.
  reserve: Int,
}

/// The datum of every UTxO at the market script.
pub type MarketDatum {
  /// The one vault UTxO, marked by the state token. `reserved` is the sum of
  /// the reserves locked in open positions.
  VaultState { shares: Int, reserved: Int }
  /// An open position, marked by a position token.
  PositionState { position: Position }
}

/// A price the oracle signed for one feed at one time.
pub type SignedPrice {
  feed: ByteArray,
  time: Int,
  price: Int,
  signature: Signature,
}

/// Spend redeemers of the market script. Every vault action names the index
/// of the output that continues the vault.
pub type MarketAction {
  Deposit { vault_out: Int }
  Withdraw { vault_out: Int }
  Open { vault_out: Int, position_out: Int }
  /// Close positions against signed expiry prices. Payouts are the outputs
  /// from `payouts_from` on, one per paid position, in input order.
  Settle { vault_out: Int, payouts_from: Int, prices: List<SignedPrice> }
  /// Close positions the oracle never priced, once the refund delay passed.
  Refund { vault_out: Int, payouts_from: Int }
  /// The redeemer of a position input: the vault action decides.
  Close
}

pub type MintAction {
  /// Mint the state token, once.
  Init
  /// Any other mint or burn: the vault action decides.
  Follow
}

/// The datum of a trading account UTxO.
pub type Account {
  owner: VerificationKeyHash,
  /// The trading key: it may only open positions that pay back here.
  session: VerificationKeyHash,
  session_expiry: Int,
}

pub type AccountAction {
  Manage
  Trade
}

/// The protocol parameters held in the contracts-library Settings UTxO.
pub type Params {
  /// While true no position can be opened. Nothing else is blocked.
  pause_protocol: Bool,
  /// The oracle's Ed25519 key: it co-signs every `Open` and signs expiry
  /// prices.
  oracle: VerificationKey,
  /// The band the reserve must be in, in basis points of the stake.
  payout_min_bps: Int,
  payout_max_bps: Int,
  min_stake: Int,
  max_stake: Int,
  /// The most the vault may have reserved, in basis points of its NAV.
  max_exposure_bps: Int,
  /// The shortest and longest time from the quote to the expiry.
  min_lead_ms: Int,
  max_duration_ms: Int,
  /// How old the quote may be when the transaction can last land.
  max_quote_age_ms: Int,
  /// How long after expiry a position without a price can be refunded.
  refund_delay_ms: Int,
}
