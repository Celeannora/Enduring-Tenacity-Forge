/**
 * Fits the matchup model to observed directional matchup data. Each labelled
 * pair says deck A is favoured over deck B; we learn one weight per strategic
 * feature so that sigmoid(w . (phi(A) - phi(B))) is high for the winner. The
 * model is antisymmetric by construction (no intercept) and ridge-regularised;
 * leave-one-out accuracy is reported so overfitting is visible.
 */
import type { DeckProfile } from "./deckProfile";

export const FEATURES = [
  "removal", "sweepers", "counters", "creatures", "cheapCreatures", "evasive", "resilient",
  "lifegain", "flow", "graveyard", "engine", "reach", "speed", "avgCmc",
] as const;
export type FeatureName = (typeof FEATURES)[number];

export function featureVector(p: DeckProfile): number[] {
  return FEATURES.map((f) => (f === "avgCmc" ? p.avgCmc / 4 : (p[f] as number)));
}

export interface LabelledPair { winner: DeckProfile; loser: DeckProfile; weight: number }

export interface MatchupWeights {
  features: readonly FeatureName[];
  weights: number[];
  /** Per-feature scale used to standardise differences. */
  scale: number[];
  lambda: number;
  pairs: number;
  looAccuracy: number;
}

const sigmoid = (z: number) => 1 / (1 + Math.exp(-z));

function diffs(pairs: LabelledPair[], scale: number[]): Array<{ x: number[]; w: number }> {
  return pairs.map((p) => {
    const a = featureVector(p.winner);
    const b = featureVector(p.loser);
    return { x: a.map((v, i) => (v - b[i]) / scale[i]), w: p.weight };
  });
}

function trainRidge(rows: Array<{ x: number[]; w: number }>, lambda: number, dim: number): number[] {
  const w = new Array<number>(dim).fill(0);
  // Each pair also contributes its mirror (-x, label 0), which makes the objective symmetric.
  for (let epoch = 0; epoch < 600; epoch++) {
    const grad = new Array<number>(dim).fill(0);
    for (const r of rows) {
      const z = r.x.reduce((s, v, i) => s + v * w[i], 0);
      const err = (1 - sigmoid(z)) * r.w; // d loglik / dz for the winner orientation
      for (let i = 0; i < dim; i++) grad[i] += 2 * err * r.x[i]; // mirror doubles the gradient
    }
    for (let i = 0; i < dim; i++) w[i] += (0.05 * (grad[i] - 2 * lambda * w[i])) / Math.max(1, rows.length);
  }
  return w;
}

export function fitMatchupWeights(pairs: LabelledPair[], lambdas = [0.3, 1, 3, 10]): MatchupWeights {
  const all = [...pairs.flatMap((p) => [featureVector(p.winner), featureVector(p.loser)])];
  const dim = FEATURES.length;
  const scale = Array.from({ length: dim }, (_, i) => {
    const vals = all.map((v) => v[i]);
    const mean = vals.reduce((s, v) => s + v, 0) / vals.length;
    const sd = Math.sqrt(vals.reduce((s, v) => s + (v - mean) ** 2, 0) / vals.length);
    return sd > 1e-6 ? sd : 1;
  });
  let best: { lambda: number; acc: number } = { lambda: lambdas[0], acc: -1 };
  for (const lambda of lambdas) {
    let hit = 0;
    for (let k = 0; k < pairs.length; k++) {
      const train = pairs.filter((_, i) => i !== k);
      const w = trainRidge(diffs(train, scale), lambda, dim);
      const [held] = diffs([pairs[k]], scale);
      const z = held.x.reduce((s, v, i) => s + v * w[i], 0);
      if (z > 0) hit++;
    }
    const acc = hit / pairs.length;
    if (acc > best.acc) best = { lambda, acc };
  }
  const weights = trainRidge(diffs(pairs, scale), best.lambda, dim);
  return { features: FEATURES, weights, scale, lambda: best.lambda, pairs: pairs.length, looAccuracy: best.acc };
}

/** Logit advantage of A over B under fitted weights (antisymmetric). */
export function pairingLogit(fit: Pick<MatchupWeights, "weights" | "scale">, a: DeckProfile, b: DeckProfile): number {
  const fa = featureVector(a);
  const fb = featureVector(b);
  return fa.reduce((s, v, i) => s + ((v - fb[i]) / fit.scale[i]) * fit.weights[i], 0);
}
