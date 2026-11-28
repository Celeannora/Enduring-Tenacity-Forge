/**
 * feedback/deckFeedback.ts — Turn recorded Forge games into per-card evidence
 * and a small, explainable set of deck changes.
 *
 * Inputs are the turn-by-turn game reviews the bridge sends (see
 * docs/engine-protocol.md). Everything here is pure: no store, no DOM.
 *
 * Honesty rules:
 *  - Every number is shrunk toward the deck's overall win rate, so one lucky
 *    game cannot make a card look great.
 *  - A card needs a minimum number of games in which it was drawn before it
 *    can be suggested, and that minimum rises with the "cautious" setting.
 *  - Suggestions always keep the main deck size: every cut is paired with an
 *    add, or the open slot is reported so the user decides how to fill it.
 */

import type { DeckEntry } from "../legality";
import type { GameRecord, GameReview } from "../engine/types";

export type Strength = "cautious" | "balanced" | "bold";
export type Weighting = { kind: "equal" } | { kind: "meta" } | { kind: "focus"; archetypeId: string };

export interface TunerSettings {
  strength: Strength;
  weighting: Weighting;
  /** Suggest adding or cutting a land when the games show screw or flood. */
  allowLands: boolean;
  /** Fill freed slots with extra copies of the best-performing cards. */
  allowMoreCopies: boolean;
}

export const DEFAULT_TUNER_SETTINGS: TunerSettings = {
  strength: "balanced",
  weighting: { kind: "equal" },
  allowLands: true,
  allowMoreCopies: true,
};

/** The slice of a matchup result this module needs. */
export interface MatchupGames {
  archetypeId: string;
  name: string;
  metaShare: number;
  games: readonly GameRecord[];
}

export interface CardPerf {
  oracleId: string;
  name: string;
  copies: number;
  isLand: boolean;
  cmc: number;
  /** Games (weighted) in which the card was drawn: seen in hand, cast or played. */
  drawn: number;
  /** Unweighted count of games it was drawn in; used for minimum-evidence checks. */
  samples: number;
  cast: number;
  winsWhenCast: number;
  /** Raw win rate in games where it was cast; null if never cast. */
  winRateCast: number | null;
  /** Shrunk win rate when cast minus shrunk win rate when not cast. */
  impact: number | null;
  /** Games where it sat in hand for 2+ of your turns with enough lands to cast it. */
  heldCastable: number;
  /** Games where it sat in hand for 2+ turns after you should have had the lands for it. */
  tooExpensive: number;
  /** Losses in which it was still in hand at the end. */
  strandedInLoss: number;
  avgCastTurn: number | null;
}

export interface LandReport {
  /** Games with hand data (weighted). */
  games: number;
  /** Games stuck on too few lands early (weighted). */
  screw: number;
  /** Games with lands piling up in hand late (weighted). */
  flood: number;
  landCount: number;
}

export interface FeedbackReport {
  /** Reviewed games that count under the chosen weighting. */
  games: number;
  gamesRaw: number;
  baseline: number | null;
  cards: CardPerf[];
  lands: LandReport;
  /** True when some games had no review (old engine) or no hand data. */
  partial: boolean;
}

export type SuggestionKind = "cut" | "boost" | "addLand" | "cutLand" | "room";

export interface Suggestion {
  id: string;
  kind: SuggestionKind;
  oracleId: string;
  name: string;
  delta: number;
  reason: string;
  confidence: "low" | "medium" | "high";
}

export interface SuggestionSet {
  suggestions: Suggestion[];
  /** Main-deck slots left open after the suggested cuts and adds. */
  openSlots: number;
  notes: string[];
}

const PRIOR = 3;

const THRESHOLDS: Record<Strength, { minSamples: number; cut: number; boost: number; maxSwaps: number; landRate: number; landGames: number }> = {
  cautious: { minSamples: 5, cut: -0.2, boost: 0.2, maxSwaps: 2, landRate: 0.4, landGames: 8 },
  balanced: { minSamples: 3, cut: -0.12, boost: 0.12, maxSwaps: 4, landRate: 0.3, landGames: 5 },
  bold: { minSamples: 2, cut: -0.06, boost: 0.08, maxSwaps: 8, landRate: 0.25, landGames: 3 },
};

export function frontFace(name: string): string {
  const i = name.indexOf(" // ");
  return i > 0 ? name.slice(0, i) : name;
}

function isLandType(typeLine: string): boolean {
  return /\bLand\b/.test(frontFace(typeLine));
}

const shrink = (wins: number, n: number, base: number) => (wins + PRIOR * base) / (n + PRIOR);

function gameWeights(matchups: readonly MatchupGames[], w: Weighting): number[] {
  if (w.kind === "focus") return matchups.map(m => (m.archetypeId === w.archetypeId ? 1 : 0));
  if (w.kind === "equal") return matchups.map(() => 1);
  const shares = matchups.map(m => m.metaShare).filter(s => s > 0);
  const mean = shares.length ? shares.reduce((a, b) => a + b, 0) / shares.length : 1;
  // Your own opponent decks have no meta share; count them like an average deck.
  return matchups.map(m => (m.metaShare > 0 ? m.metaShare / mean : 1));
}

interface GameFacts {
  weight: number;
  win: 0 | 1 | null;
  drawn: Set<string>;
  cast: Map<string, number>;
  heldTurns: Map<string, number>;
  expensiveTurns: Map<string, number>;
  endHand: Set<string>;
  screw: boolean | null;
  flood: boolean | null;
}

/** Read one game's review into per-card facts, keyed by oracleId. */
function readGame(review: GameReview, outcome: GameRecord["outcome"], weight: number, idOf: (name: string) => string | undefined, info: Map<string, { cmc: number; isLand: boolean }>): GameFacts {
  const f: GameFacts = {
    weight,
    win: outcome === "win" ? 1 : outcome === "loss" ? 0 : null,
    drawn: new Set(), cast: new Map(), heldTurns: new Map(), expensiveTurns: new Map(), endHand: new Set(),
    screw: null, flood: null,
  };
  let yourTurn = 0;
  let sawHand = false;
  let screw = false;
  let floodTurns = 0;
  for (const t of review.turns) {
    if (t.active === "you") yourTurn++;
    const hand = t.start?.you?.handCards;
    const handIds = (hand ?? []).map(idOf).filter((x): x is string => !!x);
    for (const id of handIds) f.drawn.add(id);
    const castThisTurn = new Set<string>();
    for (const e of t.events) {
      if (!e.card) continue;
      if (!(e.type === "stack_add" && e.text.startsWith("You cast ")) && !(e.type === "land" && e.text.startsWith("You played "))) continue;
      const id = idOf(e.card);
      if (!id) continue;
      f.drawn.add(id);
      castThisTurn.add(id);
      if (!f.cast.has(id)) f.cast.set(id, Math.max(1, yourTurn));
    }
    if (t.active !== "you" || !hand || !t.start?.you) continue;
    sawHand = true;
    const lands = t.start.you.lands;
    const landsInHand = handIds.filter(id => info.get(id)?.isLand).length;
    if (yourTurn >= 2 && yourTurn <= 4 && lands < yourTurn - 1 && landsInHand === 0) screw = true;
    if (yourTurn >= 5 && landsInHand >= 2 && handIds.length - landsInHand <= 1) floodTurns++;
    for (const id of new Set(handIds)) {
      const c = info.get(id);
      if (!c || c.isLand || castThisTurn.has(id)) continue;
      if (lands >= c.cmc) f.heldTurns.set(id, (f.heldTurns.get(id) ?? 0) + 1);
      else if (yourTurn > c.cmc) f.expensiveTurns.set(id, (f.expensiveTurns.get(id) ?? 0) + 1);
    }
  }
  for (const n of review.end?.you?.handCards ?? []) {
    const id = idOf(n);
    if (id) { f.endHand.add(id); f.drawn.add(id); }
  }
  if (sawHand) { f.screw = screw; f.flood = floodTurns >= 2; }
  return f;
}

export function analyzeGames(matchups: readonly MatchupGames[], main: readonly DeckEntry[], weighting: Weighting): FeedbackReport {
  const entries = main.filter(e => e.board === "main");
  const byName = new Map<string, string>();
  const info = new Map<string, { cmc: number; isLand: boolean }>();
  for (const e of entries) {
    byName.set(e.card.name, e.card.oracleId);
    byName.set(frontFace(e.card.name), e.card.oracleId);
    info.set(e.card.oracleId, { cmc: e.card.cmc ?? 0, isLand: isLandType(e.card.typeLine ?? "") });
  }
  const idOf = (name: string) => byName.get(name) ?? byName.get(frontFace(name));

  const weights = gameWeights(matchups, weighting);
  const games: GameFacts[] = [];
  let partial = false;
  matchups.forEach((m, i) => {
    for (const g of m.games) {
      if (!g.review || g.review.turns.length === 0) { partial = true; continue; }
      if (weights[i] <= 0) continue;
      const facts = readGame(g.review, g.outcome, weights[i], idOf, info);
      if (facts.screw === null) partial = true;
      games.push(facts);
    }
  });

  const decided = games.filter(g => g.win !== null);
  const wSum = decided.reduce((s, g) => s + g.weight, 0);
  const baseline = wSum > 0 ? decided.reduce((s, g) => s + g.weight * (g.win as number), 0) / wSum : null;
  const base = baseline ?? 0.5;

  const cards: CardPerf[] = entries.map(e => {
    const id = e.card.oracleId;
    let drawn = 0, samples = 0, cast = 0, winsCast = 0, nCast = 0, winsNot = 0, nNot = 0;
    let held = 0, expensive = 0, stranded = 0, turnSum = 0, turnN = 0;
    for (const g of games) {
      const wasCast = g.cast.has(id);
      if (g.drawn.has(id)) { drawn += g.weight; samples++; }
      if (wasCast) { cast += g.weight; turnSum += g.cast.get(id)!; turnN++; }
      if (g.win !== null) {
        if (wasCast) { nCast += g.weight; winsCast += g.weight * g.win; }
        else { nNot += g.weight; winsNot += g.weight * g.win; }
      }
      if ((g.heldTurns.get(id) ?? 0) >= 2) held += g.weight;
      if ((g.expensiveTurns.get(id) ?? 0) >= 2) expensive += g.weight;
      if (g.win === 0 && g.endHand.has(id) && !info.get(id)?.isLand) stranded += g.weight;
    }
    return {
      oracleId: id,
      name: e.card.name,
      copies: e.quantity,
      isLand: info.get(id)!.isLand,
      cmc: e.card.cmc ?? 0,
      drawn, samples, cast,
      winsWhenCast: winsCast,
      winRateCast: nCast > 0 ? winsCast / nCast : null,
      impact: nCast > 0 ? shrink(winsCast, nCast, base) - shrink(winsNot, nNot, base) : null,
      heldCastable: held,
      tooExpensive: expensive,
      strandedInLoss: stranded,
      avgCastTurn: turnN ? turnSum / turnN : null,
    };
  });

  const handGames = games.filter(g => g.screw !== null);
  const lands: LandReport = {
    games: handGames.reduce((s, g) => s + g.weight, 0),
    screw: handGames.filter(g => g.screw).reduce((s, g) => s + g.weight, 0),
    flood: handGames.filter(g => g.flood).reduce((s, g) => s + g.weight, 0),
    landCount: entries.filter(e => info.get(e.card.oracleId)?.isLand).reduce((s, e) => s + e.quantity, 0),
  };

  return {
    games: games.reduce((s, g) => s + g.weight, 0),
    gamesRaw: games.length,
    baseline,
    cards,
    lands,
    partial,
  };
}

const fmt = (n: number) => (Math.abs(n - Math.round(n)) < 0.05 ? String(Math.round(n)) : n.toFixed(1));
const pct = (n: number) => `${Math.round(n * 100)}%`;
function confidenceOf(samples: number): Suggestion["confidence"] {
  return samples >= 20 ? "high" : samples >= 8 ? "medium" : "low";
}

function cutScore(c: CardPerf): number {
  const d = Math.max(c.drawn, 1e-9);
  return -(c.impact ?? 0) + 0.25 * (c.heldCastable / d) + 0.15 * (c.strandedInLoss / d) + 0.15 * (c.tooExpensive / d);
}

function cutReason(c: CardPerf): string {
  const parts: string[] = [];
  parts.push(c.cast > 0
    ? `Cast in ${fmt(c.cast)} of ${fmt(c.drawn)} games it was drawn and won ${fmt(c.winsWhenCast)} of those.`
    : `Drawn in ${fmt(c.drawn)} games but never cast.`);
  if (c.heldCastable >= 1) parts.push(`Sat in hand with enough lands in ${fmt(c.heldCastable)} game${c.heldCastable === 1 ? "" : "s"}.`);
  if (c.tooExpensive >= 1) parts.push(`Too expensive to cast on time in ${fmt(c.tooExpensive)}.`);
  if (c.strandedInLoss >= 1) parts.push(`Still in hand at the end of ${fmt(c.strandedInLoss)} loss${c.strandedInLoss === 1 ? "" : "es"}.`);
  return parts.join(" ");
}

/**
 * Pick a short list of changes. `maxCopies` returns the legal maximum for a
 * card; `pins` are locked quantities that are never reduced.
 */
export function suggestChanges(
  report: FeedbackReport,
  settings: TunerSettings,
  maxCopies: (oracleId: string) => number,
  pins: Readonly<Record<string, number>>,
): SuggestionSet {
  const th = THRESHOLDS[settings.strength];
  const notes: string[] = [];
  const out: Suggestion[] = [];
  if (report.gamesRaw === 0) {
    return { suggestions: [], openSlots: 0, notes: ["No recorded games to learn from yet."] };
  }
  const floor = (c: CardPerf) => pins[c.oracleId] ?? 0;
  const spells = report.cards.filter(c => !c.isLand);

  // 1. Cuts: clear underperformers with enough evidence.
  const cuts = spells
    .filter(c => c.copies > floor(c) && c.samples >= th.minSamples)
    .filter(c => {
      const d = Math.max(c.drawn, 1e-9);
      const impact = c.impact ?? 0;
      return impact <= th.cut || (impact <= 0 && (c.heldCastable / d >= 0.5 || c.strandedInLoss / d >= 0.5));
    })
    .sort((a, b) => cutScore(b) - cutScore(a))
    .slice(0, th.maxSwaps);
  for (const c of cuts) {
    const big = settings.strength === "bold" && c.copies >= 3 && cutScore(c) >= 0.35 && c.copies - 2 >= floor(c);
    out.push({ id: `cut:${c.oracleId}`, kind: "cut", oracleId: c.oracleId, name: c.name, delta: big ? -2 : -1, reason: cutReason(c), confidence: confidenceOf(c.samples) });
  }

  // 2. Land count from early screw / late flood.
  const L = report.lands;
  let landDelta = 0;
  if (settings.allowLands && L.games >= th.landGames) {
    const screw = L.screw / L.games, flood = L.flood / L.games;
    const lands = report.cards.filter(c => c.isLand && c.copies > floor(c));
    const basic = (list: CardPerf[]) => [...list].sort((a, b) => b.copies - a.copies)[0];
    if (screw >= th.landRate && screw - flood >= 0.15) {
      const target = basic(report.cards.filter(c => c.isLand && c.copies < maxCopies(c.oracleId)));
      if (target) {
        landDelta = 1;
        out.push({ id: `land+:${target.oracleId}`, kind: "addLand", oracleId: target.oracleId, name: target.name, delta: 1,
          reason: `Stuck on too few lands early in ${fmt(L.screw)} of ${fmt(L.games)} games, with no land in hand. You run ${L.landCount} lands.`,
          confidence: confidenceOf(L.games) });
      }
    } else if (flood >= th.landRate && flood - screw >= 0.15) {
      const target = basic(lands);
      if (target) {
        landDelta = -1;
        out.push({ id: `land-:${target.oracleId}`, kind: "cutLand", oracleId: target.oracleId, name: target.name, delta: -1,
          reason: `Lands piled up in hand late in ${fmt(L.flood)} of ${fmt(L.games)} games. You run ${L.landCount} lands.`,
          confidence: confidenceOf(L.games) });
      }
    }
  }

  // 3. An extra land needs a slot: take the weakest spell if no cut was found.
  if (landDelta === 1 && cuts.length === 0) {
    const weakest = spells
      .filter(c => c.copies > floor(c) && c.samples >= 1)
      .sort((a, b) => (a.impact ?? 0) - (b.impact ?? 0))[0];
    if (weakest) {
      out.push({ id: `room:${weakest.oracleId}`, kind: "room", oracleId: weakest.oracleId, name: weakest.name, delta: -1,
        reason: `Makes room for the extra land. It had the weakest results of your spells (${weakest.winRateCast === null ? "never cast" : `won ${pct(weakest.winRateCast)} when cast`}).`,
        confidence: confidenceOf(weakest.samples) });
    } else {
      // Nothing can make room, so an extra land would push the deck over size.
      out.splice(out.findIndex(x => x.kind === "addLand"), 1);
    }
  }

  // 4. Fill the freed slots with more copies of the strongest cards.
  let open = -out.reduce((s, x) => s + x.delta, 0);
  if (open > 0 && settings.allowMoreCopies) {
    const cutIds = new Set(out.filter(x => x.delta < 0).map(x => x.oracleId));
    const boosts = spells
      .filter(c => !cutIds.has(c.oracleId) && c.samples >= th.minSamples && c.cast >= Math.max(1, th.minSamples - 1) && (c.impact ?? 0) >= th.boost && c.copies < maxCopies(c.oracleId))
      .sort((a, b) => (b.impact ?? 0) - (a.impact ?? 0));
    const added = new Map<string, number>();
    let progress = true;
    while (open > 0 && progress) {
      progress = false;
      for (const c of boosts) {
        if (open <= 0) break;
        const have = added.get(c.oracleId) ?? 0;
        if (c.copies + have >= maxCopies(c.oracleId)) continue;
        added.set(c.oracleId, have + 1);
        open--;
        progress = true;
      }
    }
    for (const c of boosts) {
      const n = added.get(c.oracleId);
      if (!n) continue;
      out.push({ id: `boost:${c.oracleId}`, kind: "boost", oracleId: c.oracleId, name: c.name, delta: n,
        reason: `Won ${fmt(c.winsWhenCast)} of ${fmt(c.cast)} games when cast${report.baseline !== null ? `, against ${pct(report.baseline)} for the deck overall` : ""}.`,
        confidence: confidenceOf(c.samples) });
    }
  }
  open = -out.reduce((s, x) => s + x.delta, 0);

  if (out.length === 0) {
    notes.push(report.gamesRaw < 8
      ? `Nothing stands out yet from ${report.gamesRaw} recorded games. Run more games, or choose "Bold" to see weaker leads.`
      : "No card stands out clearly. The deck's results look like normal variance.");
  }
  if (open > 0) notes.push(`${open} slot${open === 1 ? " is" : "s are"} left open. Fill ${open === 1 ? "it" : "them"} yourself, or let the generator finish the deck.`);
  if (report.partial) notes.push("Some games had no hand details (older engine), so a few numbers are based on fewer games.");
  return { suggestions: out, openSlots: Math.max(0, open), notes };
}
