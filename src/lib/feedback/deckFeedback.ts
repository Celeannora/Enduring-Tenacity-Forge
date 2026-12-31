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
  /** Unweighted count of games it was cast in; cuts need a minimum of these. */
  castSamples: number;
  /** Games played while this card was in the deck. */
  inDeckGames: number;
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
  /** Test runs the evidence was pooled from. */
  runs: number;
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

/** A card that looks weak but has not been cast often enough to judge. */
export interface Watch {
  oracleId: string;
  name: string;
  casts: number;
  needCasts: number;
  /** Rough extra games before it can be judged, from how often it gets cast. */
  moreGames: number;
  impact: number | null;
}

export interface SuggestionSet {
  suggestions: Suggestion[];
  watching: Watch[];
  /** Main-deck slots left open after the suggested cuts and adds. */
  openSlots: number;
  notes: string[];
}

const PRIOR = 3;

/**
 * Evidence bars. A cut needs the card to have been cast in `minCast` games
 * (pooled over every run it was in), because a handful of casts is mostly
 * noise: at 5 games a 20-point swing is common by chance alone.
 */
const THRESHOLDS: Record<Strength, { minSamples: number; minCast: number; cut: number; boost: number; maxSwaps: number; landRate: number; landGames: number }> = {
  cautious: { minSamples: 14, minCast: 12, cut: -0.15, boost: 0.15, maxSwaps: 2, landRate: 0.4, landGames: 20 },
  balanced: { minSamples: 10, minCast: 8, cut: -0.1, boost: 0.1, maxSwaps: 3, landRate: 0.3, landGames: 12 },
  bold: { minSamples: 6, minCast: 4, cut: -0.06, boost: 0.08, maxSwaps: 6, landRate: 0.25, landGames: 6 },
};
export const EVIDENCE_BARS = THRESHOLDS;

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

/**
 * One game reduced to the facts the tuner needs, in a compact form that can be
 * stored and pooled across runs. Card keys are oracleIds.
 */
export interface StoredGame {
  /** Opponent archetype id and its meta share at the time. */
  m: string;
  s: number;
  w: 0 | 1 | null;
  /** Drawn (seen in hand, cast or played). */
  d: string[];
  /** Cast or played: [oracleId, your turn number]. */
  c: [string, number][];
  /** Turns held in hand with enough lands. */
  h: [string, number][];
  /** Turns held in hand while too expensive. */
  x: [string, number][];
  /** In hand at the end. */
  e: string[];
  /** Early land screw / late flood; null without hand data. */
  sc: boolean | null;
  fl: boolean | null;
}

/** Games recorded with one exact decklist. */
export interface EvidenceRun {
  at: number;
  signature: string;
  /** Main deck at the time: oracleId -> copies. */
  deck: Record<string, number>;
  games: StoredGame[];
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
  /** Main deck of the run this game came from. */
  deck: Record<string, number>;
}

/** Read one game's review into per-card facts, keyed by oracleId. */
function readGame(review: GameReview, outcome: GameRecord["outcome"], idOf: (name: string) => string | undefined, info: Map<string, { cmc: number; isLand: boolean }>, m: string, share: number): StoredGame {
  const drawn = new Set<string>(), cast = new Map<string, number>(), heldTurns = new Map<string, number>(), expensiveTurns = new Map<string, number>(), endHand = new Set<string>();
  let yourTurn = 0;
  let sawHand = false;
  let screw = false;
  let floodTurns = 0;
  for (const t of review.turns) {
    if (t.active === "you") yourTurn++;
    const hand = t.start?.you?.handCards;
    const handIds = (hand ?? []).map(idOf).filter((x): x is string => !!x);
    for (const id of handIds) drawn.add(id);
    const castThisTurn = new Set<string>();
    for (const e of t.events) {
      if (!e.card) continue;
      if (!(e.type === "stack_add" && e.text.startsWith("You cast ")) && !(e.type === "land" && e.text.startsWith("You played "))) continue;
      const id = idOf(e.card);
      if (!id) continue;
      drawn.add(id);
      castThisTurn.add(id);
      if (!cast.has(id)) cast.set(id, Math.max(1, yourTurn));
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
      if (lands >= c.cmc) heldTurns.set(id, (heldTurns.get(id) ?? 0) + 1);
      else if (yourTurn > c.cmc) expensiveTurns.set(id, (expensiveTurns.get(id) ?? 0) + 1);
    }
  }
  for (const n of review.end?.you?.handCards ?? []) {
    const id = idOf(n);
    if (id) { endHand.add(id); drawn.add(id); }
  }
  return {
    m, s: share,
    w: outcome === "win" ? 1 : outcome === "loss" ? 0 : null,
    d: [...drawn], c: [...cast], h: [...heldTurns], x: [...expensiveTurns], e: [...endHand],
    sc: sawHand ? screw : null, fl: sawHand ? floodTurns >= 2 : null,
  };
}

function deckInfo(main: readonly DeckEntry[]) {
  const entries = main.filter(e => e.board === "main");
  const byName = new Map<string, string>();
  const info = new Map<string, { cmc: number; isLand: boolean }>();
  for (const e of entries) {
    byName.set(e.card.name, e.card.oracleId);
    byName.set(frontFace(e.card.name), e.card.oracleId);
    info.set(e.card.oracleId, { cmc: e.card.cmc ?? 0, isLand: isLandType(e.card.typeLine ?? "") });
  }
  const idOf = (name: string) => byName.get(name) ?? byName.get(frontFace(name));
  return { entries, info, idOf };
}

/** Reduce a test run's reviewed games to stored facts. Games without a review are skipped. */
export function extractGames(matchups: readonly MatchupGames[], main: readonly DeckEntry[]): { games: StoredGame[]; skipped: number } {
  const { info, idOf } = deckInfo(main);
  const games: StoredGame[] = [];
  let skipped = 0;
  for (const m of matchups) {
    for (const g of m.games) {
      if (!g.review || g.review.turns.length === 0) { skipped++; continue; }
      games.push(readGame(g.review, g.outcome, idOf, info, m.archetypeId, m.metaShare));
    }
  }
  return { games, skipped };
}

export function analyzeGames(matchups: readonly MatchupGames[], main: readonly DeckEntry[], weighting: Weighting): FeedbackReport {
  const { entries } = deckInfo(main);
  const { games, skipped } = extractGames(matchups, main);
  const deck = Object.fromEntries(entries.map(e => [e.card.oracleId, e.quantity]));
  const report = reportFromRuns([{ at: 0, signature: "", deck, games }], main, weighting);
  return skipped > 0 ? { ...report, partial: true } : report;
}

/**
 * Per-card evidence pooled over several runs. A card only learns from games
 * of runs whose decklist contained it, so a replacement starts from zero and a
 * card that stayed in the deck keeps everything it earned.
 */
export function reportFromRuns(runs: readonly EvidenceRun[], main: readonly DeckEntry[], weighting: Weighting): FeedbackReport {
  const { entries, info } = deckInfo(main);
  const all = runs.flatMap(r => r.games.map(g => ({ g, deck: r.deck })));
  // Weight per opponent archetype, as if each archetype were one matchup.
  const ids = [...new Set(all.map(x => x.g.m))];
  const shareOf = new Map(all.map(x => [x.g.m, x.g.s]));
  const w = gameWeights(ids.map(id => ({ archetypeId: id, name: id, metaShare: shareOf.get(id) ?? 0, games: [] })), weighting);
  const weightOf = new Map(ids.map((id, i) => [id, w[i]]));
  const games: GameFacts[] = [];
  let partial = false;
  for (const { g, deck } of all) {
    const weight = weightOf.get(g.m) ?? 0;
    if (weight <= 0) continue;
    if (g.sc === null) partial = true;
    games.push({
      weight, win: g.w, deck,
      drawn: new Set(g.d), cast: new Map(g.c), heldTurns: new Map(g.h), expensiveTurns: new Map(g.x), endHand: new Set(g.e),
      screw: g.sc, flood: g.fl,
    });
  }

  const decided = games.filter(g => g.win !== null);
  const wSum = decided.reduce((s, g) => s + g.weight, 0);
  const baseline = wSum > 0 ? decided.reduce((s, g) => s + g.weight * (g.win as number), 0) / wSum : null;
  const base = baseline ?? 0.5;

  const cards: CardPerf[] = entries.map(e => {
    const id = e.card.oracleId;
    let drawn = 0, samples = 0, cast = 0, castSamples = 0, winsCast = 0, nCast = 0, winsNot = 0, nNot = 0, inDeckGames = 0;
    let winsImpact = 0, nImpact = 0, winsOther = 0, nOther = 0;
    let held = 0, expensive = 0, stranded = 0, turnSum = 0, turnN = 0;
    const isLand = Boolean(info.get(id)?.isLand);
    for (const g of games) {
      if (!(g.deck[id] > 0)) continue;
      inDeckGames++;
      const wasCast = g.cast.has(id);
      const wasStrandedLoss = !wasCast && g.win === 0 && g.endHand.has(id) && !isLand;
      if (g.drawn.has(id)) { drawn += g.weight; samples++; }
      if (wasCast) { cast += g.weight; castSamples++; turnSum += g.cast.get(id)!; turnN++; }
      if (g.win !== null) {
        if (wasCast) { nCast += g.weight; winsCast += g.weight * g.win; }
        else { nNot += g.weight; winsNot += g.weight * g.win; }

        // Survivorship correction for impact: a nonland card drawn and stranded
        // uncast in hand at the end of a loss was an active liability in that game,
        // not an "absent" card that belongs in the non-cast baseline.
        if (wasCast || wasStrandedLoss) {
          nImpact += g.weight;
          winsImpact += g.weight * g.win;
        } else {
          nOther += g.weight;
          winsOther += g.weight * g.win;
        }
      }
      if ((g.heldTurns.get(id) ?? 0) >= 2) held += g.weight;
      if ((g.expensiveTurns.get(id) ?? 0) >= 2) expensive += g.weight;
      if (wasStrandedLoss) stranded += g.weight;
    }
    return {
      oracleId: id,
      name: e.card.name,
      copies: e.quantity,
      isLand,
      cmc: e.card.cmc ?? 0,
      drawn, samples, cast, castSamples, inDeckGames,
      winsWhenCast: winsCast,
      winRateCast: nCast > 0 ? winsCast / nCast : null,
      impact: nImpact > 0 && nCast > 0 ? shrink(winsImpact, nImpact, base) - shrink(winsOther, nOther, base) : null,
      heldCastable: held,
      tooExpensive: expensive,
      strandedInLoss: stranded,
      avgCastTurn: turnN ? turnSum / turnN : null,
    };
  });

  const handGames = games.filter(g => g.screw !== null);
  const current = Object.fromEntries(entries.map(e => [e.card.oracleId, e.quantity]));
  const sameLands = (d: Record<string, number>) => entries.filter(e => info.get(e.card.oracleId)?.isLand).every(e => d[e.card.oracleId] === current[e.card.oracleId]);
  // Land advice only from games played with the current land base.
  const landGames = handGames.filter(g => sameLands(g.deck));
  const lands: LandReport = {
    games: landGames.reduce((s, g) => s + g.weight, 0),
    screw: landGames.filter(g => g.screw).reduce((s, g) => s + g.weight, 0),
    flood: landGames.filter(g => g.flood).reduce((s, g) => s + g.weight, 0),
    landCount: entries.filter(e => info.get(e.card.oracleId)?.isLand).reduce((s, e) => s + e.quantity, 0),
  };

  return {
    games: games.reduce((s, g) => s + g.weight, 0),
    gamesRaw: games.length,
    runs: runs.filter(r => r.games.length > 0).length,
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
  /** Seeds and other core cards: never suggested as cuts. */
  protectedIds?: ReadonlySet<string>,
): SuggestionSet {
  const th = THRESHOLDS[settings.strength];
  const notes: string[] = [];
  const out: Suggestion[] = [];
  if (report.gamesRaw === 0) {
    return { suggestions: [], watching: [], openSlots: 0, notes: ["No recorded games to learn from yet."] };
  }
  const floor = (c: CardPerf) => pins[c.oracleId] ?? 0;
  const spells = report.cards.filter(c => !c.isLand);

  const protect = protectedIds ?? new Set<string>();
  // 1. Cuts: clear underperformers with enough evidence.
  // A card that wins about as often as the deck when it is cast is not a dud,
  // even if games without it went better (those are often the fast wins).
  const castsWell = (c: CardPerf) => c.winRateCast !== null && report.baseline !== null && c.winRateCast > report.baseline - 0.05;
  const looksWeak = (c: CardPerf) => (c.impact ?? 0) <= th.cut && !castsWell(c);
  const stuck = (c: CardPerf) => {
    const d = Math.max(c.drawn, 1e-9);
    return (c.impact ?? 0) <= 0 && (c.heldCastable / d >= 0.5 || c.strandedInLoss / d >= 0.5);
  };
  const enough = (c: CardPerf) => c.samples >= th.minSamples && (c.castSamples >= th.minCast || (stuck(c) && c.samples >= th.minSamples + th.minCast));
  const cuts = spells
    .filter(c => c.copies > floor(c) && !protect.has(c.oracleId) && enough(c) && (looksWeak(c) || stuck(c)))
    .sort((a, b) => cutScore(b) - cutScore(a))
    .slice(0, th.maxSwaps);
  const watching: Watch[] = spells
    .filter(c => !protect.has(c.oracleId) && !cuts.includes(c) && (looksWeak(c) || stuck(c)) && !enough(c) && c.inDeckGames > 0)
    .map(c => {
      const rate = c.castSamples > 0 ? c.castSamples / c.inDeckGames : Math.max(c.samples / c.inDeckGames, 0.1) * 0.5;
      const needCasts = Math.max(0, th.minCast - c.castSamples);
      const needDrawn = Math.max(0, th.minSamples - c.samples);
      const moreGames = Math.max(Math.ceil(needCasts / Math.max(rate, 0.05)), Math.ceil(needDrawn / Math.max(c.samples / c.inDeckGames, 0.05)));
      return { oracleId: c.oracleId, name: c.name, casts: c.castSamples, needCasts: th.minCast, moreGames: Math.min(200, moreGames), impact: c.impact };
    })
    .sort((a, b) => (a.impact ?? 0) - (b.impact ?? 0))
    .slice(0, 6);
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
      .filter(c => !cutIds.has(c.oracleId) && c.samples >= th.minSamples && c.castSamples >= th.minCast && (c.impact ?? 0) >= th.boost && c.copies < maxCopies(c.oracleId))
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
    notes.push(watching.length > 0
      ? `Nothing has enough evidence for a change yet. ${watching.length} card${watching.length === 1 ? " looks" : "s look"} weak but ${watching.length === 1 ? "needs" : "need"} more games.`
      : report.gamesRaw < 30
        ? `Nothing stands out yet from ${report.gamesRaw} recorded games. Run more games, or choose "Bold" to see weaker leads.`
        : "No card stands out clearly. The deck's results look like normal variance.");
  }
  if (open > 0) notes.push(`${open} slot${open === 1 ? " is" : "s are"} open. Pick a replacement to try, or let the generator fill ${open === 1 ? "it" : "them"}.`);
  if (report.partial) notes.push("Some games had no hand details (older engine), so a few numbers are based on fewer games.");
  return { suggestions: out, watching, openSlots: Math.max(0, open), notes };
}
