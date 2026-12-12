// What the Vault screen works out from the service's answers. Pure functions:
// no chain, no service.

/** A fraction as a percentage with its sign: `+23.8%`, `-4.2%`, `+1,250%`. */
export function signedPct(fraction: number): string {
  const pct = fraction * 100;
  const abs = Math.abs(pct);
  const digits =
    abs >= 1000 ? Math.round(abs).toLocaleString("en-US") : abs >= 100 ? abs.toFixed(0) : abs >= 0.05 ? abs.toFixed(1) : abs.toFixed(2);
  return `${pct < 0 ? "-" : "+"}${digits}%`;
}

/**
 * Shares to lock for a withdrawal worth `amount` at the exit price (a share's
 * part of what is free in the vault), and whether that is all of them.
 */
export function sharesToWithdraw(
  amount: bigint,
  vault: { liquid: bigint; shares: bigint },
  yours: { shares: bigint; value: bigint },
): { shares: bigint; whole: boolean } {
  // Within a cent of the whole share: take every share, so none is left as dust.
  const whole = amount <= yours.value && yours.value - amount < 10_000n;
  if (whole) return { shares: yours.shares, whole };
  return { shares: vault.liquid > 0n ? (amount * vault.shares) / vault.liquid : 0n, whole };
}

/** Shares a deposit of `amount` buys at the entry price. */
export function sharesForDeposit(amount: bigint, entryPrice: number, shares: bigint): bigint {
  if (shares === 0n) return amount;
  if (!(entryPrice > 0)) return 0n;
  return BigInt(Math.floor(Number(amount) / entryPrice));
}

/** `80 to 84%`: what a win pays across the markets, as a part of the stake. */
export function payoutRange(feeds: { payoutBps: number }[]): string {
  if (feeds.length === 0) return "less than 100%";
  const all = feeds.map((f) => f.payoutBps / 100);
  const lo = Math.min(...all);
  const hi = Math.max(...all);
  return lo === hi ? `${lo.toFixed(0)}%` : `${lo.toFixed(0)} to ${hi.toFixed(0)}%`;
}

/** `$8 to $10`: what the vault keeps on average of every $100 staked, at even odds. */
export function edgeRange(feeds: { payoutBps: number }[]): string {
  if (feeds.length === 0) return "a few dollars";
  const all = feeds.map((f) => (10_000 - f.payoutBps) / 200);
  const lo = Math.min(...all);
  const hi = Math.max(...all);
  const money = (v: number) => `$${v % 1 === 0 ? v.toFixed(0) : v.toFixed(1)}`;
  return lo === hi ? money(lo) : `${money(lo)} to ${money(hi)}`;
}
