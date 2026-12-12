//// Tests of the market rules: the vault's five actions, the position input,
//// and the mint policy. Each attack has its own failing transaction.

use aiken/collection/list
use aiken/interval
use cardano/assets
use cardano/transaction.{InlineDatum, Output, Transaction, placeholder}
use tick/fixtures.{
  account_address, config, expiry, higher, input, lands_by, market_address,
  market_hash, opened_at, oracle_hash, owner, params, position, position_output,
  price_above, price_below, price_equal, ref, reserve, settings, stable_name,
  stable_output, stable_policy, stake, to_account, to_wallet, tx_between, vault,
  wallet,
}
use tick/market.{position_name, share_name, vault_name}
use tick/types.{
  Close, Deposit, Follow, Higher, Init, Lower, MarketAction, MarketDatum, Open,
  Params, Payout, Position, PositionState, Refund, Settle, SignedPrice,
  VaultState, Withdraw,
}

fn minting(tx: Transaction, name: ByteArray, quantity: Int) -> Transaction {
  Transaction { ..tx, mint: assets.from_asset(market_hash, name, quantity) }
}

/// Run the vault input (reference 0) of `tx` with `action`.
fn run_vault(before: Output, action: MarketAction, tx: Transaction) -> Bool {
  expect InlineDatum(data) = before.datum
  expect datum: MarketDatum = data
  market.spend(config(), Some(datum), action, ref(0), tx)
}

// ----------------------------------------------------------------------- mint

fn new_vault() -> Output {
  Output {
    address: market_address(),
    value: assets.from_lovelace(3_000_000)
      |> assets.add(market_hash, vault_name, 1),
    datum: InlineDatum(VaultState { shares: 0, reserved: 0 }),
    reference_script: None,
  }
}

fn init_tx(vault_output: Output) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [input(7, stable_output(wallet(owner), 0))],
    outputs: [vault_output],
    mint: assets.from_asset(market_hash, vault_name, 1),
  }
}

test init_mints_the_state_token_once() {
  market.mint(ref(7), Init, market_hash, init_tx(new_vault()))
}

test init_needs_the_seed() {
  !market.mint(ref(8), Init, market_hash, init_tx(new_vault()))
}

test init_mints_nothing_else() {
  let tx = Transaction {
    ..init_tx(new_vault()),
    mint: assets.from_asset(market_hash, vault_name, 1)
      |> assets.add(market_hash, share_name, 1_000_000),
  }
  !market.mint(ref(7), Init, market_hash, tx)
}

test init_creates_an_empty_vault() {
  // A vault that claims shares nobody paid for.
  let rigged = Output {
    ..new_vault(),
    datum: InlineDatum(VaultState { shares: 5_000_000, reserved: 0 }),
  }
  !market.mint(ref(7), Init, market_hash, init_tx(rigged))
}

test init_puts_the_vault_at_the_script() {
  let elsewhere = Output { ..new_vault(), address: wallet(owner) }
  !market.mint(ref(7), Init, market_hash, init_tx(elsewhere))
}

test minting_follows_the_vault() {
  let with_vault = Transaction {
    ..placeholder,
    inputs: [input(0, vault(0, 0, 0))],
  }
  market.mint(ref(7), Follow, market_hash, with_vault) && !market.mint(
    ref(7),
    Follow,
    market_hash,
    placeholder,
  )
}

// -------------------------------------------------------------------- deposit

fn deposit_tx(before: Output, after: Output, issued: Int) -> Transaction {
  Transaction { ..placeholder, inputs: [input(0, before)], outputs: [after] }
    |> minting(share_name, issued)
}

test first_deposit() {
  let before = vault(0, 0, 0)
  run_vault(
    before,
    Deposit { vault_out: 0 },
    deposit_tx(before, vault(500_000_000, 500_000_000, 0), 500_000_000),
  )
}

test deposit_at_nav() {
  // NAV 1,200 for 1,000 shares: 120 buys 100 shares.
  let before = vault(1_100_000_000, 1_000_000_000, 100_000_000)
  run_vault(
    before,
    Deposit { vault_out: 0 },
    deposit_tx(
      before,
      vault(1_220_000_000, 1_100_000_000, 100_000_000),
      100_000_000,
    ),
  )
}

test deposit_cannot_mint_above_nav() {
  let before = vault(1_100_000_000, 1_000_000_000, 100_000_000)
  !run_vault(
    before,
    Deposit { vault_out: 0 },
    deposit_tx(
      before,
      vault(1_220_000_000, 1_100_000_001, 100_000_000),
      100_000_001,
    ),
  )
}

test deposit_mint_matches_the_datum() {
  // The datum says 100 shares were issued, 200 are minted.
  let before = vault(1_000_000_000, 1_000_000_000, 0)
  !run_vault(
    before,
    Deposit { vault_out: 0 },
    deposit_tx(before, vault(1_100_000_000, 1_100_000_000, 0), 200_000_000),
  )
}

test deposit_cannot_touch_reserved() {
  let before = vault(1_000_000_000, 1_000_000_000, 100_000_000)
  !run_vault(
    before,
    Deposit { vault_out: 0 },
    deposit_tx(before, vault(1_100_000_000, 1_090_909_090, 0), 90_909_090),
  )
}

test vault_holds_no_foreign_token() fail {
  let before = vault(0, 0, 0)
  let after = vault(500_000_000, 500_000_000, 0)
  let stuffed = Output {
    ..after,
    value: after.value |> assets.add(#"ee", "junk", 1),
  }
  run_vault(
    before,
    Deposit { vault_out: 0 },
    deposit_tx(before, stuffed, 500_000_000),
  )
}

test vault_keeps_its_address() fail {
  let before = vault(0, 0, 0)
  let moved = Output {
    ..vault(500_000_000, 500_000_000, 0),
    address: wallet(owner),
  }
  run_vault(
    before,
    Deposit { vault_out: 0 },
    deposit_tx(before, moved, 500_000_000),
  )
}

test a_vault_datum_without_the_state_token_is_not_the_vault() fail {
  let fake = Output {
    ..vault(0, 0, 0),
    value: assets.from_lovelace(3_000_000)
      |> assets.add(stable_policy, stable_name, 0),
  }
  run_vault(
    fake,
    Deposit { vault_out: 0 },
    deposit_tx(fake, vault(500_000_000, 500_000_000, 0), 500_000_000),
  )
}

// ------------------------------------------------------------------- withdraw

fn withdraw_tx(before: Output, after: Output, burnt: Int) -> Transaction {
  Transaction { ..placeholder, inputs: [input(0, before)], outputs: [after] }
    |> minting(share_name, -burnt)
}

test withdraw_at_nav() {
  // NAV 1,200 for 1,000 shares: 100 shares redeem 120.
  let before = vault(1_100_000_000, 1_000_000_000, 100_000_000)
  run_vault(
    before,
    Withdraw { vault_out: 0 },
    withdraw_tx(
      before,
      vault(980_000_000, 900_000_000, 100_000_000),
      100_000_000,
    ),
  )
}

test withdraw_cannot_take_more_than_nav() {
  let before = vault(1_100_000_000, 1_000_000_000, 100_000_000)
  !run_vault(
    before,
    Withdraw { vault_out: 0 },
    withdraw_tx(
      before,
      vault(979_999_999, 900_000_000, 100_000_000),
      100_000_000,
    ),
  )
}

test withdraw_burns_what_the_datum_says() {
  let before = vault(1_000_000_000, 1_000_000_000, 0)
  !run_vault(
    before,
    Withdraw { vault_out: 0 },
    withdraw_tx(before, vault(900_000_000, 900_000_000, 0), 1),
  )
}

test withdraw_everything_when_nothing_is_at_risk() {
  let before = vault(1_000_000_000, 1_000_000_000, 0)
  run_vault(
    before,
    Withdraw { vault_out: 0 },
    withdraw_tx(before, vault(0, 0, 0), 1_000_000_000),
  )
}

test withdraw_cannot_empty_shares_while_positions_are_open() {
  // All shares leave with the liquid part; the reserve would later settle
  // into a vault nobody owns.
  let before = vault(1_000_000_000, 1_000_000_000, 8_000_000)
  !run_vault(
    before,
    Withdraw { vault_out: 0 },
    withdraw_tx(before, vault(0, 0, 8_000_000), 1_000_000_000),
  )
}

test withdraw_cannot_leave_a_dust_supply() {
  let before = vault(1_000_000_000, 1_000_000_000, 0)
  !run_vault(
    before,
    Withdraw { vault_out: 0 },
    withdraw_tx(before, vault(999_999, 999_999, 0), 999_000_001),
  )
}

// ----------------------------------------------------------------------- open

const liquid = 1_000_000_000

const shares = 1_000_000_000

fn open_tx(current: Params, opened: Position, after: Output) -> Transaction {
  Transaction {
    ..tx_between(opened_at, lands_by),
    inputs: [input(0, vault(liquid, shares, 0))],
    reference_inputs: [settings(current)],
    outputs: [after, position_output(opened)],
    extra_signatories: [oracle_hash()],
  }
    |> minting(position_name, 1)
}

fn opened_vault() -> Output {
  vault(liquid - reserve, shares, reserve)
}

fn run_open(tx: Transaction) -> Bool {
  run_vault(
    vault(liquid, shares, 0),
    Open { vault_out: 0, position_out: 1 },
    tx,
  )
}

test open_a_position() {
  run_open(open_tx(params(), higher(), opened_vault()))
}

test open_into_a_trading_account_payout() {
  run_open(open_tx(params(), position(Lower, to_account()), opened_vault()))
}

test open_is_blocked_while_paused() {
  !run_open(
    open_tx(
      Params { ..params(), pause_protocol: True },
      higher(),
      opened_vault(),
    ),
  )
}

test open_needs_the_oracle_signature() {
  let unsigned = Transaction {
    ..open_tx(params(), higher(), opened_vault()),
    extra_signatories: [owner],
  }
  !run_open(unsigned)
}

test open_needs_the_settings_reference() fail {
  let blind = Transaction {
    ..open_tx(params(), higher(), opened_vault()),
    reference_inputs: [],
  }
  run_open(blind)
}

test open_reserve_below_the_band() {
  // 10 staked, 6.9 reserved: under the 70% minimum.
  let thin = Position { ..higher(), reserve: 6_900_000 }
  !run_open(
    open_tx(params(), thin, vault(liquid - 6_900_000, shares, 6_900_000)),
  )
}

test open_reserve_above_the_band() {
  let fat = Position { ..higher(), reserve: 9_100_000 }
  !run_open(
    open_tx(params(), fat, vault(liquid - 9_100_000, shares, 9_100_000)),
  )
}

test open_stake_limits() {
  let small = Position { ..higher(), stake: 999_999, reserve: 799_999 }
  let capped = Params { ..params(), max_stake: 9_999_999 }
  !run_open(open_tx(params(), small, vault(liquid - 799_999, shares, 799_999))) && !run_open(
    open_tx(capped, higher(), opened_vault()),
  )
}

test open_respects_the_exposure_cap() {
  // 25% of a NAV of 1,000 is 250: a reserve of 256 is over it.
  let big = Position { ..higher(), stake: 320_000_000, reserve: 256_000_000 }
  let fits = Position { ..higher(), stake: 312_500_000, reserve: 250_000_000 }
  !run_open(
    open_tx(params(), big, vault(liquid - 256_000_000, shares, 256_000_000)),
  ) && run_open(
    open_tx(params(), fits, vault(liquid - 250_000_000, shares, 250_000_000)),
  )
}

test open_vault_gives_exactly_the_reserve() {
  // The vault output keeps 1 unit too few: someone took it.
  !run_open(
    open_tx(params(), higher(), vault(liquid - reserve - 1, shares, reserve)),
  )
}

test open_counts_the_reserve() {
  !run_open(open_tx(params(), higher(), vault(liquid - reserve, shares, 0)))
}

test open_position_must_be_funded() {
  let tx = open_tx(params(), higher(), opened_vault())
  let funded = position_output(higher())
  let short = Output {
    ..funded,
    value: assets.from_lovelace(2_000_000)
      |> assets.add(market_hash, position_name, 1)
      |> assets.add(stable_policy, stable_name, stake + reserve - 1),
  }
  !run_open(Transaction { ..tx, outputs: [opened_vault(), short] })
}

test open_position_stays_at_the_market() {
  let tx = open_tx(params(), higher(), opened_vault())
  let stolen = Output { ..position_output(higher()), address: wallet(owner) }
  !run_open(Transaction { ..tx, outputs: [opened_vault(), stolen] })
}

test open_cannot_pay_out_to_the_market() {
  let odd = Position {
    ..higher(),
    payout: Payout { address: market_address(), datum: None },
  }
  !run_open(open_tx(params(), odd, opened_vault()))
}

test open_mints_one_position_token() {
  let tx = open_tx(params(), higher(), opened_vault())
  !run_open(minting(tx, position_name, 2))
}

test open_quote_must_be_fresh() {
  // The transaction may land 121 s after the quote; the limit is 120 s.
  let tx = open_tx(params(), higher(), opened_vault())
  !run_open(
    Transaction {
      ..tx,
      validity_range: interval.between(opened_at, opened_at + 121_000),
    },
  )
}

test open_needs_an_end_of_validity() fail {
  let tx = open_tx(params(), higher(), opened_vault())
  run_open(Transaction { ..tx, validity_range: interval.after(opened_at) })
}

test open_must_land_before_expiry() {
  let late = Position { ..higher(), expiry: opened_at + 50_000 }
  !run_open(open_tx(params(), late, opened_vault()))
}

test open_expiry_not_too_close() {
  // 29 s from the quote; the minimum is 30 s.
  let tx = open_tx(params(), higher(), opened_vault())
  let soon = Position { ..higher(), expiry: opened_at + 29_000 }
  !run_open(
    Transaction {
      ..tx,
      validity_range: interval.between(opened_at, opened_at + 10_000),
      outputs: [opened_vault(), position_output(soon)],
    },
  )
}

test open_expiry_not_too_far() {
  let far = Position { ..higher(), expiry: opened_at + 3_600_001 }
  !run_open(open_tx(params(), far, opened_vault()))
}

test open_quote_cannot_be_from_the_future() {
  let ahead = Position { ..higher(), opened_at: lands_by + 1 }
  !run_open(open_tx(params(), ahead, opened_vault()))
}

test open_strike_is_positive() {
  !run_open(
    open_tx(params(), Position { ..higher(), strike: 0 }, opened_vault()),
  )
}

// --------------------------------------------------------------------- settle

fn settle_tx(
  before: Output,
  positions: List<Position>,
  outputs: List<Output>,
) -> Transaction {
  let position_inputs = list.indexed_map(
    positions,
    fn(index, opened) { input(index + 1, position_output(opened)) },
  )
  Transaction {
    ..placeholder,
    inputs: [input(0, before), ..position_inputs],
    reference_inputs: [settings(params())],
    outputs,
  }
    |> minting(position_name, -list.length(positions))
}

fn settle(prices: List<SignedPrice>) -> MarketAction {
  Settle { vault_out: 0, payouts_from: 1, prices }
}

test settle_a_win_pays_the_trader() {
  let before = opened_vault()
  let tx = settle_tx(
    before,
    [higher()],
    [
      vault(liquid - reserve, shares, 0),
      stable_output(wallet(owner), stake + reserve),
    ],
  )
  run_vault(before, settle([price_above]), tx)
}

test settle_a_loss_pays_the_vault() {
  let before = opened_vault()
  let tx = settle_tx(before, [higher()], [vault(liquid + stake, shares, 0)])
  run_vault(before, settle([price_below]), tx)
}

test settle_lower_wins_below_the_strike() {
  let before = opened_vault()
  let tx = settle_tx(
    before,
    [position(Lower, to_wallet())],
    [
      vault(liquid - reserve, shares, 0),
      stable_output(wallet(owner), stake + reserve),
    ],
  )
  run_vault(before, settle([price_below]), tx)
}

test settle_a_tie_returns_both_sides() {
  let before = opened_vault()
  let tx = settle_tx(
    before,
    [higher()],
    [vault(liquid, shares, 0), stable_output(wallet(owner), stake)],
  )
  run_vault(before, settle([price_equal]), tx)
}

test settle_a_win_into_the_trading_account() {
  let before = opened_vault()
  let paid = Output {
    ..stable_output(account_address(), stake + reserve),
    datum: InlineDatum(fixtures.account()),
  }
  let tx = settle_tx(
    before,
    [position(Higher, to_account())],
    [vault(liquid - reserve, shares, 0), paid],
  )
  run_vault(before, settle([price_above]), tx)
}

test settle_account_payout_needs_the_account_datum() fail {
  // Paid to the account address with no datum: the trader could not use it.
  let before = opened_vault()
  let tx = settle_tx(
    before,
    [position(Higher, to_account())],
    [
      vault(liquid - reserve, shares, 0),
      stable_output(account_address(), stake + reserve),
    ],
  )
  run_vault(before, settle([price_above]), tx)
}

test settle_must_pay_the_winner_in_full() fail {
  let before = opened_vault()
  let tx = settle_tx(
    before,
    [higher()],
    [
      vault(liquid - reserve, shares, 0),
      stable_output(wallet(owner), stake + reserve - 1),
    ],
  )
  run_vault(before, settle([price_above]), tx)
}

test settle_must_pay_the_right_address() fail {
  let before = opened_vault()
  let tx = settle_tx(
    before,
    [higher()],
    [
      vault(liquid - reserve, shares, 0),
      stable_output(wallet(fixtures.stranger), stake + reserve),
    ],
  )
  run_vault(before, settle([price_above]), tx)
}

test settle_vault_cannot_keep_a_winners_money() {
  // The trader won, yet the vault output takes stake and reserve.
  let before = opened_vault()
  let tx = settle_tx(
    before,
    [higher()],
    [
      vault(liquid + stake, shares, 0),
      stable_output(wallet(owner), stake + reserve),
    ],
  )
  !run_vault(before, settle([price_above]), tx)
}

test settle_vault_gets_all_of_a_loss() {
  // The settler keeps 1 unit of the losing stake.
  let before = opened_vault()
  let tx = settle_tx(before, [higher()], [vault(liquid + stake - 1, shares, 0)])
  !run_vault(before, settle([price_below]), tx)
}

test settle_releases_the_reserve() {
  let before = opened_vault()
  let tx = settle_tx(
    before,
    [higher()],
    [vault(liquid + stake, shares, reserve)],
  )
  !run_vault(before, settle([price_below]), tx)
}

test settle_two_winners_need_two_payouts() fail {
  // One output of 18 offered for two winning positions of 18 each.
  let before = vault(liquid - 2 * reserve, shares, 2 * reserve)
  let tx = settle_tx(
    before,
    [higher(), higher()],
    [
      vault(liquid - 2 * reserve, shares, 0),
      stable_output(wallet(owner), stake + reserve),
    ],
  )
  run_vault(before, settle([price_above]), tx)
}

test settle_a_batch() {
  // A winner, a loser, and a winner paid into the trading account.
  let before = vault(liquid - 3 * reserve, shares, 3 * reserve)
  let paid_account = Output {
    ..stable_output(account_address(), stake + reserve),
    datum: InlineDatum(fixtures.account()),
  }
  let tx = settle_tx(
    before,
    [higher(), position(Lower, to_wallet()), position(Higher, to_account())],
    [
      vault(liquid - 3 * reserve + stake + reserve, shares, 0),
      stable_output(wallet(owner), stake + reserve),
      paid_account,
    ],
  )
  run_vault(before, settle([price_above]), tx)
}

test settle_burns_every_position_token() {
  let before = opened_vault()
  let tx = settle_tx(before, [higher()], [vault(liquid + stake, shares, 0)])
    |> minting(position_name, -2)
  !run_vault(before, settle([price_below]), tx)
}

test settle_needs_a_price_for_the_expiry() fail {
  // The price is signed, but for another time than the position's expiry.
  let before = opened_vault()
  let other = Position { ..higher(), expiry: expiry + 60_000 }
  let tx = settle_tx(before, [other], [vault(liquid + stake, shares, 0)])
  run_vault(before, settle([price_below]), tx)
}

test settle_refuses_a_forged_price() fail {
  let before = opened_vault()
  let forged = SignedPrice { ..price_below, price: 1 }
  let tx = settle_tx(before, [higher()], [vault(liquid + stake, shares, 0)])
  run_vault(before, settle([forged]), tx)
}

test settle_needs_a_position() {
  let before = opened_vault()
  let tx = settle_tx(before, [], [vault(liquid - reserve, shares, reserve)])
  !run_vault(before, settle([price_below]), tx)
}

// --------------------------------------------------------------------- refund

fn refund_tx(from: Int) -> Transaction {
  Transaction {
    ..settle_tx(
      opened_vault(),
      [higher()],
      [vault(liquid, shares, 0), stable_output(wallet(owner), stake)],
    ),
    validity_range: interval.after(from),
  }
}

test refund_after_the_delay() {
  run_vault(
    opened_vault(),
    Refund { vault_out: 0, payouts_from: 1 },
    refund_tx(expiry + 600_000),
  )
}

test refund_not_before_the_delay() fail {
  run_vault(
    opened_vault(),
    Refund { vault_out: 0, payouts_from: 1 },
    refund_tx(expiry + 599_999),
  )
}

test refund_needs_a_start_of_validity() fail {
  let tx = Transaction {
    ..refund_tx(expiry + 600_000),
    validity_range: interval.before(expiry + 900_000),
  }
  run_vault(opened_vault(), Refund { vault_out: 0, payouts_from: 1 }, tx)
}

test refund_returns_the_stake() fail {
  let tx = Transaction {
    ..refund_tx(expiry + 600_000),
    outputs: [vault(liquid + stake, shares, 0)],
  }
  run_vault(opened_vault(), Refund { vault_out: 0, payouts_from: 1 }, tx)
}

// ------------------------------------------------------------ position input

fn run_position(action: MarketAction, tx: Transaction) -> Bool {
  market.spend(
    config(),
    Some(PositionState { position: higher() }),
    action,
    ref(1),
    tx,
  )
}

test position_closes_with_the_vault() {
  let tx = settle_tx(
    opened_vault(),
    [higher()],
    [vault(liquid + stake, shares, 0)],
  )
  run_position(Close, tx)
}

test position_cannot_be_spent_without_the_vault() {
  let tx = Transaction {
    ..placeholder,
    inputs: [input(1, position_output(higher()))],
    outputs: [stable_output(wallet(fixtures.stranger), stake + reserve)],
  }
    |> minting(position_name, -1)
  !run_position(Close, tx)
}

test position_cannot_ride_along_a_deposit() {
  // The vault is spent with a deposit, which burns no position token: the
  // position input refuses, so its funds cannot be taken on the side.
  let before = opened_vault()
  let tx = Transaction {
    ..placeholder,
    inputs: [input(0, before), input(1, position_output(higher()))],
    outputs: [
      vault(liquid - reserve + 100_000_000, shares + 100_000_000, reserve),
      stable_output(wallet(fixtures.stranger), stake + reserve),
    ],
  }
    |> minting(share_name, 100_000_000)
  !run_position(Close, tx)
}

test position_takes_only_the_close_redeemer() {
  let tx = settle_tx(
    opened_vault(),
    [higher()],
    [vault(liquid + stake, shares, 0)],
  )
  !run_position(Deposit { vault_out: 0 }, tx)
}

test vault_refuses_the_close_redeemer() {
  let tx = settle_tx(
    opened_vault(),
    [higher()],
    [vault(liquid + stake, shares, 0)],
  )
  !run_vault(opened_vault(), Close, tx)
}

test spend_needs_a_datum() {
  let tx = Transaction {
    ..placeholder,
    inputs: [input(0, vault(liquid, shares, 0))],
  }
  !market.spend(config(), None, Close, ref(0), tx)
}
