/**
 * Statistics for deciding whether a candidate deck beats a baseline with as few
 * games as possible: Wilson intervals, paired-game scoring and a sequential

 * one observation: +1 candidate won both, 0 split, -1 baseline won both.
 */

export function wilsonInterval(successes: number, n: number, z = 1.96): [number, number] {
  if (n <= 0) return [0, 1];
  const p = successes / n;
  const d = 1 + (z * z) / n;
  const c = p + (z * z) / (2 * n);
  const m = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return [Math.max(0, (c - m) / d), Math.min(1, (c + m) / d)];
}

export type PairOutcome = -1 | 0 | 1;

/** Score one seed-matched pair of games (each true when the deck won that game). */
export function pairOutcome(candidateWon: boolean, baselineWon: boolean): PairOutcome {
  return candidateWon === baselineWon ? 0 : candidateWon ? 1 : -1;
}

export interface SprtOptions {
  /** Minimum win-rate lift worth detecting (H1), default 0.03. */
  lift?: number;
  alpha?: number;
  beta?: number;
}

export interface SprtState {
  llr: number;
  pairs: number;
  decision: "continue" | "accept" | "reject";
}

/**
 * Sequential test on discordant pairs. H0: the candidate wins a discordant pair with
 * probability 0.5. H1: it wins with probability 0.5 + 3 * lift (a pair-level win share
 * of that size corresponds to roughly a `lift` game win-rate gain when about a third
 * of pairs are discordant). Concordant pairs carry no information and are ignored.
 */
export function sprt(outcomes: readonly PairOutcome[], opts: SprtOptions = {}): SprtState {
  const lift = opts.lift ?? 0.03;
  const alpha = opts.alpha ?? 0.05;
  const beta = opts.beta ?? 0.05;
  const p1 = Math.min(0.95, 0.5 + lift * 3);
  const upper = Math.log((1 - beta) / alpha);
  const lower = Math.log(beta / (1 - alpha));
  let llr = 0;
  for (const o of outcomes) {
    if (o === 1) llr += Math.log(p1 / 0.5);
    else if (o === -1) llr += Math.log((1 - p1) / 0.5);
  }
  const decision = llr >= upper ? "accept" : llr <= lower ? "reject" : "continue";
  return { llr, pairs: outcomes.length, decision };
}

/** Games needed per arm to detect `lift` with unpaired games (two-sided 95%, 80% power). */
export function unpairedGamesNeeded(lift: number, base = 0.5): number {
  const variance = 2 * base * (1 - base);
  return Math.ceil(((1.96 + 0.84) ** 2 * variance) / (lift * lift));
}
