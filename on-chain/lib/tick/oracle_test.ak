use tick/fixtures.{oracle_key, price_above, price_below, price_equal}
use tick/oracle
use tick/types.{SignedPrice}

test message_layout() {
  // "TICK", length 7, "ADA/USD", then time and price as 8 bytes each.
  oracle.message("ADA/USD", 1_800_000_180_000, 45_300_000) == #"5449434b074144412f555344000001a3185f0f200000000002b33920"
}

test verifies_signed_prices() {
  oracle.verify(oracle_key, price_above) && oracle.verify(
    oracle_key,
    price_below,
  ) && oracle.verify(oracle_key, price_equal)
}

test refuses_a_changed_price() {
  !oracle.verify(oracle_key, SignedPrice { ..price_above, price: 45_300_001 })
}

test refuses_a_changed_time() {
  !oracle.verify(
    oracle_key,
    SignedPrice { ..price_above, time: 1_800_000_240_000 },
  )
}

test refuses_a_changed_feed() {
  !oracle.verify(oracle_key, SignedPrice { ..price_above, feed: "BTC/USD" })
}

test refuses_another_key() {
  !oracle.verify(
    #"0000000000000000000000000000000000000000000000000000000000000001",
    price_above,
  )
}

test finds_the_price_of_a_feed_at_a_time() {
  oracle.price_at([price_above], "ADA/USD", 1_800_000_180_000) == Some(
    45_300_000,
  ) && oracle.price_at([price_above], "ADA/USD", 1_800_000_240_000) == None && oracle.price_at(
    [price_above],
    "BTC/USD",
    1_800_000_180_000,
  ) == None
}
