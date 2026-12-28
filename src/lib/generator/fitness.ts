/**
 * Deck fitness: one interpretable heuristic, not a calibrated win rate against a
 * field, built from signals that do not depend on a game-AI's skill:
 *   base strength  = 0.5 minus execution failures (screw, flood, do-nothing,
 *                    wasted mana, missing card flow/answers), plus speed/plan terms
 *   matchup spread = field-weighted pairing of the deck's profile against each archetype
 * Everything is derived from card text; there are no card names.
 */
import type { CardRecord } from "../types";
import type { DeckEntry } from "../legality";
import { goldfishMetrics, type GoldfishMetrics } from "./goldfish";
import { deckProfile, type DeckProfile } from "./deckProfile";
import { fieldWinRate, matchupRows, type FieldProfile, type MatchupRow } from "./matchupModel";
import { playabilityReport, type PlayabilityReport } from "./playability";
import { interactionValue } from "./interaction";
import type { ComboPlan } from "./comboPlan";
import type { FieldDeck } from "../meta/fieldDecks";

export const FITNESS_WEIGHTS = {
  screw: 0.35,
  colourScrew: 0.2,
  flood: 0.2,
  doNothing: 0.25,
  issue: 0.012,
  vanilla: 0.012,
  planB: 0.08,
  race: 0.12,
  topdeck: 0.15,
} as const;

export interface FitnessContext {
  field?: FieldProfile[];
  plan?: ComboPlan;
  archetype?: string;
  /** Explicit opt-in to the experimental strategy evaluator. Default: PR10. */
  strategyScoring?: boolean;
  /** Ablate only the extra terms while retaining the experimental simulator. */
  strategyTerms?: boolean;
  deckSize?: number;
  locked?: Set<string>;
  /** Field archetype to leave out (when scoring a field deck against its own field). */
  excludeId?: string;
  trials?: number;
  seed?: number;
}

export interface FitnessResult {
  /** Field-adjusted ranking score, not a prediction. */
  total: number;
  base: number;
  strategyBonus?: number;
  goldfish: GoldfishMetrics;
  playability: PlayabilityReport;
  profile: DeckProfile;
  matchups: MatchupRow[];
}

export function buildFieldProfiles(decks: FieldDeck[], trials = 150, strategyScoring = false): FieldProfile[] {
  return decks.map((d) => {
    const g = goldfishMetrics(d.entries, { trials, seed: 7, strategyScoring });
    const pr = playabilityReport(d.entries, { isAnswer: (c: CardRecord) => interactionValue(c) > 0 });
    return { id: d.id, name: d.name, share: d.share, profile: deckProfile(d.entries, g), goldfish: g, issues: pr.issues.length, topdeck: pr.topdeckValue };
  });
}

/** Execution baseline: what proven decks of the format achieve. Penalties apply only beyond it. */
export interface ExecutionBaseline { screw: number; colourScrew: number; flood: number; doNothing: number; functional: number; kill: number; race: number; issues: number; topdeck: number }

export const DEFAULT_BASELINE: ExecutionBaseline = { screw: 0.08, colourScrew: 0.2, flood: 0.03, doNothing: 0.04, functional: 0.7, kill: 8.5, race: 0.5, issues: 1, topdeck: 0.6 };

export function executionBaseline(field: FieldProfile[] | undefined, excludeId?: string): ExecutionBaseline {
  const rows = (field ?? []).filter((f) => f.goldfish && f.id !== excludeId);
  if (rows.length === 0) return DEFAULT_BASELINE;
  const total = rows.reduce((s, r) => s + r.share, 0) || 1;
  const avg = (pick: (g: GoldfishMetrics) => number) => rows.reduce((s, r) => s + r.share * pick(r.goldfish as GoldfishMetrics), 0) / total;
  return {
    screw: avg((g) => g.screwRate), colourScrew: avg((g) => g.colourScrewRate), flood: avg((g) => g.floodRate),
    doNothing: avg((g) => g.doNothingRate), functional: avg((g) => g.functionalRate), kill: avg((g) => g.meanKillTurn), race: avg((g) => g.raceWinRate),
    issues: rows.reduce((s, r) => s + r.share * (r.issues ?? 1), 0) / total,
    topdeck: rows.reduce((s, r) => s + r.share * (r.topdeck ?? 0.6), 0) / total,
  };
}

/** Copies of nonland cards with no rules text (reminder text ignored). */
export function vanillaCopies(entries: DeckEntry[]): number {
  let n = 0;
  for (const e of entries) {
    if (e.board !== "main" || e.card.typeLine.includes("Land") || e.card.typeLine.includes("//")) continue;
    if (!(e.card.oracleText ?? "").replace(/\([^)]*\)/g, "").trim()) n += e.quantity;
  }
  return n;
}

export function baseStrength(g: GoldfishMetrics, p: PlayabilityReport, b: ExecutionBaseline = DEFAULT_BASELINE, vanillaCopies = 0): number {
  const W = FITNESS_WEIGHTS;
  let s = 0.5;
  s -= W.screw * Math.max(0, g.screwRate - b.screw);
  s -= W.flood * Math.max(0, g.floodRate - b.flood);
  s -= W.doNothing * Math.max(0, g.doNothingRate - b.doNothing);
  s -= W.colourScrew * Math.max(0, g.colourScrewRate - b.colourScrew);
  s += W.race * Math.max(-0.4, Math.min(0.4, g.raceWinRate - b.race));
  s -= W.issue * Math.max(0, p.issues.length - b.issues);
  // A body with no rules text brings nothing the goldfish can see, but it is the weakest card in any format.
  s -= W.vanilla * vanillaCopies;
  s += W.topdeck * Math.max(-0.4, Math.min(0.2, p.topdeckValue - b.topdeck)) * 0.3;
  if (g.planBFunctionalRate !== null && g.planByTurn6 !== null) s += W.planB * (g.planBFunctionalRate - 0.7) * (1 - g.planByTurn6);
  return s;
}

/** Small auxiliary objectives (at most 0.03) reward observed lines of play.
 * Survival alone, cards in hand and mere answer density earn no credit here. */
export function strategyBonus(g: GoldfishMetrics, archetype?: string): number {
  const interaction = g.interactionRate ?? 0;
  switch (archetype) {
    case "Control":
    case "Prison": return 0.02 * (g.stabilizationRate ?? 0) + 0.01 * interaction;
    case "Tempo": return 0.02 * (g.tempoRate ?? 0) + 0.01 * interaction;
    case "Aggro": return 0.02 * g.killByTurn5;
    case "Ramp": return 0.02 * (g.acceleratedRate ?? 0);
    case "Combo": return 0.02 * (g.planByTurn6 ?? 0);
    case "Midrange": return 0.01 * (g.tempoRate ?? 0) + 0.01 * (g.stabilizationRate ?? 0);
    default: return 0;
  }
}

export function deckFitness(entries: DeckEntry[], ctx: FitnessContext = {}): FitnessResult {
  const goldfish = goldfishMetrics(entries, { trials: ctx.trials ?? 300, seed: ctx.seed, plan: ctx.plan, archetype: ctx.archetype, strategyScoring: ctx.strategyScoring });
  const playability = playabilityReport(entries, {
    archetype: ctx.archetype,
    deckSize: ctx.deckSize,
    isAnswer: (c: CardRecord) => interactionValue(c) > 0,
    locked: ctx.locked,
  });
  const profile = deckProfile(entries, goldfish);
  const bonus = ctx.strategyScoring === true && ctx.strategyTerms !== false ? strategyBonus(goldfish, ctx.archetype) : 0;
  const base = baseStrength(goldfish, playability, executionBaseline(ctx.field, ctx.excludeId), vanillaCopies(entries)) + bonus;
  const matchups = ctx.field?.length ? matchupRows(profile, ctx.field, base, ctx.excludeId) : [];
  const total = matchups.length ? fieldWinRate(matchups) : base;
  return ctx.strategyScoring === true
    ? { total, base, strategyBonus: bonus, goldfish, playability, profile, matchups }
    : { total, base, goldfish, playability, profile, matchups };
}
