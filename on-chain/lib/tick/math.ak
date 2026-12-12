//// The arithmetic of the vault and of a position's outcome. Everything
//// rounds against whoever is acting, so the vault never gives out more than
//// it should.

use tick/types.{Higher, Lower, Side}

/// The smallest share supply the vault may have, other than none. It keeps
/// a share's price from being pushed up by a tiny supply.
pub const min_shares = 1_000_000

/// May `minted` shares be issued for `amount` paid into a vault worth `nav`
/// with `shares` outstanding?
pub fn deposit_ok(nav: Int, shares: Int, amount: Int, minted: Int) -> Bool {
  if shares == 0 {
    minted == amount && amount >= min_shares
  } else {
    amount > 0 && minted > 0 && nav > 0 && minted * nav <= amount * shares
  }
}

/// May `amount` be paid out for `burnt` shares?
pub fn withdraw_ok(nav: Int, shares: Int, amount: Int, burnt: Int) -> Bool {
  amount > 0 && burnt > 0 && burnt <= shares && amount * shares <= burnt * nav
}

/// Is `reserve` within the payout band for `stake`?
pub fn reserve_ok(stake: Int, reserve: Int, min_bps: Int, max_bps: Int) -> Bool {
  reserve * 10_000 >= stake * min_bps && reserve * 10_000 <= stake * max_bps
}

/// Is the vault's exposure within its cap?
pub fn exposure_ok(reserved: Int, nav: Int, max_bps: Int) -> Bool {
  reserved * 10_000 <= nav * max_bps
}

/// What a position pays at `price`: (to the trader, to the vault).
pub fn outcome(
  side: Side,
  strike: Int,
  price: Int,
  stake: Int,
  reserve: Int,
) -> (Int, Int) {
  if price == strike {
    (stake, reserve)
  } else {
    let wins = when side is {
      Higher -> price > strike
      Lower -> price < strike
    }
    if wins {
      (stake + reserve, 0)
    } else {
      (0, stake + reserve)
    }
  }
}

test first_deposit_is_one_to_one() {
  deposit_ok(0, 0, 5_000_000, 5_000_000) && !deposit_ok(
    0,
    0,
    5_000_000,
    6_000_000,
  ) && !deposit_ok(0, 0, 999_999, 999_999)
}

test deposit_rounds_against_depositor() {
  // NAV 300 for 200 shares: 100 buys at most 66 shares.
  deposit_ok(300, 200, 100, 66) && !deposit_ok(300, 200, 100, 67)
}

test deposit_into_empty_vault_with_shares_is_refused() {
  !deposit_ok(0, 200, 100, 1)
}

test withdraw_rounds_against_withdrawer() {
  // NAV 300 for 200 shares: 67 shares redeem at most 100.
  withdraw_ok(300, 200, 100, 67) && !withdraw_ok(300, 200, 101, 67) && !withdraw_ok(
    300,
    200,
    100,
    201,
  )
}

test reserve_band() {
  reserve_ok(100, 80, 7000, 9000) && !reserve_ok(100, 69, 7000, 9000) && !reserve_ok(
    100,
    91,
    7000,
    9000,
  )
}

test outcomes() {
  and {
    outcome(Higher, 100, 101, 10, 8) == (18, 0),
    outcome(Higher, 100, 99, 10, 8) == (0, 18),
    outcome(Lower, 100, 99, 10, 8) == (18, 0),
    outcome(Lower, 100, 101, 10, 8) == (0, 18),
    outcome(Higher, 100, 100, 10, 8) == (10, 8),
    outcome(Lower, 100, 100, 10, 8) == (10, 8),
  }
}
