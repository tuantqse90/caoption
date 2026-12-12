//// The price oracle as the market sees it: a signed price for a feed at a
//// time. This module is the only place that knows how a price is proven, so
//// another proof (for example a Pyth update read from a withdrawal) replaces
//// it without touching the market rules.

use aiken/collection/list
use aiken/crypto.{VerificationKey}
use aiken/primitive/bytearray
use tick/types.{SignedPrice}

/// Domain separator of the signed message.
pub const domain = "TICK"

/// The bytes the oracle signs: the domain, the feed with its length, then the
/// time and the price as 8-byte big-endian integers.
pub fn message(feed: ByteArray, time: Int, price: Int) -> ByteArray {
  domain
    |> bytearray.concat(
        bytearray.from_int_big_endian(bytearray.length(feed), 1),
      )
    |> bytearray.concat(feed)
    |> bytearray.concat(bytearray.from_int_big_endian(time, 8))
    |> bytearray.concat(bytearray.from_int_big_endian(price, 8))
}

pub fn verify(key: VerificationKey, signed: SignedPrice) -> Bool {
  crypto.verify_ed25519_signature(
    key,
    message(signed.feed, signed.time, signed.price),
    signed.signature,
  )
}

/// The price of `feed` at `time` among verified prices.
pub fn price_at(
  prices: List<SignedPrice>,
  feed: ByteArray,
  time: Int,
) -> Option<Int> {
  list.find(prices, fn(p) { p.feed == feed && p.time == time })
    |> option_map_price
}

fn option_map_price(found: Option<SignedPrice>) -> Option<Int> {
  when found is {
    Some(p) -> Some(p.price)
    None -> None
  }
}
