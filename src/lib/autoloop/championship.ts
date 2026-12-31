/**
 * autoloop/championship.ts — Universal multi-seed tournament benchmark and
 * multi-round championship deck optimizer.
 *
 * Unlike single-seed gauntlet runs (which are noisy at 8-16 games per
 * opponent), this runner evaluates decks across multiple independent RNG
 * seeds against the selected metagame field (Arena Bo1 or Tournament Bo3),
 * pooling per-archetype records into meta-share-weighted standings and
 * Wilson 95% confidence intervals.
 */

import type { CardRecord } from "../types";
import type { DeckEntry } from "../legality";
import {
  assessRun,
  finalizeRun,
  runGauntlet,
  toEngineDeck,
  wilsonInterval,
  type EngineDeck,
  type GauntletArchetype,
  type MatchupOutcome,
  type SimulationEngine,
} from "../engine";
import {
  DEFAULT_TUNER_SETTINGS,
  extractGames,
  reportFromRuns,
  type EvidenceRun,
} from "../feedback/deckFeedback";
import { buildCandidates, mergeCandidates } from "./candidates";
import type { OpponentArchetypeSummary } from "./packages";
import { deckSignature, type TrialChange } from "../../store/testStore";
import { candidateKey, type AutoLoopEvent, type Candidate, type StopReason } from "./autoloop";

/** Apply candidate TrialChange deltas to a mainboard DeckEntry array. */
export function applyTrialChanges(entries: readonly DeckEntry[], changes: readonly TrialChange[]): DeckEntry[] {
  const out = entries.filter((e) => e.board === "main").map((e) => ({ ...e }));
  for (const c of changes) {
    const e = out.find((x) => x.card.oracleId === c.oracleId);
    if (e) e.quantity += c.delta;
    else if (c.card && c.delta > 0) out.push({ card: c.card, quantity: c.delta, board: "main" });
  }
  return out.filter((e) => e.quantity > 0);
}

export const DEFAULT_CHAMPIONSHIP_SEEDS: readonly number[] = [
  20261210,
  8844221,
  31415926,
  7777777,
];

export interface ChampionshipEntrant {
  id: string;
  name: string;
  deck: EngineDeck;
}

export interface ChampionshipMatchupStanding {
  archetypeId: string;
  name: string;
  metaShare: number;
  wins: number;
  losses: number;
  draws: number;
  withheld: boolean;
  winRate: number | null;
}

export interface ChampionshipSeedRecord {
  seed: number;
  wins: number;
  losses: number;
  draws: number;
}

export interface ChampionshipStanding {
  id: string;
  name: string;
  wins: number;
  losses: number;
  draws: number;
  rawWinRate: number | null;
  weightedWinRate: number | null;
  ci95: [number, number] | null;
  seedRecords: ChampionshipSeedRecord[];
  matchups: ChampionshipMatchupStanding[];
  outcomes?: MatchupOutcome[];
}

export interface ChampionshipOptions {
  seeds?: readonly number[];
  gamesPerOpponentPerSeed?: number;
  aiProfile?: string;
  concurrency?: number;
  perGameTimeoutSec?: number;
  signal?: AbortSignal;
  onSeedComplete?: (event: {
    entrantId: string;
    entrantName: string;
    seed: number;
    seedIndex: number;
    totalSeeds: number;
    wins: number;
    losses: number;
  }) => void;
}

/**
 * Evaluate one or more decks across identical RNG seeds and opponents,
 * returning standings sorted descending by meta-weighted win rate.
 */
export async function runMultiSeedChampionship(
  engine: SimulationEngine,
  entrants: readonly ChampionshipEntrant[],
  opponents: readonly { archetype: GauntletArchetype; deck: EngineDeck }[],
  options: ChampionshipOptions = {},
): Promise<ChampionshipStanding[]> {
  const seeds = options.seeds && options.seeds.length > 0 ? options.seeds : DEFAULT_CHAMPIONSHIP_SEEDS;
  const games = Math.max(1, Math.trunc(options.gamesPerOpponentPerSeed ?? 8));
  const standings: ChampionshipStanding[] = [];

  // Each gauntlet call runs at most one job per opponent, so spread the remaining
  // engine capacity over seeds and entrants instead of playing them one by one.
  const concurrency = Math.max(1, Math.trunc(options.concurrency ?? 2));
  const parallelRuns = Math.max(1, Math.ceil(concurrency / Math.max(1, opponents.length)));
  const tasks = entrants.flatMap((entrant, e) => seeds.map((seed, i) => ({ entrant, e, seed, i })));
  const played: MatchupOutcome[][][] = entrants.map(() => []);
  const decidedOf = (outcomes: readonly MatchupOutcome[]) =>
    outcomes.filter((o) => o.assessment.status !== "withheld" && o.run.winRate !== null);
  let nextTask = 0;
  const worker = async () => {
    while (nextTask < tasks.length) {
      const { entrant, e, seed, i } = tasks[nextTask++];
      options.signal?.throwIfAborted();
      const outcomes = await runGauntlet(engine, entrant.deck, opponents, {
        games,
        seed,
        aiProfile: options.aiProfile ?? "Default",
        concurrency,
        perGameTimeoutSec: options.perGameTimeoutSec ?? 120,
        signal: options.signal,
      });
      // runGauntlet returns what it has when stopped; partial records must not be ranked.
      options.signal?.throwIfAborted();
      played[e][i] = outcomes;
      const usable = decidedOf(outcomes);
      options.onSeedComplete?.({
        entrantId: entrant.id,
        entrantName: entrant.name,
        seed,
        seedIndex: i,
        totalSeeds: seeds.length,
        wins: usable.reduce((n, o) => n + o.run.wins, 0),
        losses: usable.reduce((n, o) => n + o.run.losses, 0),
      });
    }
  };
  await Promise.all(Array.from({ length: Math.min(parallelRuns, tasks.length) }, worker));

  entrants.forEach((entrant, e) => {
    standings.push(buildStanding(entrant.id, entrant.name, opponents, seeds.map((seed, i) => ({ seed, outcomes: decidedOf(played[e][i] ?? []) }))));
  });

  return sortStandings(standings);
}

/** Pool per-seed outcomes into one meta-weighted standing. */
function buildStanding(
  id: string,
  name: string,
  opponents: readonly { archetype: GauntletArchetype }[],
  runs: readonly { seed: number; outcomes: readonly MatchupOutcome[] }[],
): ChampionshipStanding {
    const agg = new Map(opponents.map(({ archetype }) => [archetype.id, { wins: 0, losses: 0, draws: 0, usableCount: 0 }]));
    const seedRecords: ChampionshipSeedRecord[] = [];
    const allOutcomes: MatchupOutcome[] = [];
    for (const { seed, outcomes } of runs) {
      const rec: ChampionshipSeedRecord = { seed, wins: 0, losses: 0, draws: 0 };
      for (const outcome of outcomes) {
        const slot = agg.get(outcome.archetypeId);
        if (!slot) continue;
        allOutcomes.push(outcome);
        slot.usableCount += 1;
        for (const k of ["wins", "losses", "draws"] as const) {
          slot[k] += outcome.run[k];
          rec[k] += outcome.run[k];
        }
      }
      seedRecords.push(rec);
    }

    const matchups: ChampionshipMatchupStanding[] = [];
    let totalW = 0;
    let totalL = 0;
    let totalD = 0;
    let weightedNum = 0;
    let weightedDen = 0;

    for (const { archetype } of opponents) {
      const slot = agg.get(archetype.id)!;
      const decided = slot.wins + slot.losses;
      const withheld = slot.usableCount === 0 || decided === 0;
      const wr = withheld ? null : slot.wins / decided;
      matchups.push({
        archetypeId: archetype.id,
        name: archetype.name,
        metaShare: archetype.metaShare,
        wins: slot.wins,
        losses: slot.losses,
        draws: slot.draws,
        withheld,
        winRate: wr,
      });
      if (!withheld && wr !== null) {
        totalW += slot.wins;
        totalL += slot.losses;
        totalD += slot.draws;
        const share = Math.max(0, archetype.metaShare);
        weightedNum += wr * share;
        weightedDen += share;
      }
    }

    const totalDecided = totalW + totalL;
    const rawWinRate = totalDecided > 0 ? totalW / totalDecided : null;
    const weightedWinRate = weightedDen > 0 ? weightedNum / weightedDen : rawWinRate;
    const ci95 = totalDecided > 0 ? wilsonInterval(totalW, totalDecided) : null;

    return {
      id,
      name,
      wins: totalW,
      losses: totalL,
      draws: totalD,
      rawWinRate,
      weightedWinRate,
      ci95,
      seedRecords,
      matchups,
      outcomes: allOutcomes,
    };
}

function sortStandings(standings: ChampionshipStanding[]): ChampionshipStanding[] {
  return standings.sort((a, b) => {
    const wa = a.weightedWinRate ?? -1;
    const wb = b.weightedWinRate ?? -1;
    if (wb !== wa) return wb - wa;
    return (b.rawWinRate ?? -1) - (a.rawWinRate ?? -1);
  });
}

/** One outcome per opponent, summed over seeds, for views that show a single run. */
export function poolOutcomes(
  outcomes: readonly MatchupOutcome[],
  decksFor: (archetypeId: string) => Parameters<typeof assessRun>[1],
): MatchupOutcome[] {
  const groups = new Map<string, MatchupOutcome[]>();
  for (const o of outcomes) groups.set(o.archetypeId, [...(groups.get(o.archetypeId) ?? []), o]);
  return [...groups.values()].map((os) => {
    const sum = (k: "games" | "wins" | "losses" | "draws" | "timeouts" | "durationMs") => os.reduce((n, o) => n + o.run[k], 0);
    const lastOutcome = os[os.length - 1];
    const last = lastOutcome.run;
    const run = finalizeRun({
      engine: last.engine, engineVersion: last.engineVersion, aiProfile: last.aiProfile, seed: last.seed,
      games: sum("games"), wins: sum("wins"), losses: sum("losses"), draws: sum("draws"), timeouts: sum("timeouts"), durationMs: sum("durationMs"),
      unsupportedCards: last.unsupportedCards, aiPoorCards: last.aiPoorCards,
      gameRecords: os.flatMap((o) => o.run.gameRecords ?? []),
    });
    return { ...lastOutcome, run, assessment: assessRun(run, decksFor(lastOutcome.archetypeId)) };
  });
}

/** Combine two records of the same deck played on different seeds. */
export function poolStandings(
  a: ChampionshipStanding,
  b: ChampionshipStanding,
  opponents: readonly { archetype: GauntletArchetype }[],
): ChampionshipStanding {
  const runs = [a, b].flatMap((s) => s.seedRecords.map((r) => ({ seed: r.seed, outcomes: [] as MatchupOutcome[] })));
  // Outcomes carry no seed, so totals come from the outcomes and per-seed rows from the inputs.
  const pooled = buildStanding(a.id, a.name, opponents, [{ seed: 0, outcomes: [...(a.outcomes ?? []), ...(b.outcomes ?? [])] }, ...runs]);
  return { ...pooled, seedRecords: [...a.seedRecords, ...b.seedRecords] };
}

export interface StandingLift {
  /** Meta-weighted win-rate difference, variant minus base. */
  diff: number;
  se: number;
  z: number;
}

/**
 * Meta-weighted lift between two standings. The variance uses rates smoothed by
 * one win and one loss, so a 4-0 matchup is not treated as certain.
 */
export function standingLift(base: ChampionshipStanding, variant: ChampionshipStanding): StandingLift {
  const right = new Map(variant.matchups.map((m) => [m.archetypeId, m]));
  const rows = base.matchups.flatMap((l) => {
    const r = right.get(l.archetypeId);
    return r && l.winRate !== null && r.winRate !== null ? [{ l, r }] : [];
  });
  const total = rows.reduce((n, { l }) => n + (Math.max(0, l.metaShare) || 1e-9), 0);
  if (rows.length === 0) return { diff: 0, se: 1, z: 0 };
  let diff = 0, variance = 0;
  for (const { l, r } of rows) {
    const w = (Math.max(0, l.metaShare) || 1e-9) / total;
    diff += w * (r.winRate! - l.winRate!);
    for (const m of [l, r]) {
      const n = m.wins + m.losses, p = (m.wins + 1) / (n + 2);
      variance += w * w * p * (1 - p) / n;
    }
  }
  const se = Math.sqrt(variance);
  return { diff, se, z: se > 0 ? diff / se : 0 };
}

export interface ChampionshipOptimizeInput {
  engine: SimulationEngine;
  deckName: string;
  main: readonly DeckEntry[];
  side?: readonly DeckEntry[];
  format: string;
  pins?: Readonly<Record<string, number>>;
  protect?: ReadonlySet<string>;
  cardPool?: readonly CardRecord[];
  opponents: readonly { archetype: GauntletArchetype; deck: EngineDeck; cards?: readonly CardRecord[] }[];
  maxRounds?: number;
  candidatesPerRound?: number;
  screenSeeds?: readonly number[];
  confirmSeeds?: readonly number[];
  gamesPerOpponentPerSeed?: number;
  /** Screened candidates that get fresh confirmation games each round. Default 3. */
  finalists?: number;
  /** Extra batches of fresh games for a candidate that is ahead but not yet clear. Default 2. */
  maxExtensions?: number;
  /** One-sided z a candidate must clear on fresh games. Default 1.28 (about 90%). */
  promoteZ?: number;
  /** Smallest meta-weighted lift worth promoting. Default 0.02. */
  minConfirmLift?: number;
  /** Rounds in a row without a promotion before giving up. Default: no limit besides `maxRounds`. */
  stallRounds?: number;
  /** Time for the search itself. The final check still runs after it. Default: no limit. */
  maxSearchMs?: number;
  /** Stop searching once the promoted list measures at least this, 0-1. */
  targetWinRate?: number | null;
  concurrency?: number;
  aiProfile?: string;
  perGameTimeoutSec?: number;
  signal?: AbortSignal;
  onProgress?: (msg: string) => void;
  /** Stage changes and results, without the per-seed lines `onProgress` also gets. */
  onEvent?: (e: AutoLoopEvent) => void;
  /** Game records of earlier runs of this deck, so the first round already knows which cards underperform. */
  priorRuns?: readonly EvidenceRun[];
  /** Keys (`candidateKey`) of changes that already lost for this deck; never proposed again. */
  avoid?: ReadonlySet<string>;
  /** Game records of a list that was, or became, the current one. */
  onEvidence?: (run: EvidenceRun) => void;
  /** A finalist that did not beat the current list. */
  onRejected?: (cand: Candidate, base: ChampionshipStanding, variant: ChampionshipStanding) => void;
  onPromotion?: (promotion: ChampionshipPromotion, nextMain: DeckEntry[]) => void;
  /** The final check found the promoted list no better than the original, so the original is returned. */
  onRevert?: (originalMain: DeckEntry[]) => void;
}

export interface ChampionshipPromotion {
  round: number;
  label: string;
  changes: TrialChange[];
  previousWeightedWinRate: number;
  newWeightedWinRate: number;
  standing: ChampionshipStanding;
}

/** Original and final list replayed on seeds that no earlier decision used. */
export interface ChampionshipVerification {
  original: ChampionshipStanding;
  champion: ChampionshipStanding;
  lift: StandingLift;
  /** False when the promoted list was not ahead and the original was restored. */
  held: boolean;
}

export interface ChampionshipOptimizeResult {
  initialStanding: ChampionshipStanding;
  championStanding: ChampionshipStanding;
  championMain: DeckEntry[];
  promotions: ChampionshipPromotion[];
  testedCandidates: number;
  rounds: number;
  stopReason: StopReason;
  /** Present when at least one change was promoted. */
  verification?: ChampionshipVerification;
}

/** The quick screen never cuts a round below this many candidates, so there is still something to merge. */
const MIN_SURVIVORS = 4;

/**
 * Universal multi-round tournament optimizer:
 * 1. Benchmarks the input deck across `confirmSeeds`.
 * 2. Proposes packages, field counters, whole-slot swaps and mana changes from
 *    rules text and the opposing lists, dropping cards Forge cannot play.
 * 3. Screens every candidate briefly, drops the worst half, and gives the rest
 *    more games. The screen only ranks: the best few, plus a merge of the
 *    compatible ones, move on to confirmation.
 * 4. Plays finalists and the current champion on the same fresh seeds. Screening
 *    games never count, close calls get more games, and a round without a
 *    promotion moves on to new candidates instead of ending the run.
 * 5. Takes a promoted merge apart and drops the parts that hold it back.
 * 6. Replays the original and the final list on held-out seeds, also when the
 *    time limit ended the search.
 */
export async function optimizeDeckChampionship(
  input: ChampionshipOptimizeInput,
): Promise<ChampionshipOptimizeResult> {
  const confirmSeeds =
    input.confirmSeeds && input.confirmSeeds.length > 0
      ? input.confirmSeeds
      : DEFAULT_CHAMPIONSHIP_SEEDS;
  // Every stage draws seeds nothing has been selected on yet.
  let seedBlock = 0;
  const freshSeeds = (base: readonly number[]): number[] => {
    seedBlock += 1;
    return base.map((seed) => (seed + seedBlock * 7919) % 0x7fffffff);
  };
  const screenBase =
    input.screenSeeds && input.screenSeeds.length > 0
      ? input.screenSeeds
      : confirmSeeds.slice(0, Math.max(1, Math.ceil(confirmSeeds.length / 2)));
  const games = Math.max(1, Math.trunc(input.gamesPerOpponentPerSeed ?? 8));
  const maxRounds = Math.max(1, Math.trunc(input.maxRounds ?? 2));
  const candidatesPerRound = Math.max(1, Math.trunc(input.candidatesPerRound ?? 4));
  const finalistCount = Math.max(1, Math.trunc(input.finalists ?? 3));
  const maxExtensions = Math.max(0, Math.trunc(input.maxExtensions ?? 2));
  const promoteZ = input.promoteZ ?? 1.28;
  const minConfirmLift = input.minConfirmLift ?? 0.02;
  const sideEntries = input.side ?? [];

  const toDeck = (name: string, entries: readonly DeckEntry[]): EngineDeck =>
    toEngineDeck({
      name,
      mainboard: entries.map((e) => ({ quantity: e.quantity, card: e.card })),
      sideboard: sideEntries.map((e) => ({ quantity: e.quantity, card: e.card })),
    });

  let currentMain: DeckEntry[] = input.main.map((e) => ({ ...e }));
  const tried = new Set<string>(input.avoid ?? []);
  /** Clearly worse in the screen; not worth games again even after the list changes. */
  const losers = new Set<string>(input.avoid ?? []);
  const reject = (id: string, lift: StandingLift) => {
    tried.add(id);
    if (lift.diff < 0 && lift.z <= -1.28) losers.add(id);
  };
  const unsupported = new Set<string>();
  const promotions: ChampionshipPromotion[] = [];
  let testedCandidates = 0;
  let round = 0;

  // The time limit ends the search, not the run: the final check uses the caller's signal.
  const searchCtrl = new AbortController();
  let timedOut = false;
  const onOuterAbort = () => searchCtrl.abort(input.signal?.reason);
  if (input.signal?.aborted) onOuterAbort();
  input.signal?.addEventListener("abort", onOuterAbort, { once: true });
  const timer = input.maxSearchMs !== undefined && Number.isFinite(input.maxSearchMs)
    ? setTimeout(() => { timedOut = true; searchCtrl.abort(new DOMException("Time limit", "AbortError")); }, Math.max(0, input.maxSearchMs))
    : undefined;
  /** For games the time limit must not cut: the baseline and the final check. */
  const untimed = input.signal ?? new AbortController().signal;
  const outOfTime = () => timedOut && !input.signal?.aborted;

  const seedHook = (ev: { entrantName: string; seedIndex: number; totalSeeds: number; wins: number; losses: number }) => {
    input.onProgress?.(`${ev.entrantName} · seed ${ev.seedIndex + 1}/${ev.totalSeeds}: ${ev.wins}-${ev.losses}`);
  };

  const evidenceRuns: EvidenceRun[] = [...(input.priorRuns ?? [])];
  const recordStandingEvidence = (standing: ChampionshipStanding, entries: readonly DeckEntry[]) => {
    const outs = standing.outcomes ?? [];
    if (outs.length === 0) return;
    const { games: storedGames } = extractGames(
      outs.map((o) => ({
        archetypeId: o.archetypeId,
        name: o.name,
        metaShare: o.metaShare,
        games: o.run.gameRecords ?? [],
      })),
      entries,
    );
    if (storedGames.length === 0) return;
    const mainEntries = entries.filter((e) => e.board === "main");
    const run: EvidenceRun = {
      at: Date.now(),
      signature: deckSignature(mainEntries),
      deck: Object.fromEntries(mainEntries.map((e) => [e.card.oracleId, e.quantity])),
      games: storedGames,
    };
    evidenceRuns.push(run);
    input.onEvidence?.(run);
  };

  type Entrant = { id: string; name: string; entries: readonly DeckEntry[] };
  type Finalist = { cand: Candidate; id: string; name: string; entries: DeckEntry[] };
  const play = async (entrants: readonly Entrant[], seeds: readonly number[], signal: AbortSignal = searchCtrl.signal): Promise<Map<string, ChampionshipStanding>> => {
    const standings = await runMultiSeedChampionship(
      input.engine,
      entrants.map((e) => ({ id: e.id, name: e.name, deck: toDeck(e.name.slice(0, 200), e.entries) })),
      input.opponents,
      { seeds, gamesPerOpponentPerSeed: games, concurrency: input.concurrency, aiProfile: input.aiProfile, perGameTimeoutSec: input.perGameTimeoutSec, signal, onSeedComplete: seedHook },
    );
    return new Map(standings.map((s) => [s.id, s]));
  };
  const CHAMP = "champion";
  const fmt = (s: ChampionshipStanding) => `${s.wins}-${s.losses}, ${((s.weightedWinRate ?? 0) * 100).toFixed(1)}% weighted`;
  const pts = (l: StandingLift) => `${l.diff >= 0 ? "+" : ""}${(l.diff * 100).toFixed(1)} pts, z ${l.z.toFixed(2)}`;

  let liveRate: number | null = null;
  const say = (kind: AutoLoopEvent["kind"], text: string, swap?: AutoLoopEvent["swap"]) => {
    input.onProgress?.(kind === "baseline" || kind === "verify" ? text : `Round ${round}: ${text}`);
    input.onEvent?.({ kind, round, text, rate: liveRate, ...(swap ? { swap } : {}) });
  };

  const originalMain: DeckEntry[] = currentMain.map((e) => ({ ...e }));
  say("baseline", `Measuring "${input.deckName}" across ${confirmSeeds.length} seeds...`);
  // Without a baseline there is nothing to return, so the time limit does not cut this short.
  const initialStanding = (await play([{ id: "baseline", name: input.deckName, entries: currentMain }], confirmSeeds, untimed)).get("baseline")!;
  if (initialStanding.wins + initialStanding.losses === 0) {
    throw new Error("No matchup finished with a result, so there is nothing to compare. Check that Forge supports the deck's cards and try again.");
  }
  let championStanding = initialStanding;
  liveRate = initialStanding.weightedWinRate;
  say("baseline", `Starting point: ${fmt(initialStanding)}.`);
  recordStandingEvidence(initialStanding, currentMain);

  // Nonland cards the opposing lists actually play, weighted by copies and meta share.
  const fieldWeight = new Map<string, { card: CardRecord; weight: number }>();
  for (const o of input.opponents) {
    const qty = new Map(o.archetype.main.map((m) => [m.name.split(" // ")[0], m.qty]));
    for (const card of o.cards ?? []) {
      if (card.typeLine.includes("Land")) continue;
      const slot = fieldWeight.get(card.oracleId) ?? { card, weight: 0 };
      slot.weight += (qty.get(card.name.split(" // ")[0]) ?? 1) * Math.max(0, o.archetype.metaShare);
      fieldWeight.set(card.oracleId, slot);
    }
  }
  const fieldCards = [...fieldWeight.values()];

  /** Undo each part of a promoted merge in turn, and drop the parts it does better without. */
  const prune = async (won: Finalist, standing: ChampionshipStanding): Promise<{ f: Finalist; standing: ChampionshipStanding }> => {
    const parts = won.cand.parts ?? [];
    if (parts.length < 2) return { f: won, standing };
    const keep = (kept: readonly Candidate[]): Finalist => {
      const changes = kept.flatMap((p) => p.changes);
      const cand: Candidate = { changes, label: kept.map((p) => p.label).join(", "), parts: [...kept] };
      return { cand, id: candidateKey(cand), name: cand.label, entries: applyTrialChanges(currentMain, changes) };
    };
    try {
      say("confirm", `checking which of the ${parts.length} parts of the winning change help...`);
      const without = parts.map((part) => ({ part, f: keep(parts.filter((p) => p !== part)) }));
      const first = await play([won, ...without.map((w) => w.f)], freshSeeds(confirmSeeds));
      standing = poolStandings(standing, first.get(won.id)!, input.opponents);
      const lifts = without.map((w) => ({ ...w, lift: standingLift(standing, first.get(w.f.id)!) }));
      for (const w of lifts) say("info", `without [${w.part.label}] ${fmt(first.get(w.f.id)!)} (${pts(w.lift)})`);
      const drop = new Set(lifts.filter((w) => w.lift.diff >= minConfirmLift).map((w) => w.part));
      // If every part looks removable the games disagree with each other; keep what was confirmed.
      if (drop.size === 0 || drop.size === parts.length) return { f: won, standing };
      const lean = keep(parts.filter((p) => !drop.has(p)));
      // The first games picked the parts to drop, so only fresh ones decide.
      const second = await play([won, lean], freshSeeds(confirmSeeds));
      standing = poolStandings(standing, second.get(won.id)!, input.opponents);
      const leanStanding = second.get(lean.id)!, lift = standingLift(standing, leanStanding);
      const better = lift.diff > 0;
      say("info", `${better ? "dropped" : "kept"} [${[...drop].map((p) => p.label).join(", ")}]: without it ${fmt(leanStanding)} (${pts(lift)})`);
      return better ? { f: lean, standing: leanStanding } : { f: won, standing };
    } catch (e) {
      if (outOfTime()) return { f: won, standing }; // confirmed already; only the trimming is lost
      throw e;
    }
  };

  let stalled = 0;
  const search = async (): Promise<StopReason> => {
  while (round < maxRounds) {
    if (stalled >= (input.stallRounds ?? Number.POSITIVE_INFINITY)) return "stalled";
    round++;
    searchCtrl.signal.throwIfAborted();
    const matchWr = new Map(championStanding.matchups.map((m) => [m.archetypeId, m.winRate]));
    const oppSummaries: OpponentArchetypeSummary[] = input.opponents.map((o) => {
      const cardMap = new Map((o.cards ?? []).map((c) => [c.name, c]));
      return {
        id: o.archetype.id,
        name: o.archetype.name,
        metaShare: o.archetype.metaShare,
        observedWinRate: matchWr.get(o.archetype.id) ?? null,
        cards: o.archetype.main.map((mc) => {
          const rec = cardMap.get(mc.name);
          return { qty: mc.qty, oracleText: rec?.oracleText, typeLine: rec?.typeLine, cmc: rec?.cmc };
        }),
      };
    });

    const report = reportFromRuns(evidenceRuns, currentMain, { kind: "meta" });
    let candidates: Candidate[] = await buildCandidates({
      report,
      main: currentMain,
      format: input.format,
      pins: input.pins ?? {},
      protect: input.protect ?? new Set(),
      exclude: unsupported,
      tried,
      count: candidatesPerRound,
      settings: DEFAULT_TUNER_SETTINGS,
      slotSwaps: true,
      fieldCards,
      opponents: oppSummaries,
      cardPool: input.cardPool,
    });

    const uniqueAdds = new Map<string, CardRecord>();
    for (const c of candidates) {
      for (const ch of c.changes) {
        if (ch.delta > 0 && ch.card && !uniqueAdds.has(ch.oracleId)) {
          uniqueAdds.set(ch.oracleId, ch.card);
        }
      }
    }
    if (uniqueAdds.size > 0) {
      try {
        const probe = toEngineDeck({
          name: "probe",
          mainboard: [...uniqueAdds.values()].map((card) => ({ quantity: 1, card })),
          sideboard: [],
        });
        const checked = await input.engine.checkDeck(probe, searchCtrl.signal);
        for (const c of checked) if (!c.supported) unsupported.add(c.oracleId);
      } catch {
        // Keep candidates if checkDeck fails transiently
      }
      candidates = candidates.filter(
        (c) => !c.changes.some((ch) => ch.delta > 0 && unsupported.has(ch.oracleId)),
      );
    }

    if (candidates.length === 0) {
      if (uniqueAdds.size > 0) continue; // all unsupported; they are excluded from the next proposal
      say("info", "no untried candidates left.");
      return "noCandidates";
    }

    // Screen: ranks candidates, never promotes or ends the run by itself.
    const field = candidates.map((cand) => ({ cand, id: candidateKey(cand), name: cand.label, entries: applyTrialChanges(currentMain, cand.changes) }));
    testedCandidates += field.length;
    say("round", `screening ${field.length} candidates against the current list...`);
    const screens = new Map<string, ChampionshipStanding>();
    const screen = async (entrants: typeof field, seeds: readonly number[]) => {
      const got = await play([{ id: CHAMP, name: "Current list", entries: currentMain }, ...entrants], freshSeeds(seeds));
      championStanding = poolStandings(championStanding, got.get(CHAMP)!, input.opponents);
      liveRate = championStanding.weightedWinRate;
      for (const f of entrants) {
        const prev = screens.get(f.id);
        screens.set(f.id, prev ? poolStandings(prev, got.get(f.id)!, input.opponents) : got.get(f.id)!);
      }
      return entrants
        .map((f) => ({ ...f, lift: standingLift(championStanding, screens.get(f.id)!) }))
        .sort((x, y) => y.lift.diff - x.lift.diff);
    };
    const logScreen = (rows: Awaited<ReturnType<typeof screen>>) => {
      for (const r of rows) say("screen", `screen [${r.name}] ${fmt(screens.get(r.id)!)} (${pts(r.lift)} vs ${fmt(championStanding)})`);
    };
    let ranked: Awaited<ReturnType<typeof screen>>;
    if (field.length > MIN_SURVIVORS) {
      // Few games are enough to spot the worst ideas; the rest of the budget goes to the others.
      const quick = await screen(field, screenBase.slice(0, Math.ceil(screenBase.length / 2)));
      const survivors = quick.slice(0, Math.max(MIN_SURVIVORS, Math.ceil(quick.length / 2)));
      const dropped = quick.slice(survivors.length);
      logScreen(dropped);
      for (const r of dropped) reject(r.id, r.lift);
      say("round", `dropped the worst ${dropped.length}; more games for the other ${survivors.length}...`);
      ranked = await screen(survivors, screenBase);
    } else {
      ranked = await screen(field, screenBase);
    }
    logScreen(ranked);

    const alive = ranked.filter((r) => r.lift.diff > 0);
    const finalists: Finalist[] = alive.slice(0, finalistCount);
    const merged = mergeCandidates(alive.map((r) => r.cand), currentMain, input.format);
    if (merged && !tried.has(candidateKey(merged))) {
      finalists.unshift({ cand: merged, id: candidateKey(merged), name: merged.label, entries: applyTrialChanges(currentMain, merged.changes) });
    }
    const finalistIds = new Set(finalists.map((f) => f.id));
    for (const r of ranked) if (!finalistIds.has(r.id)) reject(r.id, r.lift);
    if (finalists.length === 0) {
      stalled++;
      say("rejected", "nothing beat the current list; trying new candidates.");
      continue;
    }

    // Confirm on fresh seeds shared with the champion. Screening games are not reused.
    const confirmed = new Map<string, ChampionshipStanding>();
    let contenders = finalists;
    let winner: { f: Finalist; standing: ChampionshipStanding; lift: StandingLift } | null = null;
    for (let batch = 0; batch <= maxExtensions && contenders.length > 0 && !winner; batch++) {
      say("confirm", `${batch === 0 ? "confirming" : "extending"} ${contenders.length} finalist${contenders.length === 1 ? "" : "s"} on ${confirmSeeds.length} fresh seeds...`);
      const fresh = await play([{ id: CHAMP, name: "Current list", entries: currentMain }, ...contenders], freshSeeds(confirmSeeds));
      championStanding = poolStandings(championStanding, fresh.get(CHAMP)!, input.opponents);
      const judged = contenders.map((f) => {
        const prev = confirmed.get(f.id);
        const standing = prev ? poolStandings(prev, fresh.get(f.id)!, input.opponents) : fresh.get(f.id)!;
        confirmed.set(f.id, standing);
        return { f, standing, lift: standingLift(championStanding, standing) };
      }).sort((a, b) => b.lift.diff - a.lift.diff);
      for (const j of judged) {
        say("info", `confirm [${j.f.name}] ${fmt(j.standing)} (${pts(j.lift)} vs ${fmt(championStanding)})`);
      }
      winner = judged.find((j) => j.lift.diff >= minConfirmLift && j.lift.z >= promoteZ) ?? null;
      contenders = judged.filter((j) => j.lift.diff >= minConfirmLift).map((j) => j.f);
    }

    if (!winner) {
      for (const f of finalists) {
        tried.add(f.id);
        input.onRejected?.(f.cand, championStanding, confirmed.get(f.id)!);
      }
      stalled++;
      say("rejected", "no finalist clearly beat the current list; trying new candidates.");
      continue;
    }

    const before = championStanding;
    const { f: chosen, standing: chosenStanding } = await prune(winner.f, winner.standing);
    const promotion: ChampionshipPromotion = {
      round,
      label: chosen.cand.label,
      changes: chosen.cand.changes,
      previousWeightedWinRate: before.weightedWinRate ?? 0,
      newWeightedWinRate: chosenStanding.weightedWinRate ?? 0,
      standing: chosenStanding,
    };
    promotions.push(promotion);
    currentMain = chosen.entries;
    championStanding = chosenStanding;
    liveRate = chosenStanding.weightedWinRate;
    stalled = 0;
    // Earlier rejections were judged against a different list, so near misses may be tried again.
    tried.clear();
    for (const id of losers) tried.add(id);
    tried.add(winner.f.id);
    tried.add(chosen.id);
    recordStandingEvidence(championStanding, currentMain);
    say(
      "kept",
      `promoted [${promotion.label}] (${(promotion.previousWeightedWinRate * 100).toFixed(1)}% -> ${(promotion.newWeightedWinRate * 100).toFixed(1)}% weighted)`,
      { changes: promotion.changes, before: promotion.previousWeightedWinRate, after: promotion.newWeightedWinRate, gain: promotion.newWeightedWinRate - promotion.previousWeightedWinRate },
    );
    input.onPromotion?.(promotion, currentMain);
    if (input.targetWinRate != null && promotion.newWeightedWinRate >= input.targetWinRate) return "target";
  }
  return "rounds";
  };

  let stopReason: StopReason;
  try {
    stopReason = await search();
  } catch (e) {
    if (!outOfTime()) throw e;
    stopReason = "time";
  } finally {
    clearTimeout(timer);
    input.signal?.removeEventListener("abort", onOuterAbort);
  }

  let verification: ChampionshipVerification | undefined;
  if (promotions.length > 0) {
    say("verify", "Final check: original against final list on held-out seeds...");
    const seeds = [...freshSeeds(confirmSeeds), ...freshSeeds(confirmSeeds)];
    const last = await play([
      { id: "baseline", name: input.deckName, entries: originalMain },
      { id: CHAMP, name: `${input.deckName} (optimized)`, entries: currentMain },
    ], seeds, untimed);
    const original = last.get("baseline")!, champion = last.get(CHAMP)!;
    const lift = standingLift(original, champion);
    verification = { original, champion, lift, held: lift.diff > 0 };
    liveRate = (lift.diff > 0 ? champion : original).weightedWinRate;
    say("verify", `Final check: original ${fmt(original)}; optimized ${fmt(champion)} (${pts(lift)}).`);
    if (!verification.held) {
      say("verify", "The optimized list was not ahead on held-out games, so the original is kept.");
      currentMain = originalMain;
      championStanding = original;
      input.onRevert?.(originalMain);
    } else {
      championStanding = champion;
    }
  }

  return {
    initialStanding,
    championStanding,
    championMain: currentMain,
    promotions,
    testedCandidates,
    rounds: round,
    stopReason,
    verification,
  };
}
