/**
 * engine/stats.ts — Small, dependency-free statistics for simulated matchups.
 */

/** z for a two-sided 95% interval. */
export const Z_95 = 1.959963984540054;

/**
 * Wilson score interval for a binomial proportion.
 * Returns null when n is 0 (the proportion is undefined).
 */
export function wilsonInterval(successes: number, n: number, z: number = Z_95): [number, number] | null {
  if (!Number.isFinite(successes) || !Number.isFinite(n) || n <= 0) return null;
  if (successes < 0 || successes > n) throw new RangeError(`successes (${successes}) must be within [0, ${n}]`);
  const p = successes / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const centre = (p + z2 / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
  return [Math.max(0, centre - half), Math.min(1, centre + half)];
}

/**
 * Games needed so the normal-approximation 95% margin is at most `margin`
 * (e.g. 0.05 for ±5 points) at an expected rate `p` (worst case 0.5).
 */
export function gamesForMargin(margin: number, p = 0.5, z: number = Z_95): number {
  if (!(margin > 0 && margin < 1)) throw new RangeError("margin must be in (0, 1)");
  if (!(p >= 0 && p <= 1)) throw new RangeError("p must be in [0, 1]");
  return Math.ceil((z * z * p * (1 - p)) / (margin * margin));
}
