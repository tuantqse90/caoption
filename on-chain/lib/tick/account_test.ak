//// Tests of the trading account: what the owner may do, and the little a
//// trading key may do.

use aiken/interval
use cardano/assets
use cardano/transaction.{InlineDatum, Output, Transaction, placeholder}
use tick/account
use tick/fixtures.{
  account_address, account_output, decided_output, input, lands_by, market_hash,
  opened_at, owner, position, position_output, ref, reserve, session,
  stable_name, stable_output, stable_policy, stake, stranger, to_account,
  to_wallet, tx_between, wallet,
}
use tick/market.{position_name}
use tick/types.{
  Account, AccountAction, Higher, Manage, Payout, Position, PositionState, Trade,
}

fn run(action: AccountAction, tx: Transaction) -> Bool {
  account.spend(
    market_hash,
    stable_policy,
    stable_name,
    Some(fixtures.account()),
    action,
    ref(0),
    tx,
  )
}

const balance = 100_000_000

const ada = 5_000_000

/// A trade from the account: the account UTxO in, the rest of it and a
/// position that pays back to the account out.
fn trade_tx(signer: ByteArray, back: Output, opened: Position) -> Transaction {
  Transaction {
    ..tx_between(opened_at, lands_by),
    inputs: [input(0, account_output(balance, ada))],
    outputs: [back, position_output(opened)],
    extra_signatories: [signer],
  }
}

fn mine() -> Position {
  position(Higher, to_account())
}

test owner_manages_the_account() {
  let tx = Transaction {
    ..placeholder,
    inputs: [input(0, account_output(balance, ada))],
    outputs: [stable_output(wallet(owner), balance)],
    extra_signatories: [owner],
  }
  run(Manage, tx)
}

test trading_key_cannot_manage() {
  let tx = Transaction {
    ..placeholder,
    inputs: [input(0, account_output(balance, ada))],
    outputs: [stable_output(wallet(stranger), balance)],
    extra_signatories: [session],
  }
  !run(Manage, tx)
}

test nobody_else_manages() {
  let tx = Transaction {
    ..placeholder,
    inputs: [input(0, account_output(balance, ada))],
    extra_signatories: [stranger],
  }
  !run(Manage, tx)
}

test trading_key_opens_a_position() {
  run(Trade, trade_tx(session, account_output(balance - stake, ada), mine()))
}

test owner_can_trade_too() {
  // The owner's signature needs no session and no end of validity.
  let tx = Transaction {
    ..trade_tx(owner, account_output(balance - stake, ada), mine()),
    validity_range: interval.everything,
  }
  run(Trade, tx)
}

test stranger_cannot_trade() {
  !run(Trade, trade_tx(stranger, account_output(balance - stake, ada), mine()))
}

test expired_trading_key_cannot_trade() {
  // The session ends at 1,800,003,600,000; this may land one millisecond later.
  let tx = Transaction {
    ..trade_tx(session, account_output(balance - stake, ada), mine()),
    validity_range: interval.between(opened_at, 1_800_003_600_001),
  }
  !run(Trade, tx)
}

test trading_key_needs_an_end_of_validity() fail {
  let tx = Transaction {
    ..trade_tx(session, account_output(balance - stake, ada), mine()),
    validity_range: interval.after(opened_at),
  }
  run(Trade, tx)
}

test trading_key_cannot_take_stablecoin() {
  // 10 staked, but 11 left the account.
  !run(
    Trade,
    trade_tx(session, account_output(balance - stake - 1_000_000, ada), mine()),
  )
}

test trading_key_cannot_take_ada() {
  !run(
    Trade,
    trade_tx(session, account_output(balance - stake, ada - 1), mine()),
  )
}

test trading_key_cannot_pay_out_elsewhere() {
  // The position would pay its win to a wallet, not back to the account.
  let diverted = position(Higher, to_wallet())
  !run(Trade, trade_tx(session, account_output(balance - stake, ada), diverted))
}

test trading_key_cannot_pay_out_to_another_account_datum() {
  // Same account script, but a datum whose trading key is someone else's.
  let other: Data = Account {
    owner,
    session: stranger,
    session_expiry: 1_800_003_600_000,
  }
  let diverted = position(
    Higher,
    Payout { address: account_address(), datum: Some(other) },
  )
  !run(Trade, trade_tx(session, account_output(balance - stake, ada), diverted))
}

test position_must_be_the_owners() {
  let foreign = Position { ..mine(), owner: stranger }
  !run(Trade, trade_tx(session, account_output(balance - stake, ada), foreign))
}

test a_position_without_the_market_token_does_not_count() {
  // An output shaped like a position, at the market address, that the market
  // never accepted: it holds no position token.
  let genuine = position_output(mine())
  let fake = Output {
    ..genuine,
    value: assets.from_lovelace(2_000_000)
      |> assets.add(stable_policy, stable_name, stake + reserve),
  }
  let tx = Transaction {
    ..trade_tx(session, account_output(balance - stake, ada), mine()),
    outputs: [account_output(balance - stake, ada), fake],
  }
  !run(Trade, tx)
}

test a_position_token_elsewhere_does_not_count() {
  // The token sits at a wallet address, not at the market script.
  let moved = Output { ..position_output(mine()), address: wallet(stranger) }
  let tx = Transaction {
    ..trade_tx(session, account_output(balance - stake, ada), mine()),
    outputs: [account_output(balance - stake, ada), moved],
  }
  !run(Trade, tx)
}

test trade_must_open_a_position() {
  // The trading key just moves the funds back: allowed by value, pointless,
  // and refused.
  let tx = Transaction {
    ..trade_tx(session, account_output(balance, ada), mine()),
    outputs: [account_output(balance, ada)],
  }
  !run(Trade, tx)
}

test two_inputs_cannot_share_one_output() {
  // Two account UTxOs of 100 each go in, one of 190 and a 10 position come
  // out. Either input alone would be satisfied; together they are not.
  let tx = Transaction {
    ..trade_tx(session, account_output(2 * balance - stake, 2 * ada), mine()),
    inputs: [
      input(0, account_output(balance, ada)),
      input(1, account_output(balance, ada)),
    ],
  }
  let short = Transaction {
    ..tx,
    outputs: [account_output(balance - stake, 2 * ada), position_output(mine())],
  }
  run(Trade, tx) && !run(Trade, short)
}

test another_accounts_output_does_not_count() {
  // The funds come back to the account script but under another datum.
  let other = Output {
    ..account_output(balance - stake, ada),
    datum: InlineDatum(
      Account { owner: stranger, session: stranger, session_expiry: 0 },
    ),
  }
  !run(Trade, trade_tx(session, other, mine()))
}

test trading_key_cannot_stuff_the_account() fail {
  // A foreign token in the account output would make it awkward to spend.
  let back = account_output(balance - stake, ada)
  let stuffed = Output {
    ..back,
    value: back.value |> assets.add(#"ee", "junk", 1),
  }
  run(Trade, trade_tx(session, stuffed, mine()))
}

test trading_key_cannot_attach_a_script() fail {
  let back = Output {
    ..account_output(balance - stake, ada),
    reference_script: Some(market_hash),
  }
  run(Trade, trade_tx(session, back, mine()))
}

test payout_units_can_be_spent_together() {
  // A win paid by settlement is a second UTxO of the account; the next trade
  // gathers both.
  let tx = Transaction {
    ..trade_tx(
      session,
      account_output(balance + 18_000_000 - stake, 7_000_000),
      mine(),
    ),
    inputs: [
      input(0, account_output(balance, ada)),
      input(1, account_output(18_000_000, 2_000_000)),
    ],
  }
  run(Trade, tx)
}

test spend_needs_a_datum() fail {
  account.spend(
    market_hash,
    stable_policy,
    stable_name,
    None,
    Manage,
    ref(0),
    placeholder,
  )
}

test position_marker_name() {
  position_name == "POS" && PositionState { position: mine() } != PositionState {
    position: position(Higher, to_wallet()),
  }
}

test a_trade_does_not_ride_with_a_decided_position() fail {
  // A position decided without the vault pays its trader in the same
  // transaction. If a trade could ride along, that payout into the account
  // would count as what the account gets back.
  let tx = Transaction {
    ..trade_tx(session, account_output(balance - stake, ada), mine()),
    outputs: [
      account_output(balance - stake, ada),
      position_output(mine()),
      decided_output(0),
    ],
  }
  run(Trade, tx)
}
