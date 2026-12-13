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
  runGauntlet,
  toEngineDeck,
  wilsonInterval,
  type EngineDeck,
  type GauntletArchetype,
  type MatchupOutcome,
  type SimulationEngine,
} from "../engine";
import { DEFAULT_TUNER_SETTINGS, reportFromRuns } from "../feedback/deckFeedback";
import { buildCandidates } from "./candidates";
import type { OpponentArchetypeSummary } from "./packages";
import { deckSignature, type TrialChange } from "../../store/testStore";
import { candidateKey, type Candidate } from "./autoloop";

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

  for (const entrant of entrants) {
    const agg = new Map<
      string,
      { archetype: GauntletArchetype; wins: number; losses: number; draws: number; usableCount: number }
    >();
    for (const { archetype } of opponents) {
      agg.set(archetype.id, { archetype, wins: 0, losses: 0, draws: 0, usableCount: 0 });
    }
    const seedRecords: ChampionshipSeedRecord[] = [];

    for (let i = 0; i < seeds.length; i++) {
      const seed = seeds[i];
      const outcomes: MatchupOutcome[] = await runGauntlet(engine, entrant.deck, opponents, {
        games,
        seed,
        aiProfile: options.aiProfile ?? "Default",
        concurrency: options.concurrency ?? 2,
        perGameTimeoutSec: options.perGameTimeoutSec ?? 120,
        signal: options.signal,
      });

      let seedW = 0;
      let seedL = 0;
      let seedD = 0;
      for (const outcome of outcomes) {
        const slot = agg.get(outcome.archetypeId);
        if (!slot) continue;
        if (outcome.assessment.status === "withheld" || outcome.run.winRate === null) continue;
        slot.wins += outcome.run.wins;
        slot.losses += outcome.run.losses;
        slot.draws += outcome.run.draws;
        slot.usableCount += 1;
        seedW += outcome.run.wins;
        seedL += outcome.run.losses;
        seedD += outcome.run.draws;
      }
      seedRecords.push({ seed, wins: seedW, losses: seedL, draws: seedD });
      options.onSeedComplete?.({
        entrantId: entrant.id,
        entrantName: entrant.name,
        seed,
        seedIndex: i,
        totalSeeds: seeds.length,
        wins: seedW,
        losses: seedL,
      });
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

    standings.push({
      id: entrant.id,
      name: entrant.name,
      wins: totalW,
      losses: totalL,
      draws: totalD,
      rawWinRate,
      weightedWinRate,
      ci95,
      seedRecords,
      matchups,
    });
  }

  return standings.sort((a, b) => {
    const wa = a.weightedWinRate ?? -1;
    const wb = b.weightedWinRate ?? -1;
    if (wb !== wa) return wb - wa;
    return (b.rawWinRate ?? -1) - (a.rawWinRate ?? -1);
  });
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
  minScreenLift?: number;
  minConfirmLift?: number;
  concurrency?: number;
  aiProfile?: string;
  signal?: AbortSignal;
  onProgress?: (msg: string) => void;
  onPromotion?: (promotion: ChampionshipPromotion, nextMain: DeckEntry[]) => void;
}

export interface ChampionshipPromotion {
  round: number;
  label: string;
  changes: TrialChange[];
  previousWeightedWinRate: number;
  newWeightedWinRate: number;
  standing: ChampionshipStanding;
}

const sameSeeds = (a: readonly number[], b: readonly number[]): boolean =>
  a.length === b.length && a.every((seed, i) => seed === b[i]);

const totalGames = (standing: ChampionshipStanding): number =>
  (standing.wins ?? 0) + (standing.losses ?? 0);

export interface ChampionshipOptimizeResult {
  initialStanding: ChampionshipStanding;
  championStanding: ChampionshipStanding;
  championMain: DeckEntry[];
  promotions: ChampionshipPromotion[];
  testedCandidates: number;
}

/**
 * Universal multi-round tournament optimizer:
 * 1. Benchmarks the input deck across `confirmSeeds`.
 * 2. Generates coupled packages, field-hazard counters, and 1-for-1 swaps from
 *    oracle text (never hardcoded card names), filtering out unsupported Forge cards.
 * 3. Screens candidates across `screenSeeds`, then confirms top performers across
 *    all `confirmSeeds` before promoting a new champion.
 */
export async function optimizeDeckChampionship(
  input: ChampionshipOptimizeInput,
): Promise<ChampionshipOptimizeResult> {
  const confirmSeeds =
    input.confirmSeeds && input.confirmSeeds.length > 0
      ? input.confirmSeeds
      : DEFAULT_CHAMPIONSHIP_SEEDS;
  const screenSeeds =
    input.screenSeeds && input.screenSeeds.length > 0
      ? input.screenSeeds
      : // Screening seeds must be disjoint from confirmation seeds; otherwise the
        // candidate that won the screen is confirmed on data it was selected on.
        confirmSeeds.slice(0, Math.min(2, confirmSeeds.length)).map((seed) => seed + 7919);
  const games = Math.max(1, Math.trunc(input.gamesPerOpponentPerSeed ?? 8));
  const maxRounds = Math.max(1, Math.trunc(input.maxRounds ?? 2));
  const candidatesPerRound = Math.max(1, Math.trunc(input.candidatesPerRound ?? 4));
  const minScreenLift = input.minScreenLift ?? 0.01;
  const minConfirmLift = input.minConfirmLift ?? 0.005;
  const sideEntries = input.side ?? [];

  const toDeck = (name: string, entries: readonly DeckEntry[]): EngineDeck =>
    toEngineDeck({
      name,
      mainboard: entries.map((e) => ({ quantity: e.quantity, card: e.card })),
      sideboard: sideEntries.map((e) => ({ quantity: e.quantity, card: e.card })),
    });

  let currentMain: DeckEntry[] = input.main.map((e) => ({ ...e }));
  const tried = new Set<string>([deckSignature(currentMain)]);
  const unsupported = new Set<string>();
  const promotions: ChampionshipPromotion[] = [];
  let testedCandidates = 0;

  const seedHook = (ev: { entrantName: string; seedIndex: number; totalSeeds: number; wins: number; losses: number }) => {
    input.onProgress?.(`${ev.entrantName} · seed ${ev.seedIndex + 1}/${ev.totalSeeds}: ${ev.wins}-${ev.losses}`);
  };

  input.onProgress?.(`Benchmarking baseline "${input.deckName}" across ${confirmSeeds.length} seeds...`);
  const [initialStanding] = await runMultiSeedChampionship(
    input.engine,
    [{ id: "baseline", name: input.deckName, deck: toDeck(input.deckName, currentMain) }],
    input.opponents,
    { seeds: confirmSeeds, gamesPerOpponentPerSeed: games, concurrency: input.concurrency, aiProfile: input.aiProfile, signal: input.signal, onSeedComplete: seedHook },
  );
  let championStanding = initialStanding;

  for (let round = 1; round <= maxRounds; round++) {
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

    const report = reportFromRuns([], currentMain, { kind: "meta" });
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
      includeUntagged: true,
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
        const checked = await input.engine.checkDeck(probe, input.signal);
        for (const c of checked) if (!c.supported) unsupported.add(c.oracleId);
      } catch {
        // Keep candidates if checkDeck fails transiently
      }
      candidates = candidates.filter(
        (c) => !c.changes.some((ch) => ch.delta > 0 && unsupported.has(ch.oracleId)),
      );
    }

    if (candidates.length === 0) break;

    // Baseline screen rate on the screenSeeds subset from championStanding.seedRecords if exact match
    const champScreenStandings =
      sameSeeds(screenSeeds, confirmSeeds)
        ? [championStanding]
        : await runMultiSeedChampionship(
            input.engine,
            [{ id: "champ-screen", name: championStanding.name, deck: toDeck(championStanding.name, currentMain) }],
            input.opponents,
            { seeds: screenSeeds, gamesPerOpponentPerSeed: games, concurrency: input.concurrency, aiProfile: input.aiProfile, signal: input.signal },
          );
    const screenBaseWr = champScreenStandings[0].weightedWinRate ?? 0;

    let bestCandidate: { cand: Candidate; entries: DeckEntry[]; screenWr: number } | null = null;
    for (const cand of candidates) {
      const nextEntries = applyTrialChanges(currentMain, cand.changes);
      const key = candidateKey(cand);
      tried.add(deckSignature(nextEntries));
      testedCandidates += 1;
      input.onProgress?.(`Round ${round}: screening [${cand.label}]...`);
      const [screened] = await runMultiSeedChampionship(
        input.engine,
        [{ id: key, name: cand.label, deck: toDeck(cand.label, nextEntries) }],
        input.opponents,
        { seeds: screenSeeds, gamesPerOpponentPerSeed: games, concurrency: input.concurrency, aiProfile: input.aiProfile, signal: input.signal, onSeedComplete: seedHook },
      );
      const wr = screened.weightedWinRate ?? 0;
      if (wr >= screenBaseWr + minScreenLift && (!bestCandidate || wr > bestCandidate.screenWr)) {
        bestCandidate = { cand, entries: nextEntries, screenWr: wr };
      }
    }

    if (!bestCandidate) break;

    const confirmKey = candidateKey(bestCandidate.cand);
    input.onProgress?.(`Round ${round}: confirming [${bestCandidate.cand.label}] across ${confirmSeeds.length} seeds...`);
    const [confirmed] = await runMultiSeedChampionship(
      input.engine,
      [{ id: confirmKey, name: bestCandidate.cand.label, deck: toDeck(bestCandidate.cand.label, bestCandidate.entries) }],
      input.opponents,
      { seeds: confirmSeeds, gamesPerOpponentPerSeed: games, concurrency: input.concurrency, aiProfile: input.aiProfile, signal: input.signal, onSeedComplete: seedHook },
    );

    const prevWr = championStanding.weightedWinRate ?? 0;
    const nextWr = confirmed.weightedWinRate ?? 0;
    // A point estimate alone is noise: require the lift to exceed one standard error of the difference.
    const confirmGames = Math.max(1, totalGames(confirmed));
    const standardError = Math.sqrt(0.5 / confirmGames);
    if (nextWr >= prevWr + Math.max(minConfirmLift, standardError)) {
      const promotion: ChampionshipPromotion = {
        round,
        label: bestCandidate.cand.label,
        changes: bestCandidate.cand.changes,
        previousWeightedWinRate: prevWr,
        newWeightedWinRate: nextWr,
        standing: confirmed,
      };
      promotions.push(promotion);
      currentMain = bestCandidate.entries;
      championStanding = confirmed;
      input.onProgress?.(
        `Round ${round}: promoted [${promotion.label}] (${(prevWr * 100).toFixed(1)}% -> ${(nextWr * 100).toFixed(1)}% weighted)`,
      );
      input.onPromotion?.(promotion, currentMain);
    } else {
      break;
    }
  }

  return {
    initialStanding,
    championStanding,
    championMain: currentMain,
    promotions,
    testedCandidates,
  };
}
