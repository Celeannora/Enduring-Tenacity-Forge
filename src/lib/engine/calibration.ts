/**
 * Evaluator calibration. A simulator is only useful if it ranks decks the way
 * real players' results do. This module compares how the engine rates each field
 * archetype (its share-weighted win rate against the other archetypes) with the
 * archetype's real ladder win rate, and derives a per-archetype reliability
 * weight from the absolute error: results against an opponent the engine rates far
 * from reality, in either direction, count for less.
 */

export interface ArchetypeResult {
  /** Archetype id of the deck being rated. */
  deckId: string;
  matchups: { archetypeId: string; wins: number; losses: number }[];
}

export interface CalibrationRow {
  archetypeId: string;
  engineWinRate: number;
  realWinRate: number;
  /** z-score of the engine rate minus z-score of the real rate across the field. */
  gap: number;
  reliability: number;
}

export interface CalibrationReport {
  rows: CalibrationRow[];
  /** Spearman rank correlation between engine and real win rates; 1 means the engine ranks the field like players do. */
  spearman: number;
}

export function rank(values: number[]): number[] {
  const order = values.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v || a.i - b.i);
  const ranks = new Array<number>(values.length).fill(0);
  let i = 0;
  while (i < order.length) {
    let j = i;
    while (j + 1 < order.length && order[j + 1].v === order[i].v) j++;
    const avg = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) ranks[order[k].i] = avg;
    i = j + 1;
  }
  return ranks;
}

export function pearson(xs: number[], ys: number[]): number {
  const n = xs.length;
  if (n < 2) return 0;
  const mx = xs.reduce((s, x) => s + x, 0) / n;
  const my = ys.reduce((s, y) => s + y, 0) / n;
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) {
    sxy += (xs[i] - mx) * (ys[i] - my);
    sxx += (xs[i] - mx) ** 2;
    syy += (ys[i] - my) ** 2;
  }
  return sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : 0;
}

export const spearman = (xs: number[], ys: number[]) => pearson(rank(xs), rank(ys));

const zScores = (xs: number[]): number[] => {
  const m = xs.reduce((s, x) => s + x, 0) / xs.length;
  const sd = Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / xs.length) || 1;
  return xs.map((x) => (x - m) / sd);
};

/** Share-weighted win rate of each deck against every other archetype (mirror excluded). */
export function engineFieldRates(results: ArchetypeResult[], shares: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of results) {
    let num = 0, den = 0;
    for (const m of r.matchups) {
      if (m.archetypeId === r.deckId) continue;
      const decided = m.wins + m.losses;
      if (decided === 0) continue;
      const share = Math.max(0, shares[m.archetypeId] ?? 0) || 1e-9;
      num += (m.wins / decided) * share;
      den += share;
    }
    if (den > 0) out[r.deckId] = num / den;
  }
  return out;
}

export function calibrate(engineRates: Record<string, number>, realRates: Record<string, number>): CalibrationReport {
  const ids = Object.keys(engineRates).filter((id) => realRates[id] !== undefined).sort();
  const e = ids.map((id) => engineRates[id]);
  const r = ids.map((id) => realRates[id]);
  const ze = zScores(e), zr = zScores(r);
  const rows = ids.map((id, i) => {
    const gap = ze[i] - zr[i];
    // An archetype the engine rates far from reality is mispiloted (too weak) or
    // flattered by the engine's quirks (too strong). Results against it say little
    // about how a deck fares against the real deck, so they are discounted either way.
    // Judge by absolute error: z-scores can cancel when the engine and reality are both
    // at the bottom of the field, which hid a 45-point miss. Errors up to 5 points are
    // tolerated; past 25 points the opponent is quarantined at the floor weight.
    const error = Math.abs(e[i] - r[i]);
    const reliability = Math.max(0.1, Math.min(1, 1 - Math.max(0, error - 0.05) / 0.2));
    return { archetypeId: id, engineWinRate: e[i], realWinRate: r[i], gap, reliability };
  });
  return { rows, spearman: spearman(e, r) };
}

/** Meta-share weighted win rate where each matchup is also weighted by the opponent's reliability. */
export function calibratedWinRate(
  matchups: { archetypeId: string; metaShare: number; winRate: number | null }[],
  reliability: Record<string, number>,
): number | null {
  let num = 0, den = 0;
  for (const m of matchups) {
    if (m.winRate === null) continue;
    const w = Math.max(0, m.metaShare) * (reliability[m.archetypeId] ?? 1);
    num += m.winRate * w;
    den += w;
  }
  return den > 0 ? num / den : null;
}
