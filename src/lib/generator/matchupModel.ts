/**
 * Archetype matchup model. Predicts how a deck fares against each archetype in
 * a field from strategic profiles alone (deckProfile), using a small set of
 * rock-paper-scissors rules that hold in any Magic format:
 *   - answers beat creature decks, creature decks beat answer-light decks;
 *   - fast decks beat durdly ones, lifegain blunts low-reach aggro;
 *   - card flow wins grindy games, resilient threats beat spot removal;
 *   - counter/sweeper "control" shells punish slow creature decks less than fast ones.
 * The weights are fixed (not fitted per format). scripts/validate-fitness.ts
 * checks them against observed ladder win rates of the bundled field.
 */
import type { DeckProfile } from "./deckProfile";
import type { GoldfishMetrics } from "./goldfish";

/**
 * Weight of the hand-set pairing rules in fitness. Zero: against the report's 19 directional
 * matchup notes the rules agreed in only 8 and a fitted linear model reached 47% leave-one-out
 * accuracy (scripts/validate-fitness.ts, scripts/fit-matchups.ts), so neither is trusted yet.
 * Raise it once a full matchup matrix is harvested and the validation script shows real agreement.
 */
export const MATCHUP_SCALE = 0;

export const MATCHUP_WEIGHTS = {
  removalVsCreatures: 0.16,
  theirRemovalVsOurCreatures: 0.12,
  resilienceOffset: 0.6,
  speedVsSlow: 0.12,
  lifegainVsSpeed: 0.1,
  flowVsControl: 0.12,
  reachVsLifegain: 0.06,
  evasionVsRemovalLight: 0.05,
  engineVsInteraction: 0.08,
} as const;

const controlness = (p: DeckProfile) => Math.min(1, p.counters * 3 + p.sweepers * 3 + p.removal * 1.2 - p.creatures * 0.5);

/** Advantage of deck A over deck B in win-probability points (positive favours A). */
export function pairing(a: DeckProfile, b: DeckProfile): number {
  const w = MATCHUP_WEIGHTS;
  const bControl = Math.max(0, controlness(b));
  let adv = 0;
  adv += w.removalVsCreatures * (a.removal - 0.2) * b.creatures;
  adv -= w.theirRemovalVsOurCreatures * (b.removal - 0.2) * a.creatures * (1 - w.resilienceOffset * a.resilient);
  adv += w.speedVsSlow * (a.speed - b.speed) * (1 - 0.5 * b.removal);
  adv -= w.lifegainVsSpeed * b.lifegain * Math.max(0, a.speed - 0.3) * (1 - a.reach);
  adv += w.lifegainVsSpeed * a.lifegain * Math.max(0, b.speed - 0.3) * (1 - b.reach);
  adv += w.flowVsControl * (a.flow - b.flow) * (0.4 + bControl);
  adv += w.reachVsLifegain * (a.reach * b.lifegain - b.reach * a.lifegain);
  adv += w.evasionVsRemovalLight * (a.evasive * a.creatures - b.evasive * b.creatures);
  adv += w.engineVsInteraction * (a.engine * (1 - b.removal * 2) - b.engine * (1 - a.removal * 2));
  return Math.max(-0.25, Math.min(0.25, adv));
}

export interface FieldProfile {
  id: string;
  name: string;
  share: number;
  profile: DeckProfile;
  /** Goldfish execution metrics of the archetype, the proven-deck baseline for penalties. */
  goldfish?: GoldfishMetrics;
  /** Playability issue count and mean standalone card value of the archetype. */
  issues?: number;
  topdeck?: number;
}

export interface MatchupRow { id: string; name: string; share: number; winRate: number }

/** Expected win rate against each field archetype, given the deck's own base strength. */
export function matchupRows(profile: DeckProfile, field: FieldProfile[], baseStrength = 0.5, excludeId?: string): MatchupRow[] {
  return field
    .filter((f) => f.id !== excludeId)
    .map((f) => ({ id: f.id, name: f.name, share: f.share, winRate: Math.max(0.05, Math.min(0.95, baseStrength + MATCHUP_SCALE * pairing(profile, f.profile))) }));
}

export function fieldWinRate(rows: MatchupRow[]): number {
  const total = rows.reduce((s, r) => s + r.share, 0);
  return total > 0 ? rows.reduce((s, r) => s + r.share * r.winRate, 0) / total : 0.5;
}
