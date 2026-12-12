//// Tests of the market rules: the vault's seven actions, the position input
//// (closed with the vault, or decided on its own), the withdrawal request
//// input, and the mint policy. Each attack has its own failing transaction.

use aiken/collection/list
use aiken/interval
use cardano/address.{Address}
use cardano/assets.{PolicyId}
use cardano/transaction.{
  DatumHash, InlineDatum, Input, Output, Transaction, placeholder,
}
use tick/fixtures.{
  account_address, config, decided_output, expiry, higher, input, lands_by,
  market_address, market_hash, opened_at, oracle_hash, owner, params, position,
  position_output, price_above, price_below, price_equal, ref, request_output,
  reserve, settings, stable_name, stable_output, stable_policy, stake,
  to_account, to_wallet, tx_between, vault, wallet, withdrawal,
}
use tick/market.{position_name, request_name, share_name, vault_name}
use tick/types.{
  Cancel, Close, Decide, DecidedState, Deposit, Follow, Higher, Init, Lower,
  MarketAction, MarketDatum, Open, Params, Payout, Position, PositionState,
  Refund, Request, Settle, SignedPrice, VaultState, Withdraw, Withdrawal,
  WithdrawalState,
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
    datum: InlineDatum(VaultState { shares: 0, reserved: 0, fees: 0 }),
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
    datum: InlineDatum(VaultState { shares: 5_000_000, reserved: 0, fees: 0 }),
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

const liquid = 1_000_000_000

const shares = 1_000_000_000

fn deposit_tx(before: Output, after: Output, issued: Int) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [input(0, before)],
    reference_inputs: [settings(params())],
    outputs: [after],
  }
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

test deposit_with_nothing_open_is_at_the_share_price() {
  // 1,200 free for 1,000 shares and no trade open: 120 buys 100 shares.
  let before = vault(1_200_000_000, 1_000_000_000, 0)
  run_vault(
    before,
    Deposit { vault_out: 0 },
    deposit_tx(before, vault(1_320_000_000, 1_100_000_000, 0), 100_000_000),
  )
}

test deposit_at_the_entry_price() {
  // 1,100 free and 70 set aside, at a lowest payout of 70%: the open stakes
  // are at most 100, so the entry price counts 1,270 for 1,000 shares, and
  // 127 buys 100 shares.
  let before = vault(1_100_000_000, 1_000_000_000, 70_000_000)
  run_vault(
    before,
    Deposit { vault_out: 0 },
    deposit_tx(
      before,
      vault(1_227_000_000, 1_100_000_000, 70_000_000),
      100_000_000,
    ),
  )
}

test deposit_cannot_mint_above_the_entry_price() {
  let before = vault(1_100_000_000, 1_000_000_000, 70_000_000)
  !run_vault(
    before,
    Deposit { vault_out: 0 },
    deposit_tx(
      before,
      vault(1_227_000_000, 1_100_000_001, 70_000_000),
      100_000_001,
    ),
  )
}

test deposit_cannot_buy_at_the_share_price_while_positions_are_open() {
  // At 1,170 for 1,000 shares, 127 would buy 108.5 shares: the depositor
  // would own a part of stakes the vault is about to win.
  let before = vault(1_100_000_000, 1_000_000_000, 70_000_000)
  !run_vault(
    before,
    Deposit { vault_out: 0 },
    deposit_tx(
      before,
      vault(1_227_000_000, 1_108_547_008, 70_000_000),
      108_547_008,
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

test deposit_reads_the_settings() fail {
  let before = vault(0, 0, 0)
  let tx = Transaction {
    ..deposit_tx(before, vault(500_000_000, 500_000_000, 0), 500_000_000),
    reference_inputs: [],
  }
  run_vault(before, Deposit { vault_out: 0 }, tx)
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

// -------------------------------------------------------------------- request

/// The shares of the request in these tests, and when it is due: the whole
/// delay after the last moment the requesting transaction can land.
const requested = 100_000_000

const due = 1_800_001_860_000

fn request_tx(after: Output, request: Output) -> Transaction {
  Transaction {
    ..tx_between(opened_at, lands_by),
    inputs: [input(0, vault(liquid, shares, 0))],
    reference_inputs: [settings(params())],
    outputs: [after, request],
  }
    |> minting(request_name, 1)
}

fn run_request(tx: Transaction) -> Bool {
  run_vault(
    vault(liquid, shares, 0),
    Request { vault_out: 0, request_out: 1 },
    tx,
  )
}

test request_locks_shares_for_the_delay() {
  due == lands_by + 1_800_000 && run_request(
    request_tx(
      vault(liquid, shares, 0),
      request_output(withdrawal(requested, due)),
    ),
  )
}

test request_cannot_be_due_sooner() {
  !run_request(
    request_tx(
      vault(liquid, shares, 0),
      request_output(withdrawal(requested, due - 1)),
    ),
  )
}

test request_counts_the_delay_from_the_end_of_its_validity() {
  // The transaction may land a minute later than the request allows for.
  let tx = Transaction {
    ..request_tx(
      vault(liquid, shares, 0),
      request_output(withdrawal(requested, due)),
    ),
    validity_range: interval.between(opened_at, lands_by + 60_000),
  }
  !run_request(tx)
}

test request_needs_an_end_of_validity() fail {
  let tx = Transaction {
    ..request_tx(
      vault(liquid, shares, 0),
      request_output(withdrawal(requested, due)),
    ),
    validity_range: interval.after(opened_at),
  }
  run_request(tx)
}

test request_holds_exactly_its_shares() {
  // The datum says 100 shares; the output holds 99, or 101.
  let honest = request_output(withdrawal(requested, due))
  let short = Output {
    ..honest,
    value: honest.value |> assets.add(market_hash, share_name, -1_000_000),
  }
  let long = Output {
    ..honest,
    value: honest.value |> assets.add(market_hash, share_name, 1_000_000),
  }
  and {
    !run_request(request_tx(vault(liquid, shares, 0), short)),
    !run_request(request_tx(vault(liquid, shares, 0), long)),
  }
}

test request_holds_its_marker() {
  // The marker is minted and kept by the requester instead.
  let honest = request_output(withdrawal(requested, due))
  let bare = Output {
    ..honest,
    value: honest.value |> assets.add(market_hash, request_name, -1),
  }
  !run_request(request_tx(vault(liquid, shares, 0), bare))
}

test request_mints_one_marker_and_nothing_else() {
  let tx = request_tx(
    vault(liquid, shares, 0),
    request_output(withdrawal(requested, due)),
  )
  let two = tx |> minting(request_name, 2)
  let with_shares = Transaction {
    ..tx,
    mint: assets.from_asset(market_hash, request_name, 1)
      |> assets.add(market_hash, share_name, 1_000_000),
  }
  !run_request(two) && !run_request(with_shares)
}

test request_cannot_move_the_vault() {
  and {
    !run_request(
      request_tx(
        vault(liquid - 1, shares, 0),
        request_output(withdrawal(requested, due)),
      ),
    ),
    !run_request(
      request_tx(
        vault(liquid, shares - requested, 0),
        request_output(withdrawal(requested, due)),
      ),
    ),
  }
}

test request_is_at_the_script() {
  let elsewhere = Output {
    ..request_output(withdrawal(requested, due)),
    address: wallet(owner),
  }
  !run_request(request_tx(vault(liquid, shares, 0), elsewhere))
}

test request_cannot_be_paid_out_at_the_script() {
  let looped = Withdrawal {
    ..withdrawal(requested, due),
    payout: Payout { address: market_address(), datum: None },
  }
  !run_request(request_tx(vault(liquid, shares, 0), request_output(looped)))
}

test request_has_a_least_size() {
  !run_request(
    request_tx(
      vault(liquid, shares, 0),
      request_output(withdrawal(999_999, due)),
    ),
  )
}

// ------------------------------------------------------------------- withdraw

fn request_inputs(requests: List<Withdrawal>) -> List<Input> {
  list.indexed_map(
    requests,
    fn(index, request) { input(index + 1, request_output(request)) },
  )
}

/// Pay `requests`, from the moment the test request is due, signed by their
/// owner.
fn pay_tx(
  before: Output,
  requests: List<Withdrawal>,
  outputs: List<Output>,
  burnt: Int,
) -> Transaction {
  Transaction {
    ..tx_between(due, due + 120_000),
    inputs: [input(0, before), ..request_inputs(requests)],
    reference_inputs: [settings(params())],
    extra_signatories: [owner],
    outputs,
    mint: assets.from_asset(market_hash, share_name, -burnt)
      |> assets.add(market_hash, request_name, -list.length(requests)),
  }
}

fn pay() -> MarketAction {
  Withdraw { vault_out: 0, payouts_from: 1 }
}

/// 1,100 free and 100 set aside for 1,000 shares: the share price is 1.20,
/// the exit price 1.10.
fn busy_vault() -> Output {
  vault(1_100_000_000, 1_000_000_000, 100_000_000)
}

test pay_a_request_at_the_exit_price() {
  // 100 shares redeem 110: their part of what is free.
  let tx = pay_tx(
    busy_vault(),
    [withdrawal(requested, due)],
    [
      vault(990_000_000, 900_000_000, 100_000_000),
      stable_output(wallet(owner), 110_000_000),
    ],
    requested,
  )
  run_vault(busy_vault(), pay(), tx)
}

/// 1,000 free and 10 set aside for 1,000 shares: 1% of the vault is at stake,
/// the most at which anyone may pay a due request.
fn quiet_vault() -> Output {
  vault(1_000_000_000, 1_000_000_000, 10_000_000)
}

fn unsigned(tx: Transaction) -> Transaction {
  Transaction { ..tx, extra_signatories: [fixtures.stranger] }
}

test anyone_pays_a_due_request_while_little_is_at_stake() {
  let tx = pay_tx(
    quiet_vault(),
    [withdrawal(requested, due)],
    [
      vault(900_000_000, 900_000_000, 10_000_000),
      stable_output(wallet(owner), 100_000_000),
    ],
    requested,
  )
  run_vault(quiet_vault(), pay(), unsigned(tx))
}

test only_the_owner_takes_the_exit_price_while_more_is_at_stake() fail {
  // 1.1% of the vault is set aside. Someone else pays the request out at
  // 98.9% of its share price.
  let before = vault(989_000_000, 1_000_000_000, 11_000_000)
  let tx = pay_tx(
    before,
    [withdrawal(requested, due)],
    [
      vault(890_100_000, 900_000_000, 11_000_000),
      stable_output(wallet(owner), 98_900_000),
    ],
    requested,
  )
  run_vault(before, pay(), unsigned(tx))
}

test the_owner_takes_the_exit_price_at_any_time() {
  let before = vault(989_000_000, 1_000_000_000, 11_000_000)
  let tx = pay_tx(
    before,
    [withdrawal(requested, due)],
    [
      vault(890_100_000, 900_000_000, 11_000_000),
      stable_output(wallet(owner), 98_900_000),
    ],
    requested,
  )
  run_vault(before, pay(), tx)
}

test paying_reads_the_settings() fail {
  let tx = pay_tx(
    quiet_vault(),
    [withdrawal(requested, due)],
    [
      vault(900_000_000, 900_000_000, 10_000_000),
      stable_output(wallet(owner), 100_000_000),
    ],
    requested,
  )
  run_vault(quiet_vault(), pay(), Transaction { ..tx, reference_inputs: [] })
}

test pay_cannot_take_from_what_is_set_aside() {
  // 120 leaves the vault, as if the open positions were already won.
  let tx = pay_tx(
    busy_vault(),
    [withdrawal(requested, due)],
    [
      vault(980_000_000, 900_000_000, 100_000_000),
      stable_output(wallet(owner), 120_000_000),
    ],
    requested,
  )
  !run_vault(busy_vault(), pay(), tx)
}

test pay_cannot_keep_part_of_it_in_the_vault() {
  // The vault gives up less than the request's part.
  let tx = pay_tx(
    busy_vault(),
    [withdrawal(requested, due)],
    [
      vault(1_000_000_000, 900_000_000, 100_000_000),
      stable_output(wallet(owner), 110_000_000),
    ],
    requested,
  )
  !run_vault(busy_vault(), pay(), tx)
}

test pay_cannot_short_the_owner() fail {
  // The vault pays 110, the owner's output holds one unit less.
  let tx = pay_tx(
    busy_vault(),
    [withdrawal(requested, due)],
    [
      vault(990_000_000, 900_000_000, 100_000_000),
      stable_output(wallet(owner), 109_999_999),
    ],
    requested,
  )
  run_vault(busy_vault(), pay(), tx)
}

test pay_goes_to_the_request_s_payout() fail {
  let tx = pay_tx(
    busy_vault(),
    [withdrawal(requested, due)],
    [
      vault(990_000_000, 900_000_000, 100_000_000),
      stable_output(wallet(fixtures.stranger), 110_000_000),
    ],
    requested,
  )
  run_vault(busy_vault(), pay(), tx)
}

test pay_not_before_it_is_due() fail {
  let tx = Transaction {
    ..pay_tx(
      busy_vault(),
      [withdrawal(requested, due)],
      [
        vault(990_000_000, 900_000_000, 100_000_000),
        stable_output(wallet(owner), 110_000_000),
      ],
      requested,
    ),
    validity_range: interval.between(due - 1, due + 120_000),
  }
  run_vault(busy_vault(), pay(), tx)
}

test pay_needs_a_start_of_validity() fail {
  // A transaction valid "at any time until" proves nothing about now.
  let tx = Transaction {
    ..pay_tx(
      busy_vault(),
      [withdrawal(requested, due)],
      [
        vault(990_000_000, 900_000_000, 100_000_000),
        stable_output(wallet(owner), 110_000_000),
      ],
      requested,
    ),
    validity_range: interval.before(due + 120_000),
  }
  run_vault(busy_vault(), pay(), tx)
}

test pay_two_requests_in_one_transaction() {
  // 100 and 50 shares redeem 110 and 55, both at the price before.
  let tx = pay_tx(
    busy_vault(),
    [withdrawal(requested, due), withdrawal(50_000_000, due - 60_000)],
    [
      vault(935_000_000, 850_000_000, 100_000_000),
      stable_output(wallet(owner), 110_000_000),
      stable_output(wallet(owner), 55_000_000),
    ],
    150_000_000,
  )
  run_vault(busy_vault(), pay(), tx)
}

test pay_two_requests_needs_two_outputs() fail {
  // One output of 165 is offered for both.
  let tx = pay_tx(
    busy_vault(),
    [withdrawal(requested, due), withdrawal(50_000_000, due)],
    [
      vault(935_000_000, 850_000_000, 100_000_000),
      stable_output(wallet(owner), 165_000_000),
    ],
    150_000_000,
  )
  run_vault(busy_vault(), pay(), tx)
}

test pay_burns_every_share_of_the_request() {
  // 100 shares are redeemed, 90 are burnt: 10 would stay in circulation
  // with nothing behind them.
  let tx = pay_tx(
    busy_vault(),
    [withdrawal(requested, due)],
    [
      vault(990_000_000, 910_000_000, 100_000_000),
      stable_output(wallet(owner), 110_000_000),
    ],
    90_000_000,
  )
  !run_vault(busy_vault(), pay(), tx)
}

test pay_burns_the_marker() {
  // The marker would leave the script and could dress up a forged request.
  let honest = pay_tx(
    busy_vault(),
    [withdrawal(requested, due)],
    [
      vault(990_000_000, 900_000_000, 100_000_000),
      stable_output(wallet(owner), 110_000_000),
    ],
    requested,
  )
  !run_vault(busy_vault(), pay(), honest |> minting(share_name, -requested))
}

test withdraw_without_a_request_is_refused() {
  // Shares from a wallet, burnt for their part at once: the old withdrawal.
  let tx = Transaction {
    ..tx_between(due, due + 120_000),
    inputs: [input(0, busy_vault())],
    reference_inputs: [settings(params())],
    extra_signatories: [owner],
    outputs: [
      vault(990_000_000, 900_000_000, 100_000_000),
      stable_output(wallet(owner), 110_000_000),
    ],
  }
    |> minting(share_name, -requested)
  !run_vault(busy_vault(), pay(), tx)
}

test pay_the_last_shares_when_nothing_is_at_risk() {
  let before = vault(liquid, shares, 0)
  let tx = pay_tx(
    before,
    [withdrawal(shares, due)],
    [vault(0, 0, 0), stable_output(wallet(owner), liquid)],
    shares,
  )
  run_vault(before, pay(), tx)
}

test pay_cannot_empty_the_shares_while_positions_are_open() {
  // All shares leave with what is free; the reserve would later settle into
  // a vault nobody owns.
  let before = vault(liquid, shares, 8_000_000)
  let tx = pay_tx(
    before,
    [withdrawal(shares, due)],
    [vault(0, 0, 8_000_000), stable_output(wallet(owner), liquid)],
    shares,
  )
  !run_vault(before, pay(), tx)
}

test pay_cannot_leave_a_dust_supply() {
  let before = vault(liquid, shares, 0)
  let tx = pay_tx(
    before,
    [withdrawal(999_000_001, due)],
    [vault(999_999, 999_999, 0), stable_output(wallet(owner), 999_000_001)],
    999_000_001,
  )
  !run_vault(before, pay(), tx)
}

test pay_nothing_burns_nothing() fail {
  // Nothing is free: the shares would be burnt for an empty payout.
  let before = vault(0, shares, 100_000_000)
  let tx = pay_tx(
    before,
    [withdrawal(requested, due)],
    [vault(0, shares - requested, 100_000_000), stable_output(wallet(owner), 0)],
    requested,
  )
  run_vault(before, pay(), tx)
}

// --------------------------------------------------------------------- cancel

fn cancel_tx(
  after: Output,
  requests: List<Withdrawal>,
  signers: List<ByteArray>,
) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [input(0, busy_vault()), ..request_inputs(requests)],
    outputs: [after],
    extra_signatories: signers,
  }
    |> minting(request_name, -list.length(requests))
}

fn cancel() -> MarketAction {
  Cancel { vault_out: 0 }
}

test cancel_by_the_owner() {
  // Before it is due, or after: the shares go back to whoever the owner says.
  let tx = cancel_tx(busy_vault(), [withdrawal(requested, due)], [owner])
  run_vault(busy_vault(), cancel(), tx)
}

test cancel_by_a_stranger() fail {
  let tx = cancel_tx(
    busy_vault(),
    [withdrawal(requested, due)],
    [fixtures.stranger],
  )
  run_vault(busy_vault(), cancel(), tx)
}

test cancel_needs_every_owner() fail {
  let other = Withdrawal {
    ..withdrawal(requested, due),
    owner: fixtures.session,
  }
  let tx = cancel_tx(busy_vault(), [withdrawal(requested, due), other], [owner])
  run_vault(busy_vault(), cancel(), tx)
}

test cancel_cannot_move_the_vault() {
  let tx = cancel_tx(
    vault(1_090_000_000, 1_000_000_000, 100_000_000),
    [withdrawal(requested, due)],
    [owner],
  )
  !run_vault(busy_vault(), cancel(), tx)
}

test cancel_burns_the_marker_and_nothing_else() {
  let tx = cancel_tx(busy_vault(), [withdrawal(requested, due)], [owner])
  let kept = Transaction { ..tx, mint: assets.zero }
  let with_shares = Transaction {
    ..tx,
    mint: assets.from_asset(market_hash, request_name, -1)
      |> assets.add(market_hash, share_name, 1_000_000),
  }
  and {
    !run_vault(busy_vault(), cancel(), kept),
    !run_vault(busy_vault(), cancel(), with_shares),
  }
}

test cancel_needs_a_request() {
  let tx = cancel_tx(busy_vault(), [], [owner])
  !run_vault(busy_vault(), cancel(), tx)
}

// -------------------------------------------------------------- request input

/// Run the request input (reference 1) of `tx` with `action`.
fn run_request_input(action: MarketAction, tx: Transaction) -> Bool {
  let datum: MarketDatum = WithdrawalState {
    withdrawal: withdrawal(requested, due),
  }
  market.spend(config(), Some(datum), action, ref(1), tx)
}

fn honest_pay_tx() -> Transaction {
  pay_tx(
    busy_vault(),
    [withdrawal(requested, due)],
    [
      vault(990_000_000, 900_000_000, 100_000_000),
      stable_output(wallet(owner), 110_000_000),
    ],
    requested,
  )
}

test request_input_is_spent_with_the_vault() {
  run_request_input(Close, honest_pay_tx())
}

test request_input_cannot_be_spent_without_the_vault() {
  // The shares and the marker are taken with no vault in the transaction.
  let tx = Transaction {
    ..tx_between(due, due + 120_000),
    inputs: [input(1, request_output(withdrawal(requested, due)))],
    outputs: [stable_output(wallet(fixtures.stranger), 0)],
  }
    |> minting(request_name, -1)
  !run_request_input(Close, tx)
}

test request_input_cannot_ride_along_a_deposit() {
  // The vault is spent with a deposit, which burns no marker: the request
  // input refuses, so its shares cannot be taken on the side.
  let tx = Transaction {
    ..placeholder,
    inputs: [
      input(0, busy_vault()),
      input(1, request_output(withdrawal(requested, due))),
    ],
    reference_inputs: [settings(params())],
    outputs: [vault(1_227_000_000, 1_100_000_000, 100_000_000)],
  }
    |> minting(share_name, 100_000_000)
  !run_request_input(Close, tx)
}

test request_input_takes_only_the_close_redeemer() {
  !run_request_input(cancel(), honest_pay_tx()) && !run_request_input(
    pay(),
    honest_pay_tx(),
  )
}

test a_deposit_cannot_burn_a_marker() {
  // The same transaction from the vault's side: a deposit fixes its mint.
  let tx = Transaction {
    ..placeholder,
    inputs: [
      input(0, busy_vault()),
      input(1, request_output(withdrawal(requested, due))),
    ],
    reference_inputs: [settings(params())],
    outputs: [vault(1_227_000_000, 1_100_000_000, 100_000_000)],
    mint: assets.from_asset(market_hash, share_name, 100_000_000)
      |> assets.add(market_hash, request_name, -1),
  }
  !run_vault(busy_vault(), Deposit { vault_out: 0 }, tx)
}

// ----------------------------------------------------------------------- open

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

// --------------------------------------------- decide, without the vault

/// A position (reference 1) closed on its own: no vault among the inputs.
fn decide_tx(opened: Position, outputs: List<Output>) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [input(1, position_output(opened))],
    reference_inputs: [settings(params())],
    outputs,
  }
}

/// The trader is paid at output 0 and the vault's part waits at output 1.
fn paid_and_left(price: SignedPrice) -> MarketAction {
  Decide { price, payout_out: 0, rest_out: 1 }
}

fn run_decide(opened: Position, action: MarketAction, tx: Transaction) -> Bool {
  market.spend(
    config(),
    Some(PositionState { position: opened }),
    action,
    ref(1),
    tx,
  )
}

fn won_tx() -> Transaction {
  decide_tx(
    higher(),
    [stable_output(wallet(owner), stake + reserve), decided_output(0)],
  )
}

test decide_a_win_pays_the_trader() {
  run_decide(higher(), paid_and_left(price_above), won_tx())
}

test decide_a_loss_leaves_it_all_for_the_vault() {
  let tx = decide_tx(higher(), [decided_output(stake + reserve)])
  run_decide(
    higher(),
    Decide { price: price_below, payout_out: 0, rest_out: 0 },
    tx,
  )
}

test decide_a_tie_returns_both_sides() {
  let tx = decide_tx(
    higher(),
    [stable_output(wallet(owner), stake), decided_output(reserve)],
  )
  run_decide(higher(), paid_and_left(price_equal), tx)
}

test decide_lower_wins_below_the_strike() {
  let lower = position(Lower, to_wallet())
  let tx = decide_tx(
    lower,
    [stable_output(wallet(owner), stake + reserve), decided_output(0)],
  )
  run_decide(lower, paid_and_left(price_below), tx)
}

test decide_a_win_into_the_trading_account() {
  let mine = position(Higher, to_account())
  let paid = Output {
    ..stable_output(account_address(), stake + reserve),
    datum: InlineDatum(fixtures.account()),
  }
  let tx = decide_tx(mine, [paid, decided_output(0)])
  run_decide(mine, paid_and_left(price_above), tx)
}

test decide_account_payout_needs_the_account_datum() {
  let mine = position(Higher, to_account())
  let tx = decide_tx(
    mine,
    [stable_output(account_address(), stake + reserve), decided_output(0)],
  )
  !run_decide(mine, paid_and_left(price_above), tx)
}

test decide_refuses_a_forged_price() {
  // The losing price with its number changed: the signature no longer fits.
  let forged = SignedPrice { ..price_below, price: 45_300_000 }
  !run_decide(higher(), paid_and_left(forged), won_tx())
}

test decide_needs_the_price_of_the_expiry() {
  // The price is the oracle's, but of another moment than the expiry.
  let other = Position { ..higher(), expiry: expiry + 60_000 }
  let tx = decide_tx(
    other,
    [stable_output(wallet(owner), stake + reserve), decided_output(0)],
  )
  !run_decide(other, paid_and_left(price_above), tx)
}

test decide_needs_the_price_of_the_feed() {
  let other = Position { ..higher(), feed: "BTC/USD" }
  let tx = decide_tx(
    other,
    [stable_output(wallet(owner), stake + reserve), decided_output(0)],
  )
  !run_decide(other, paid_and_left(price_above), tx)
}

test decide_reads_the_settings() fail {
  let tx = Transaction { ..won_tx(), reference_inputs: [] }
  run_decide(higher(), paid_and_left(price_above), tx)
}

test decide_checks_the_price_against_the_settings_key() {
  // The Settings name another oracle key: the same price proves nothing.
  let other = Params {
    ..params(),
    oracle: #"0000000000000000000000000000000000000000000000000000000000000001",
  }
  let tx = Transaction { ..won_tx(), reference_inputs: [settings(other)] }
  !run_decide(higher(), paid_and_left(price_above), tx)
}

test decide_must_pay_the_winner_in_full() {
  let tx = decide_tx(
    higher(),
    [stable_output(wallet(owner), stake + reserve - 1), decided_output(0)],
  )
  !run_decide(higher(), paid_and_left(price_above), tx)
}

test decide_must_pay_the_right_address() {
  let tx = decide_tx(
    higher(),
    [
      stable_output(wallet(fixtures.stranger), stake + reserve),
      decided_output(0),
    ],
  )
  !run_decide(higher(), paid_and_left(price_above), tx)
}

test decide_needs_the_payout_output() fail {
  // The winner's payout is said to be at an output that does not exist.
  let tx = decide_tx(higher(), [decided_output(0)])
  run_decide(
    higher(),
    Decide { price: price_above, payout_out: 5, rest_out: 0 },
    tx,
  )
}

test decide_cannot_keep_part_of_a_loss() {
  // Whoever closes the position keeps 1 unit of the losing stake.
  let tx = decide_tx(higher(), [decided_output(stake + reserve - 1)])
  !run_decide(
    higher(),
    Decide { price: price_below, payout_out: 0, rest_out: 0 },
    tx,
  )
}

test decide_cannot_keep_the_reserve_of_a_tie() {
  let tx = decide_tx(
    higher(),
    [stable_output(wallet(owner), stake), decided_output(reserve - 1)],
  )
  !run_decide(higher(), paid_and_left(price_equal), tx)
}

test decide_leaves_the_vaults_part_at_the_script() {
  let elsewhere = Output {
    ..decided_output(stake + reserve),
    address: wallet(fixtures.stranger),
  }
  let tx = decide_tx(higher(), [elsewhere])
  !run_decide(
    higher(),
    Decide { price: price_below, payout_out: 0, rest_out: 0 },
    tx,
  )
}

test decide_leaves_no_staking_part() {
  // The same script with a staking key of the closer's is another address.
  let staked = Output {
    ..decided_output(stake + reserve),
    address: market_address()
      |> address.with_delegation_key(fixtures.stranger),
  }
  let tx = decide_tx(higher(), [staked])
  !run_decide(
    higher(),
    Decide { price: price_below, payout_out: 0, rest_out: 0 },
    tx,
  )
}

test decide_keeps_the_position_token() {
  // The vault's part without the token: nothing would mark it as genuine.
  let bare = Output {
    ..decided_output(0),
    value: assets.from_lovelace(2_000_000)
      |> assets.add(stable_policy, stable_name, stake + reserve),
  }
  let tx = decide_tx(higher(), [bare])
  !run_decide(
    higher(),
    Decide { price: price_below, payout_out: 0, rest_out: 0 },
    tx,
  )
}

test decide_keeps_the_reserve_to_release() {
  let wrong = Output {
    ..decided_output(stake + reserve),
    datum: InlineDatum(DecidedState { reserve: reserve - 1 }),
  }
  let tx = decide_tx(higher(), [wrong])
  !run_decide(
    higher(),
    Decide { price: price_below, payout_out: 0, rest_out: 0 },
    tx,
  )
}

test decide_cannot_leave_an_open_position() {
  // What is left carries a position datum again: it could be closed twice.
  let again = Output {
    ..decided_output(stake + reserve),
    datum: InlineDatum(PositionState { position: higher() }),
  }
  let tx = decide_tx(higher(), [again])
  !run_decide(
    higher(),
    Decide { price: price_below, payout_out: 0, rest_out: 0 },
    tx,
  )
}

test decide_attaches_no_script() {
  let heavy = Output {
    ..decided_output(stake + reserve),
    reference_script: Some(market_hash),
  }
  let tx = decide_tx(higher(), [heavy])
  !run_decide(
    higher(),
    Decide { price: price_below, payout_out: 0, rest_out: 0 },
    tx,
  )
}

test decide_holds_no_foreign_token() {
  let stuffed = Output {
    ..decided_output(stake + reserve),
    value: decided_output(stake + reserve).value
      |> assets.add(stable_policy, "junk", 1),
  }
  let tx = decide_tx(higher(), [stuffed])
  !run_decide(
    higher(),
    Decide { price: price_below, payout_out: 0, rest_out: 0 },
    tx,
  )
}

test decide_one_position_at_a_time() {
  // Two winners of 18 each and one payout of 18: each input would count it.
  let tx = Transaction {
    ..won_tx(),
    inputs: [
      input(1, position_output(higher())),
      input(2, position_output(higher())),
    ],
  }
  !run_decide(higher(), paid_and_left(price_above), tx)
}

test decide_does_not_ride_with_the_vault() {
  let tx = Transaction {
    ..won_tx(),
    inputs: [input(0, opened_vault()), input(1, position_output(higher()))],
  }
  !run_decide(higher(), paid_and_left(price_above), tx)
}

test decide_burns_nothing() {
  let tx = won_tx() |> minting(position_name, -1)
  !run_decide(higher(), paid_and_left(price_above), tx)
}

test a_position_datum_without_the_token_cannot_be_decided() {
  let fake = Output {
    ..position_output(higher()),
    value: assets.from_lovelace(2_000_000)
      |> assets.add(stable_policy, stable_name, stake + reserve),
  }
  let tx = Transaction { ..won_tx(), inputs: [input(1, fake)] }
  !run_decide(higher(), paid_and_left(price_above), tx)
}

test vault_refuses_the_decide_redeemer() {
  let tx = settle_tx(
    opened_vault(),
    [higher()],
    [vault(liquid + stake, shares, 0)],
  )
  !run_vault(opened_vault(), paid_and_left(price_below), tx)
}

test request_input_refuses_the_decide_redeemer() {
  !run_request_input(paid_and_left(price_above), honest_pay_tx())
}

// ------------------------------------------- taking in a decided position

/// The vault (reference 0) with decided positions among the inputs.
fn take_in_tx(
  before: Output,
  decided: List<Output>,
  outputs: List<Output>,
) -> Transaction {
  let decided_inputs = list.indexed_map(
    decided,
    fn(index, output) { input(index + 1, output) },
  )
  Transaction {
    ..placeholder,
    inputs: [input(0, before), ..decided_inputs],
    reference_inputs: [settings(params())],
    outputs,
  }
    |> minting(position_name, -list.length(decided))
}

fn run_decided_input(action: MarketAction, tx: Transaction) -> Bool {
  market.spend(config(), Some(DecidedState { reserve }), action, ref(1), tx)
}

test settle_takes_in_a_decided_loss() {
  let before = opened_vault()
  let tx = take_in_tx(
    before,
    [decided_output(stake + reserve)],
    [vault(liquid + stake, shares, 0)],
  )
  run_vault(before, settle([]), tx) && run_decided_input(Close, tx)
}

test settle_takes_in_a_decided_win() {
  // The trader was paid everything: the vault only releases the reserve.
  let before = opened_vault()
  let tx = take_in_tx(
    before,
    [decided_output(0)],
    [vault(liquid - reserve, shares, 0)],
  )
  run_vault(before, settle([]), tx)
}

test settle_takes_in_a_decided_tie() {
  let before = opened_vault()
  let tx = take_in_tx(
    before,
    [decided_output(reserve)],
    [vault(liquid, shares, 0)],
  )
  run_vault(before, settle([]), tx)
}

test settle_closes_and_takes_in_together() {
  // An open winner paid now, next to a loser decided before.
  let before = vault(liquid - 2 * reserve, shares, 2 * reserve)
  let tx = Transaction {
    ..placeholder,
    inputs: [
      input(0, before),
      input(1, position_output(higher())),
      input(2, decided_output(stake + reserve)),
    ],
    reference_inputs: [settings(params())],
    outputs: [
      vault(liquid - 2 * reserve + stake + reserve, shares, 0),
      stable_output(wallet(owner), stake + reserve),
    ],
  }
    |> minting(position_name, -2)
  run_vault(before, settle([price_above]), tx)
}

test take_in_gives_the_vault_all_of_it() {
  // Whoever submits keeps 1 unit of what the decided position held.
  let before = opened_vault()
  let tx = take_in_tx(
    before,
    [decided_output(stake + reserve)],
    [vault(liquid + stake - 1, shares, 0)],
  )
  !run_vault(before, settle([]), tx)
}

test take_in_releases_the_reserve() {
  let before = opened_vault()
  let tx = take_in_tx(
    before,
    [decided_output(stake + reserve)],
    [vault(liquid + stake, shares, reserve)],
  )
  !run_vault(before, settle([]), tx)
}

test take_in_releases_no_more_than_the_reserve() {
  // Two positions are open; one was decided. Only its reserve is released.
  let before = vault(liquid - 2 * reserve, shares, 2 * reserve)
  let tx = take_in_tx(
    before,
    [decided_output(stake + reserve)],
    [vault(liquid - 2 * reserve + stake + reserve, shares, 0)],
  )
  !run_vault(before, settle([]), tx)
}

test take_in_burns_the_token() {
  let before = opened_vault()
  let tx = Transaction {
    ..take_in_tx(
      before,
      [decided_output(stake + reserve)],
      [vault(liquid + stake, shares, 0)],
    ),
    mint: assets.zero,
  }
  !run_vault(before, settle([]), tx) && !run_decided_input(Close, tx)
}

test a_decided_position_is_never_refunded() {
  // After the delay someone "refunds" a decided loss: stake to the trader.
  let before = opened_vault()
  let tx = Transaction {
    ..take_in_tx(
      before,
      [decided_output(stake + reserve)],
      [vault(liquid, shares, 0), stable_output(wallet(owner), stake)],
    ),
    validity_range: interval.after(expiry + 600_000),
  }
  !run_vault(before, Refund { vault_out: 0, payouts_from: 1 }, tx)
}

test refund_takes_in_a_decided_position_as_it_is() {
  let before = opened_vault()
  let tx = Transaction {
    ..take_in_tx(
      before,
      [decided_output(stake + reserve)],
      [vault(liquid + stake, shares, 0)],
    ),
    validity_range: interval.after(expiry + 600_000),
  }
  run_vault(before, Refund { vault_out: 0, payouts_from: 1 }, tx)
}

test decided_input_cannot_be_spent_without_the_vault() {
  let tx = Transaction {
    ..placeholder,
    inputs: [input(1, decided_output(stake + reserve))],
    outputs: [stable_output(wallet(fixtures.stranger), stake + reserve)],
  }
    |> minting(position_name, -1)
  !run_decided_input(Close, tx)
}

test decided_input_cannot_ride_along_a_deposit() {
  let before = opened_vault()
  let tx = Transaction {
    ..placeholder,
    inputs: [input(0, before), input(1, decided_output(stake + reserve))],
    outputs: [
      vault(liquid - reserve + 100_000_000, shares + 100_000_000, reserve),
      stable_output(wallet(fixtures.stranger), stake + reserve),
    ],
  }
    |> minting(share_name, 100_000_000)
  !run_decided_input(Close, tx)
}

test a_decided_position_cannot_be_decided_again() {
  let tx = Transaction {
    ..placeholder,
    inputs: [input(1, decided_output(stake + reserve))],
    reference_inputs: [settings(params())],
    outputs: [stable_output(wallet(owner), stake + reserve), decided_output(0)],
  }
  !run_decided_input(paid_and_left(price_above), tx)
}

test decided_input_takes_only_the_close_redeemer() {
  let before = opened_vault()
  let tx = take_in_tx(
    before,
    [decided_output(stake + reserve)],
    [vault(liquid + stake, shares, 0)],
  )
  !run_decided_input(Deposit { vault_out: 0 }, tx)
}

// --------------------------------------------- what the second review asked

test decide_cannot_use_the_price_of_a_later_moment() {
  // The position ran out a minute before the moment the price is for.
  let early = Position { ..higher(), expiry: expiry - 60_000 }
  let tx = decide_tx(
    early,
    [stable_output(wallet(owner), stake + reserve), decided_output(0)],
  )
  !run_decide(early, paid_and_left(price_above), tx)
}

test decide_needs_the_output_for_the_vault() fail {
  run_decide(
    higher(),
    Decide { price: price_above, payout_out: 0, rest_out: 2 },
    won_tx(),
  )
}

test decide_takes_no_negative_index() fail {
  run_decide(
    higher(),
    Decide { price: price_above, payout_out: 0, rest_out: -1 },
    won_tx(),
  )
}

test decide_leaves_an_inline_datum() fail {
  let hashed = Output {
    ..decided_output(0),
    datum: DatumHash(
      #"0000000000000000000000000000000000000000000000000000000000000000",
    ),
  }
  let tx = decide_tx(
    higher(),
    [stable_output(wallet(owner), stake + reserve), hashed],
  )
  run_decide(higher(), paid_and_left(price_above), tx)
}

test decide_mints_nothing_of_the_market() {
  // Not a position token: a share.
  let tx = won_tx() |> minting(share_name, 1)
  !run_decide(higher(), paid_and_left(price_above), tx)
}

test settle_takes_in_before_it_pays() {
  // The decided loser comes first among the inputs and takes no payout: the
  // one output after the vault is still the open winner's.
  let before = vault(liquid - 2 * reserve, shares, 2 * reserve)
  let tx = Transaction {
    ..placeholder,
    inputs: [
      input(0, before),
      input(1, decided_output(stake + reserve)),
      input(2, position_output(higher())),
    ],
    reference_inputs: [settings(params())],
    outputs: [
      vault(liquid - 2 * reserve + stake + reserve, shares, 0),
      stable_output(wallet(owner), stake + reserve),
    ],
  }
    |> minting(position_name, -2)
  run_vault(before, settle([price_above]), tx)
}

test a_position_token_under_another_datum_closes_nothing() fail {
  // A position token under a request's datum, next to a lost position that
  // settles as it should: no rule made the odd one, and none lets it by.
  let odd = Output {
    ..position_output(higher()),
    datum: InlineDatum(
      WithdrawalState { withdrawal: withdrawal(requested, due) },
    ),
  }
  let before = opened_vault()
  let tx = Transaction {
    ..placeholder,
    inputs: [
      input(0, before),
      input(1, position_output(higher())),
      input(2, odd),
    ],
    reference_inputs: [settings(params())],
    outputs: [vault(liquid + stake, shares, 0)],
  }
    |> minting(position_name, -1)
  run_vault(before, settle([price_below]), tx)
}

// ------------------------------------------------- a payout is a plain output

/// The output with one unit of a token nobody asked for.
fn stuffed(output: Output) -> Output {
  Output { ..output, value: output.value |> assets.add(market_hash, "junk", 1) }
}

/// The output with a script attached.
fn heavy(output: Output) -> Output {
  Output { ..output, reference_script: Some(market_hash) }
}

fn account_payout(amount: Int) -> Output {
  Output {
    ..stable_output(account_address(), amount),
    datum: InlineDatum(fixtures.account()),
  }
}

fn settle_into_the_account(paid: Output) -> Transaction {
  settle_tx(
    opened_vault(),
    [position(Higher, to_account())],
    [vault(liquid - reserve, shares, 0), paid],
  )
}

test settle_payout_holds_no_foreign_token() fail {
  // The win reaches the trading account next to a token the account's rules
  // would not let the trading key move.
  let tx = settle_into_the_account(stuffed(account_payout(stake + reserve)))
  run_vault(opened_vault(), settle([price_above]), tx)
}

test settle_payout_carries_no_script() fail {
  let tx = settle_into_the_account(heavy(account_payout(stake + reserve)))
  run_vault(opened_vault(), settle([price_above]), tx)
}

test settle_wallet_payout_holds_no_foreign_token() fail {
  let tx = settle_tx(
    opened_vault(),
    [higher()],
    [
      vault(liquid - reserve, shares, 0),
      stuffed(stable_output(wallet(owner), stake + reserve)),
    ],
  )
  run_vault(opened_vault(), settle([price_above]), tx)
}

test refund_payout_holds_no_foreign_token() fail {
  let tx = Transaction {
    ..settle_tx(
      opened_vault(),
      [higher()],
      [vault(liquid, shares, 0), stuffed(stable_output(wallet(owner), stake))],
    ),
    validity_range: interval.after(expiry + 600_000),
  }
  run_vault(opened_vault(), Refund { vault_out: 0, payouts_from: 1 }, tx)
}

test decide_payout_holds_no_foreign_token() {
  let mine = position(Higher, to_account())
  let tx = decide_tx(
    mine,
    [stuffed(account_payout(stake + reserve)), decided_output(0)],
  )
  !run_decide(mine, paid_and_left(price_above), tx)
}

test decide_payout_carries_no_script() {
  let mine = position(Higher, to_account())
  let tx = decide_tx(
    mine,
    [heavy(account_payout(stake + reserve)), decided_output(0)],
  )
  !run_decide(mine, paid_and_left(price_above), tx)
}

test pay_payout_holds_no_foreign_token() fail {
  let tx = pay_tx(
    busy_vault(),
    [withdrawal(requested, due)],
    [
      vault(990_000_000, 900_000_000, 100_000_000),
      stuffed(stable_output(wallet(owner), 110_000_000)),
    ],
    requested,
  )
  run_vault(busy_vault(), pay(), tx)
}

test pay_payout_carries_no_script() fail {
  let tx = pay_tx(
    busy_vault(),
    [withdrawal(requested, due)],
    [
      vault(990_000_000, 900_000_000, 100_000_000),
      heavy(stable_output(wallet(owner), 110_000_000)),
    ],
    requested,
  )
  run_vault(busy_vault(), pay(), tx)
}

// ------------------------------------- a paying transaction has one checker

/// A second instance of the market: the same rules under another hash.
const other_market: PolicyId =
  #"0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b"

fn other_market_address() -> Address {
  address.from_script(other_market)
}

/// A winning position of the same trader at the other market.
fn other_position() -> Output {
  Output {
    ..position_output(higher()),
    address: other_market_address(),
    value: assets.from_lovelace(2_000_000)
      |> assets.add(other_market, position_name, 1)
      |> assets.add(stable_policy, stable_name, stake + reserve),
  }
}

/// What it leaves at its own market once decided.
fn other_decided() -> Output {
  Output {
    ..decided_output(0),
    address: other_market_address(),
    value: assets.from_lovelace(2_000_000)
      |> assets.add(other_market, position_name, 1),
  }
}

/// The transaction with one more input.
fn with_input(tx: Transaction, extra: Input) -> Transaction {
  Transaction { ..tx, inputs: list.concat(tx.inputs, [extra]) }
}

/// An input from the trading account's script.
fn account_input() -> Input {
  input(7, fixtures.account_output(50_000_000, 2_000_000))
}

/// An input from a wallet: whoever pays the fee.
fn wallet_input() -> Input {
  input(8, stable_output(wallet(fixtures.stranger), 0))
}

test decide_shares_no_payout_with_another_market() {
  // The trader won 18 at each of two markets. One output of 18 would pass for
  // both, and the other 18 would leave with whoever built the transaction.
  let tx = Transaction {
    ..placeholder,
    inputs: [input(1, position_output(higher())), input(2, other_position())],
    reference_inputs: [settings(params())],
    outputs: [
      stable_output(wallet(owner), stake + reserve),
      decided_output(0),
      other_decided(),
      stable_output(wallet(fixtures.stranger), stake + reserve),
    ],
  }
  and {
    // This market refuses its position,
    !run_decide(higher(), paid_and_left(price_above), tx),
    // and so does the other one, which is the same code.
    !market.spend(
      config(),
      Some(PositionState { position: higher() }),
      Decide { price: price_above, payout_out: 0, rest_out: 2 },
      ref(2),
      tx,
    ),
  }
}

test decide_spends_from_no_other_script() {
  !run_decide(
    higher(),
    paid_and_left(price_above),
    won_tx() |> with_input(account_input()),
  )
}

test decide_next_to_a_wallet_input() {
  run_decide(
    higher(),
    paid_and_left(price_above),
    won_tx() |> with_input(wallet_input()),
  )
}

fn honest_settle_tx() -> Transaction {
  settle_tx(
    opened_vault(),
    [higher()],
    [
      vault(liquid - reserve, shares, 0),
      stable_output(wallet(owner), stake + reserve),
    ],
  )
}

test settle_spends_from_no_other_script() {
  !run_vault(
    opened_vault(),
    settle([price_above]),
    honest_settle_tx() |> with_input(account_input()),
  )
}

test settle_shares_no_payout_with_another_market() {
  !run_vault(
    opened_vault(),
    settle([price_above]),
    honest_settle_tx() |> with_input(input(2, other_position())),
  )
}

test settle_next_to_a_wallet_input() {
  run_vault(
    opened_vault(),
    settle([price_above]),
    honest_settle_tx() |> with_input(wallet_input()),
  )
}

test refund_spends_from_no_other_script() {
  !run_vault(
    opened_vault(),
    Refund { vault_out: 0, payouts_from: 1 },
    refund_tx(expiry + 600_000) |> with_input(account_input()),
  )
}

fn honest_withdraw_tx() -> Transaction {
  pay_tx(
    busy_vault(),
    [withdrawal(requested, due)],
    [
      vault(990_000_000, 900_000_000, 100_000_000),
      stable_output(wallet(owner), 110_000_000),
    ],
    requested,
  )
}

test pay_spends_from_no_other_script() {
  !run_vault(
    busy_vault(),
    pay(),
    honest_withdraw_tx() |> with_input(account_input()),
  )
}

test pay_next_to_a_wallet_input() {
  run_vault(
    busy_vault(),
    pay(),
    honest_withdraw_tx() |> with_input(wallet_input()),
  )
}
