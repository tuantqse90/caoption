// The arithmetic of the vault and of a position's outcome: the same formulas
// as on-chain/lib/tick/math.ak, on bigint. Off-chain code picks the amounts;
// the validator checks them.

/** The smallest share supply the vault may have, other than none. */
export const MIN_SHARES = 1_000_000n;

/** Shares issued for `amount` paid into a vault worth `nav` with `shares` out. */
export function sharesForDeposit(nav: bigint, shares: bigint, amount: bigint): bigint {
  if (shares === 0n) return amount;
  if (nav <= 0n) return 0n;
  return (amount * shares) / nav;
}

/** The stablecoin paid out for `burnt` shares. */
export function amountForShares(nav: bigint, shares: bigint, burnt: bigint): bigint {
  if (shares === 0n) return 0n;
  return (burnt * nav) / shares;
}

/** The vault's reserve for a stake at a payout in basis points. */
export function reserveFor(stake: bigint, payoutBps: number): bigint {
  return (stake * BigInt(payoutBps)) / 10_000n;
}

/** Is `reserve` within the payout band for `stake`? */
export function reserveOk(stake: bigint, reserve: bigint, minBps: number, maxBps: number): boolean {
  return reserve * 10_000n >= stake * BigInt(minBps) && reserve * 10_000n <= stake * BigInt(maxBps);
}

/** Is the vault's exposure within its cap? */
export function exposureOk(reserved: bigint, nav: bigint, maxBps: number): boolean {
  return reserved * 10_000n <= nav * BigInt(maxBps);
}

export type Side = "higher" | "lower";
export type Result = "won" | "lost" | "tie";

/** How a position ends at `price`. */
export function resultAt(side: Side, strike: bigint, price: bigint): Result {
  if (price === strike) return "tie";
  const wins = side === "higher" ? price > strike : price < strike;
  return wins ? "won" : "lost";
}

/** What a position pays: to the trader and to the vault. */
export function outcome(
  result: Result | "refund",
  stake: bigint,
  reserve: bigint,
): { toTrader: bigint; toVault: bigint } {
  if (result === "won") return { toTrader: stake + reserve, toVault: 0n };
  if (result === "lost") return { toTrader: 0n, toVault: stake + reserve };
  return { toTrader: stake, toVault: reserve };
}

/** The share price as a number, for display only. */
export function sharePrice(nav: bigint, shares: bigint): number {
  return shares === 0n ? 1 : Number(nav) / Number(shares);
}
