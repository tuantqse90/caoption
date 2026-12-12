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

/// A liquidity provider's notice that shares are leaving the vault.
pub type Withdrawal {
  /// Who may cancel it.
  owner: VerificationKeyHash,
  /// Where the stablecoin goes when it is paid.
  payout: Payout,
  /// The LP shares locked next to this datum.
  shares: Int,
  /// From this time on anyone may pay it.
  claimable_at: Int,
}

/// The datum of every UTxO at the market script.
pub type MarketDatum {
  /// The one vault UTxO, marked by the state token. `reserved` is the sum of
  /// the reserves locked in open positions. `fees` is the part of the
  /// stablecoin it holds that is the protocol's, waiting to be collected: it
  /// is no part of the vault's worth.
  VaultState { shares: Int, reserved: Int, fees: Int }
  /// An open position, marked by a position token.
  PositionState { position: Position }
  /// Shares waiting to be redeemed, marked by a request token.
  WithdrawalState { withdrawal: Withdrawal }
  /// A position decided at the oracle's price without the vault, its trader
  /// paid. It keeps the position token and holds the vault's part of the
  /// outcome until a vault action takes it in and releases `reserve`.
  DecidedState { reserve: Int }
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
  /// Buy shares at the entry price.
  Deposit { vault_out: Int }
  /// Pay the withdrawal requests among the inputs, each at the exit price.
  /// Payouts are the outputs from `payouts_from` on, one per request, in
  /// input order.
  Withdraw { vault_out: Int, payouts_from: Int }
  Open { vault_out: Int, position_out: Int }
  /// Close positions against signed expiry prices. Payouts are the outputs
  /// from `payouts_from` on, one per paid position, in input order. Positions
  /// already decided are taken in along the way.
  Settle { vault_out: Int, payouts_from: Int, prices: List<SignedPrice> }
  /// Close positions the oracle never priced, once the refund delay passed.
  Refund { vault_out: Int, payouts_from: Int }
  /// The redeemer of a position input, decided or not, or of a withdrawal
  /// request input: the vault action decides.
  Close
  /// Lock shares in a withdrawal request, payable after the delay.
  Request { vault_out: Int, request_out: Int }
  /// Take back the withdrawal requests among the inputs, each signed for by
  /// its owner.
  Cancel { vault_out: Int }
  /// The redeemer of a position input closed on its own, without the vault:
  /// the oracle's signed price at its expiry decides it. The trader is paid
  /// at `payout_out`; the vault's part waits at `rest_out`, with the position
  /// token, for the vault to take it in.
  Decide { price: SignedPrice, payout_out: Int, rest_out: Int }
  /// Take fees the protocol is owed out of the vault, signed by the treasury.
  Collect { vault_out: Int }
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
  /// The least time between a withdrawal request and its payment.
  withdraw_delay_ms: Int,
  /// A due request is paid without its owner's signature only while at most
  /// this part of the vault is set aside for open positions.
  auto_pay_max_bps: Int,
  /// What the protocol takes of every stake, in basis points. The vault sets
  /// it aside when a position opens.
  protocol_fee_bps: Int,
  /// The key that collects the protocol's fees.
  treasury: VerificationKeyHash,
}
