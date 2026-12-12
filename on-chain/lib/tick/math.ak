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

/// The vault's worth with every open position counted as won: what is free,
/// what is set aside, and the stakes that would come with it. The stakes are
/// not in the vault's datum; they are at most the reserves over the lowest
/// payout, rounded up. A deposit buys shares at this.
pub fn entry_nav(liquid: Int, reserved: Int, payout_min_bps: Int) -> Int {
  liquid + reserved + ( reserved * 10_000 + payout_min_bps - 1 ) / payout_min_bps
}

/// Is at most `max_bps` of the vault set aside for open positions? Then the
/// exit price is close to the share price, and a due request may be paid
/// without asking its owner.
pub fn quiet(liquid: Int, reserved: Int, max_bps: Int) -> Bool {
  reserved * 10_000 <= max_bps * ( liquid + reserved )
}

/// What `burnt` shares redeem with every open position counted as lost: their
/// part of what is free, rounded down. It never touches what is set aside.
pub fn claim_amount(liquid: Int, shares: Int, burnt: Int) -> Int {
  burnt * liquid / shares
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

test entry_nav_counts_open_positions_as_won() {
  and {
    // Nothing open: what is free.
    entry_nav(1_000, 0, 7_000) == 1_000,
    // 70 set aside at a lowest payout of 70%: stakes of at most 100.
    entry_nav(930, 70, 7_000) == 1_100,
    // Rounded up, against the depositor.
    entry_nav(900, 100, 7_000) == 1_143,
  }
}

test quiet_is_a_part_of_the_vault() {
  and {
    quiet(1_000, 0, 100),
    // 10 of 1,000 is 1%.
    quiet(990, 10, 100),
    !quiet(989, 11, 100),
    // Nothing is quiet at 0%, except nothing at stake.
    quiet(1_000, 0, 0),
    !quiet(999, 1, 0),
  }
}

test claim_rounds_against_the_one_leaving() {
  and {
    // 300 free for 200 shares: 67 shares redeem 100, not 100.5.
    claim_amount(300, 200, 67) == 100,
    // Every share redeems everything that is free, and no more.
    claim_amount(300, 200, 200) == 300,
    claim_amount(0, 200, 67) == 0,
  }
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
