/** One fixed-budget, independent challenge of a frozen list against its original.
 * Callers supply fresh, disjoint game streams, not the games used for selection.
 * All rates are conditional on decided games, on the same fixed field.
 */
export const DEFAULT_VALIDATION_GAMES = 600;
export const MIN_GAIN = 0.02;
const ONE_SIDED_95 = 1.645;

export interface Tally { wins: number; losses: number }
export interface MatchupTally extends Tally {
  archetypeId: string;
  metaShare: number;
  draws?: number;
  withheld?: boolean;
}
export interface Measurement extends Tally {
  rate: number | null;
  /** Omit only for a genuinely pooled, equally sampled field. */
  matchups?: readonly MatchupTally[];
}

export interface PromotionDecision {
  status: "promoted" | "rejected" | "inconclusive";
  reason: string;
  base: Measurement;
  variant: Measurement;
  diff: number | null;
  /** Approximate two-sided 95% interval for the field-weighted difference. */
  ci95: [number, number] | null;
  /** One-sided 95% lower bound used for promotion. */
  low: number | null;
}

const count = (n: number) => Number.isSafeInteger(n) && n >= 0;

/** Zero shares get no weight unless the whole field has no shares. */
export function measurementFromMatchups(matchups: readonly MatchupTally[]): Measurement {
  let wins = 0, losses = 0, totalShare = 0;
  const ids = new Set<string>();
  for (const row of matchups) {
    const { archetypeId, metaShare, draws = 0 } = row;
    if (!archetypeId || ids.has(archetypeId) || row.withheld ||
        !Number.isFinite(metaShare) || metaShare < 0 || !count(draws) ||
        !count(row.wins) || !count(row.losses) || row.wins + row.losses === 0) {
      return { wins: 0, losses: 0, rate: null, matchups };
    }
    ids.add(archetypeId);
    totalShare += metaShare;
    wins += row.wins;
    losses += row.losses;
  }
  const score = matchups.reduce((sum, row) =>
    sum + (totalShare ? row.metaShare : 1) * (row.wins / (row.wins + row.losses)), 0);
  const rate = matchups.length ? score / (totalShare || matchups.length) : null;
  return { wins, losses, rate, matchups };
}

/** No renormalizing around dropped opponents, even when both lists dropped them. */
export function sameField(a: Measurement, b: Measurement): boolean {
  if (!a.matchups || !b.matchups) return a.matchups === b.matchups;
  const shares = new Map(a.matchups.map((row) => [row.archetypeId, row.metaShare]));
  return shares.size === b.matchups.length &&
    b.matchups.every((row) => shares.get(row.archetypeId) === row.metaShare);
}

/** Reject incomplete budgets, missing matchups and inconsistent summary rates. */
export function completeMeasurement(m: Measurement, games: number, opponents: number): m is Measurement & { rate: number } {
  if (!count(games) || !games || !count(opponents) || !opponents ||
      m.rate === null || !Number.isFinite(m.rate) || m.rate < 0 || m.rate > 1 ||
      !count(m.wins) || !count(m.losses)) return false;
  if (!m.matchups) {
    return m.wins + m.losses === games * opponents &&
      Math.abs(m.rate - m.wins / (m.wins + m.losses)) < 1e-9;
  }
  if (m.matchups.length !== opponents ||
      m.matchups.some((r) => r.wins + r.losses + (r.draws ?? 0) !== games)) return false;
  const check = measurementFromMatchups(m.matchups);
  return check.rate !== null && Math.abs(check.rate - m.rate) < 1e-9 &&
    check.wins === m.wins && check.losses === m.losses;
}

/** Inverse sum of squared per-game weights. A concentrated field supplies
 * less information than the same number of equally weighted games.
 */
export function effectiveGames(m: Measurement): number {
  if (!m.matchups) return m.wins + m.losses;
  const share = m.matchups.reduce((sum, r) => sum + r.metaShare, 0);
  return 1 / m.matchups.reduce((sum, r) => {
    const w = share ? r.metaShare / share : 1 / m.matchups!.length;
    return sum + w * w / (r.wins + r.losses);
  }, 0);
}

export function evaluatePromotion(
  base: Measurement, variant: Measurement, gamesPerOpponent: number, opponentCount: number,
): PromotionDecision {
  const inconclusive = (reason: string): PromotionDecision =>
    ({ status: "inconclusive", reason, base, variant, diff: null, ci95: null, low: null });
  if (!completeMeasurement(base, gamesPerOpponent, opponentCount) ||
      !completeMeasurement(variant, gamesPerOpponent, opponentCount) || !sameField(base, variant)) {
    return inconclusive("The validation field, records or game counts did not match the fixed budget.");
  }
  const na = effectiveGames(base), nb = effectiveGames(variant);
  if (gamesPerOpponent * opponentCount < DEFAULT_VALIDATION_GAMES || Math.min(na, nb) < 30) {
    return inconclusive("Not enough validation games for promotion. The result is exploratory only.");
  }
  // Independent Bernoulli games on a fixed field. Use the worst-case variance
  // 1/4 in every stratum, not a pooled plug-in variance or a zero spread for
  // undefeated records. This is a normal approximation, not a cluster bound.
  const se = Math.sqrt(0.25 * (1 / na + 1 / nb));
  const diff = variant.rate - base.rate;
  const low = diff - ONE_SIDED_95 * se;
  const passed = low > 0 && diff >= MIN_GAIN;
  return {
    status: passed ? "promoted" : "rejected",
    reason: passed ? "The whole list passed independent validation."
      : "Independent validation did not establish enough improvement. The original list stays.",
    base, variant, diff, low,
    ci95: [Math.max(-1, diff - 1.96 * se), Math.min(1, diff + 1.96 * se)],
  };
}
