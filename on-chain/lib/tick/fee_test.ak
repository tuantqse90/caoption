//// Tests of the protocol's fee: the vault sets it aside when a position
//// opens, it is no part of the vault's worth, no other action moves it, and
//// only the treasury takes it out. Each attack has its own failing
//// transaction.

use aiken/collection/list
use aiken/interval
use cardano/assets
use cardano/transaction.{InlineDatum, Input, Output, Transaction, placeholder}
use tick/fixtures.{
  config, decided_output, expiry, higher, input, lands_by, market_address,
  market_hash, opened_at, oracle_hash, owner, params, position_output,
  price_below, ref, request_output, reserve, settings, stable_output, stake,
  stranger, treasury, tx_between, vault, vault_owing, wallet, withdrawal,
}
use tick/market.{position_name, request_name, share_name, vault_name}
use tick/types.{
  Cancel, Close, Collect, Deposit, Init, MarketAction, MarketDatum, Open, Params,
  Position, Refund, Request, Settle, VaultState, Withdraw, Withdrawal,
}

const liquid = 1_000_000_000

const shares = 1_000_000_000

/// Half a percent of the stake of 10.
const fee = 50_000

/// Fees of earlier trades, waiting in the vault.
const owed = 700_000

/// The Settings with the fee on: 0.5% of every stake.
fn charging() -> Params {
  Params { ..params(), protocol_fee_bps: 50 }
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

// ----------------------------------------------------------------------- open

fn open_tx(
  current: Params,
  before: Output,
  opened: Position,
  after: Output,
) -> Transaction {
  Transaction {
    ..tx_between(opened_at, lands_by),
    inputs: [input(0, before)],
    reference_inputs: [settings(current)],
    outputs: [after, position_output(opened)],
    extra_signatories: [oracle_hash()],
  }
    |> minting(position_name, 1)
}

fn open() -> MarketAction {
  Open { vault_out: 0, position_out: 1 }
}

/// Open the test position (10 staked, 8 reserved) from `before` into `after`.
fn opens(current: Params, before: Output, after: Output) -> Bool {
  run_vault(before, open(), open_tx(current, before, higher(), after))
}

test open_sets_the_fee_aside() {
  // The vault gives the reserve to the position and keeps 0.05 for the
  // protocol: its own money falls by both.
  opens(
    charging(),
    vault(liquid, shares, 0),
    vault_owing(liquid - reserve - fee, shares, reserve, fee),
  )
}

test open_adds_to_the_fees_already_owed() {
  opens(
    charging(),
    vault_owing(liquid, shares, 0, owed),
    vault_owing(liquid - reserve - fee, shares, reserve, owed + fee),
  )
}

test open_cannot_skip_the_fee() {
  !opens(
    charging(),
    vault(liquid, shares, 0),
    vault(liquid - reserve, shares, reserve),
  )
}

test open_cannot_book_the_fee_without_paying_it() {
  // The datum owes the fee, and the vault's own money did not fall by it:
  // somebody else would have paid it in.
  !opens(
    charging(),
    vault(liquid, shares, 0),
    vault_owing(liquid - reserve, shares, reserve, fee),
  )
}

test open_cannot_take_more_than_the_fee() {
  !opens(
    charging(),
    vault(liquid, shares, 0),
    vault_owing(liquid - reserve - 2 * fee, shares, reserve, 2 * fee),
  )
}

test open_cannot_take_the_fee_out_of_the_vault() {
  // The vault's own money falls by the fee, and the fee is not there: it left
  // with the transaction.
  !opens(
    charging(),
    vault(liquid, shares, 0),
    vault(liquid - reserve - fee, shares, reserve),
  )
}

test open_cannot_forget_the_fees_already_owed() {
  // What was owed before is booked back as the vault's own money.
  !opens(
    charging(),
    vault_owing(liquid, shares, 0, owed),
    vault_owing(liquid + owed - reserve - fee, shares, reserve, fee),
  )
}

test open_without_a_fee_leaves_the_fees_alone() {
  and {
    opens(
      params(),
      vault_owing(liquid, shares, 0, owed),
      vault_owing(liquid - reserve, shares, reserve, owed),
    ),
    !opens(
      params(),
      vault_owing(liquid, shares, 0, owed),
      vault_owing(liquid - reserve - fee, shares, reserve, owed + fee),
    ),
  }
}

test open_fee_is_capped_at_two_percent() {
  // 2% of 10 is 0.2, the most. The Settings cannot make it 2.01%.
  let most = Params { ..params(), protocol_fee_bps: 200 }
  let over = Params { ..params(), protocol_fee_bps: 201 }
  and {
    opens(
      most,
      vault(liquid, shares, 0),
      vault_owing(liquid - reserve - 200_000, shares, reserve, 200_000),
    ),
    !opens(
      over,
      vault(liquid, shares, 0),
      vault_owing(liquid - reserve - 201_000, shares, reserve, 201_000),
    ),
  }
}

test open_fee_cannot_be_negative() {
  // A negative rate would move fees already owed back into the vault.
  let negative = Params { ..params(), protocol_fee_bps: -50 }
  !opens(
    negative,
    vault_owing(liquid, shares, 0, owed),
    vault_owing(liquid - reserve + fee, shares, reserve, owed - fee),
  )
}

test open_fee_is_at_most_the_vault_s_margin() {
  // A win pays 99.5%: on 10 staked the vault expects 0.025 at even odds. A
  // fee of 0.25% takes all of it and is allowed; 0.5% is more and is not.
  let wide = Params { ..params(), payout_max_bps: 10_000 }
  let thin = Position { ..higher(), reserve: 9_950_000 }
  let run = fn(bps: Int, taken: Int) {
    let current = Params { ..wide, protocol_fee_bps: bps }
    let before = vault(liquid, shares, 0)
    let after = vault_owing(
      liquid - 9_950_000 - taken,
      shares,
      9_950_000,
      taken,
    )
    run_vault(before, open(), open_tx(current, before, thin, after))
  }
  and {
    run(25, 25_000),
    !run(50, 50_000),
  }
}

test fees_do_not_count_toward_exposure() {
  // 30 of the vault's own and 1,000 owed to the protocol: a quarter of 30 may
  // be reserved, so a reserve of 8 is too much, whatever the UTxO holds.
  let before = vault_owing(30_000_000, shares, 0, 1_000_000_000)
  !opens(
    charging(),
    before,
    vault_owing(
      30_000_000 - reserve - fee,
      shares,
      reserve,
      1_000_000_000 + fee,
    ),
  )
}

test open_cannot_pay_winnings_out_of_the_fees() fail {
  // 5 of the vault's own and 100 owed: a reserve of 8 does not fit, even with
  // no exposure cap. The UTxO holds enough; the vault's part of it would go
  // below zero.
  let loose = Params { ..charging(), max_exposure_bps: 100_000 }
  let before = vault_owing(5_000_000, shares, 0, 100_000_000)
  opens(
    loose,
    before,
    vault_owing(5_000_000 - reserve - fee, shares, reserve, 100_000_000 + fee),
  )
}

// -------------------------------------------------- the fees are not the vault's

test init_starts_with_no_fees() {
  let owing = Output {
    address: market_address(),
    value: assets.from_lovelace(3_000_000)
      |> assets.add(market_hash, vault_name, 1),
    datum: InlineDatum(VaultState { shares: 0, reserved: 0, fees: 1 }),
    reference_script: None,
  }
  let tx = Transaction {
    ..placeholder,
    inputs: [input(7, stable_output(wallet(owner), 0))],
    outputs: [owing],
    mint: assets.from_asset(market_hash, vault_name, 1),
  }
  !market.mint(ref(7), Init, market_hash, tx)
}

fn deposit_tx(before: Output, after: Output, issued: Int) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [input(0, before)],
    reference_inputs: [settings(params())],
    outputs: [after],
  }
    |> minting(share_name, issued)
}

test fees_are_no_part_of_the_share_price() {
  // 1,000 of its own for 500 shares, and 1,000 owed to the protocol: a share
  // costs 2, not 4. A deposit of 100 buys 50 shares, and no more.
  let before = vault_owing(1_000_000_000, 500_000_000, 0, 1_000_000_000)
  let buy = fn(issued: Int) {
    let after = vault_owing(
      1_100_000_000,
      500_000_000 + issued,
      0,
      1_000_000_000,
    )
    run_vault(
      before,
      Deposit { vault_out: 0 },
      deposit_tx(before, after, issued),
    )
  }
  and {
    buy(50_000_000),
    !buy(50_000_001),
  }
}

test deposit_cannot_be_paid_with_the_fees() fail {
  // Nothing is paid in: the fees owed are booked as a deposit and shares are
  // minted for them.
  let before = vault_owing(liquid, shares, 0, owed)
  let after = vault(liquid + owed, shares + owed, 0)
  run_vault(before, Deposit { vault_out: 0 }, deposit_tx(before, after, owed))
}

const requested = 100_000_000

const due = 1_800_001_860_000

fn request_inputs(requests: List<Withdrawal>) -> List<Input> {
  list.indexed_map(
    requests,
    fn(index, request) { input(index + 1, request_output(request)) },
  )
}

/// Pay the test request from `before`, signed by its owner.
fn pay_tx(before: Output, outputs: List<Output>) -> Transaction {
  Transaction {
    ..tx_between(due, due + 120_000),
    inputs: [input(0, before), ..request_inputs([withdrawal(requested, due)])],
    reference_inputs: [settings(params())],
    extra_signatories: [owner],
    outputs,
    mint: assets.from_asset(market_hash, share_name, -requested)
      |> assets.add(market_hash, request_name, -1),
  }
}

fn pay() -> MarketAction {
  Withdraw { vault_out: 0, payouts_from: 1 }
}

test a_withdrawal_is_paid_from_the_vault_s_own_money() {
  // 1,000 of its own for 1,000 shares and 500 owed to the protocol: 100
  // shares redeem 100. The fees stay.
  let before = vault_owing(liquid, shares, 0, 500_000_000)
  let tx = pay_tx(
    before,
    [
      vault_owing(liquid - 100_000_000, shares - requested, 0, 500_000_000),
      stable_output(wallet(owner), 100_000_000),
    ],
  )
  run_vault(before, pay(), tx)
}

test a_withdrawal_cannot_be_paid_from_the_fees() fail {
  // The same request paid 150: its part of everything the UTxO holds.
  let before = vault_owing(liquid, shares, 0, 500_000_000)
  let tx = pay_tx(
    before,
    [
      vault_owing(liquid - 100_000_000, shares - requested, 0, 450_000_000),
      stable_output(wallet(owner), 150_000_000),
    ],
  )
  run_vault(before, pay(), tx)
}

fn request_tx(after: Output) -> Transaction {
  Transaction {
    ..tx_between(opened_at, lands_by),
    inputs: [input(0, vault_owing(liquid, shares, 0, owed))],
    reference_inputs: [settings(params())],
    outputs: [
      after,
      request_output(withdrawal(requested, lands_by + 1_800_000)),
    ],
  }
    |> minting(request_name, 1)
}

fn requests(after: Output) -> Bool {
  run_vault(
    vault_owing(liquid, shares, 0, owed),
    Request { vault_out: 0, request_out: 1 },
    request_tx(after),
  )
}

test a_request_keeps_the_fees() {
  requests(vault_owing(liquid, shares, 0, owed))
}

test a_request_cannot_move_the_fees() fail {
  requests(vault(liquid + owed, shares, 0))
}

fn cancel_tx(after: Output) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [
      input(0, vault_owing(liquid, shares, 0, owed)),
      ..request_inputs([withdrawal(requested, due)])
    ],
    outputs: [after],
    extra_signatories: [owner],
  }
    |> minting(request_name, -1)
}

fn cancels(after: Output) -> Bool {
  run_vault(
    vault_owing(liquid, shares, 0, owed),
    Cancel { vault_out: 0 },
    cancel_tx(after),
  )
}

test a_cancellation_keeps_the_fees() {
  cancels(vault_owing(liquid, shares, 0, owed))
}

test a_cancellation_cannot_move_the_fees() fail {
  cancels(vault(liquid + owed, shares, 0))
}

/// A vault with the test position open, owing fees.
fn busy() -> Output {
  vault_owing(liquid - reserve, shares, reserve, owed)
}

fn close_tx(outputs: List<Output>) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [input(0, busy()), input(1, position_output(higher()))],
    reference_inputs: [settings(params())],
    outputs,
  }
    |> minting(position_name, -1)
}

fn settle() -> MarketAction {
  Settle { vault_out: 0, payouts_from: 1, prices: [price_below] }
}

test a_settlement_keeps_the_fees() {
  // The trade is lost: stake and reserve come to the vault, the fees stay.
  run_vault(
    busy(),
    settle(),
    close_tx([vault_owing(liquid + stake, shares, 0, owed)]),
  )
}

test a_settlement_cannot_book_the_fees_as_the_vault_s() fail {
  run_vault(
    busy(),
    settle(),
    close_tx([vault(liquid + stake + owed, shares, 0)]),
  )
}

test a_settlement_cannot_take_the_fees_out() fail {
  // The vault gets what it is due, and the fees left with the transaction.
  run_vault(busy(), settle(), close_tx([vault(liquid + stake, shares, 0)]))
}

fn refund_tx(outputs: List<Output>) -> Transaction {
  Transaction {
    ..close_tx(outputs),
    validity_range: interval.after(expiry + 600_000),
  }
}

fn refund() -> MarketAction {
  Refund { vault_out: 0, payouts_from: 1 }
}

test a_refund_keeps_the_fees() {
  run_vault(
    busy(),
    refund(),
    refund_tx(
      [
        vault_owing(liquid, shares, 0, owed),
        stable_output(wallet(owner), stake),
      ],
    ),
  )
}

test a_refund_cannot_give_the_fee_back() fail {
  // The trade never ended, the trader has the stake back: the fee it paid for
  // stays the protocol's.
  run_vault(
    busy(),
    refund(),
    refund_tx(
      [
        vault_owing(liquid + fee, shares, 0, owed - fee),
        stable_output(wallet(owner), stake),
      ],
    ),
  )
}

/// Take a position decided without the vault in: it holds the vault's part.
fn take_in_tx(held: Int, outputs: List<Output>) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [input(0, busy()), input(1, decided_output(held))],
    reference_inputs: [settings(params())],
    outputs,
  }
    |> minting(position_name, -1)
}

fn take_in() -> MarketAction {
  Settle { vault_out: 0, payouts_from: 1, prices: [] }
}

test taking_a_decided_position_in_keeps_the_fees() {
  and {
    // A lost trade left stake and reserve: all of it becomes the vault's own.
    run_vault(
      busy(),
      take_in(),
      take_in_tx(
        stake + reserve,
        [vault_owing(liquid + stake, shares, 0, owed)],
      ),
    ),
    // A won trade left nothing: the reserve is released and that is all.
    run_vault(
      busy(),
      take_in(),
      take_in_tx(0, [vault_owing(liquid - reserve, shares, 0, owed)]),
    ),
  }
}

test taking_a_decided_position_in_cannot_book_it_as_fees() fail {
  // One of what it held goes to the protocol instead of the vault.
  run_vault(
    busy(),
    take_in(),
    take_in_tx(
      stake + reserve,
      [vault_owing(liquid + stake - 1_000_000, shares, 0, owed + 1_000_000)],
    ),
  )
}

// -------------------------------------------------------------------- collect

fn collect_tx(after: Output, signers: List<ByteArray>) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [input(0, busy())],
    reference_inputs: [settings(params())],
    outputs: [after, stable_output(wallet(treasury), owed)],
    extra_signatories: signers,
  }
}

fn collect() -> MarketAction {
  Collect { vault_out: 0 }
}

fn collects(after: Output, signers: List<ByteArray>) -> Bool {
  run_vault(busy(), collect(), collect_tx(after, signers))
}

test the_treasury_collects_the_fees() {
  // While a position is open: nothing of the vault's moves.
  collects(vault(liquid - reserve, shares, reserve), [treasury])
}

test the_treasury_collects_a_part() {
  collects(
    vault_owing(liquid - reserve, shares, reserve, owed - 200_000),
    [treasury],
  )
}

test collect_needs_the_treasury_s_signature() {
  let after = vault(liquid - reserve, shares, reserve)
  and {
    !collects(after, []),
    !collects(after, [stranger]),
    !collects(after, [owner]),
    // Not the oracle either: it signs prices, it does not move funds.
    !collects(after, [oracle_hash()]),
  }
}

test collect_follows_the_treasury_in_the_settings() {
  // The Settings name another key: the old one collects nothing.
  let moved = Params { ..params(), treasury: stranger }
  let tx = Transaction {
    ..collect_tx(vault(liquid - reserve, shares, reserve), [treasury]),
    reference_inputs: [settings(moved)],
  }
  and {
    !run_vault(busy(), collect(), tx),
    run_vault(
      busy(),
      collect(),
      Transaction { ..tx, extra_signatories: [stranger] },
    ),
  }
}

test collect_reads_the_settings() fail {
  let blind = Transaction {
    ..collect_tx(vault(liquid - reserve, shares, reserve), [treasury]),
    reference_inputs: [],
  }
  run_vault(busy(), collect(), blind)
}

test collect_cannot_take_from_the_vault() {
  // One unit more than the fees: it would come out of the providers' money.
  !collects(vault(liquid - reserve - 1, shares, reserve), [treasury])
}

test collect_cannot_leave_negative_fees() fail {
  // The same theft, hidden in the datum: one unit more leaves the UTxO and
  // the fees are booked at minus one, so the vault's part looks untouched.
  let after = Output {
    ..vault(liquid - reserve - 1, shares, reserve),
    datum: InlineDatum(VaultState { shares, reserved: reserve, fees: -1 }),
  }
  collects(after, [treasury])
}

test collect_takes_something() {
  and {
    // Nothing taken.
    !collects(busy(), [treasury]),
    // Fees added.
    !collects(
      vault_owing(liquid - reserve, shares, reserve, owed + 1),
      [treasury],
    ),
  }
}

test collect_cannot_release_what_is_set_aside() {
  // The reserve of the open position is booked as free.
  !collects(vault(liquid - reserve, shares, 0), [treasury])
}

test collect_cannot_change_the_shares() {
  and {
    !collects(vault(liquid - reserve, shares - 1, reserve), [treasury]),
    !collects(vault(liquid - reserve, shares + 1, reserve), [treasury]),
  }
}

test collect_mints_nothing() {
  let after = vault(liquid - reserve, shares, reserve)
  and {
    !run_vault(
      busy(),
      collect(),
      collect_tx(after, [treasury]) |> minting(share_name, 1_000_000),
    ),
    // No position is closed along the way: its token cannot be burnt.
    !run_vault(
      busy(),
      collect(),
      collect_tx(after, [treasury]) |> minting(position_name, -1),
    ),
    !run_vault(
      busy(),
      collect(),
      collect_tx(after, [treasury]) |> minting(request_name, -1),
    ),
  }
}

test collect_keeps_the_vault_s_ada() fail {
  let after = vault(liquid - reserve, shares, reserve)
  let poorer = Output { ..after, value: assets.add(after.value, "", "", -1) }
  collects(poorer, [treasury])
}

test collect_keeps_the_vault_at_the_script() fail {
  let after = vault(liquid - reserve, shares, reserve)
  collects(Output { ..after, address: wallet(treasury) }, [treasury])
}

test nobody_else_s_action_collects() fail {
  // The treasury signs a cancellation that takes the fees out: only `Collect`
  // moves them.
  run_vault(
    vault_owing(liquid, shares, 0, owed),
    Cancel { vault_out: 0 },
    Transaction {
      ..cancel_tx(vault(liquid, shares, 0)),
      extra_signatories: [owner, treasury],
    },
  )
}

test collect_cannot_take_a_decided_position_in() {
  // A position decided without the vault holds the vault's part. Only a
  // settlement or a refund takes it in: `Collect` refuses the burn of its
  // token, and it cannot be spent without that burn.
  let decided = decided_output(stake + reserve)
  let tx = Transaction {
    ..collect_tx(vault(liquid - reserve, shares, reserve), [treasury]),
    inputs: [input(0, busy()), input(1, decided)],
  }
  expect InlineDatum(data) = decided.datum
  expect datum: MarketDatum = data
  and {
    !run_vault(busy(), collect(), tx |> minting(position_name, -1)),
    !market.spend(config(), Some(datum), Close, ref(1), tx),
  }
}
