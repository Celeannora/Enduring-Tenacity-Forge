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
import { maxCopiesForCard, type DeckEntry } from "../legality";
import type { ConstructedFormat } from "../formats";
import {
  runGauntlet,
  toEngineDeck,
  wilsonInterval,
  type EngineDeck,
  type GauntletArchetype,
  type MatchupOutcome,
  type SimulationEngine,
} from "../engine";
import { DEFAULT_TUNER_SETTINGS, extractGames, reportFromRuns, type EvidenceRun } from "../feedback/deckFeedback";
import { buildCandidates } from "./candidates";
import type { OpponentArchetypeSummary } from "./packages";
import { deckSignature, type TrialChange } from "../../store/testStore";
import { candidateKey, type Candidate } from "./autoloop";
import { DEFAULT_VALIDATION_GAMES, effectiveGames, evaluatePromotion, measurementFromMatchups, type PromotionDecision } from "./promotion";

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
  issues?: string[];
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
  /** Consume reviews during search without keeping turn logs in exported standings. */
  onUsableMatchup?: (outcome: MatchupOutcome) => void;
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

// Matches runGauntlet's per-opponent uint32 offset. Check the returned seed too:
// an engine that did not run the requested trial cannot substantiate a promotion.
export const effectiveSeed = (seed: number, opponent: number) => (seed + opponent * 7919) >>> 0;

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
  const ids = opponents.map(({ archetype }) => archetype.id);
  if (!ids.length || new Set(ids).size !== ids.length || ids.some((id) => !id)) {
    throw new Error("Championship requires a nonempty field with unique opponent IDs.");
  }
  if (opponents.some(({ archetype }) => !Number.isFinite(archetype.metaShare) || archetype.metaShare < 0)) {
    throw new Error("Opponent weights must be finite and nonnegative.");
  }
  const streams = new Set<number>();
  for (const seed of seeds) {
    if (seed !== (seed >>> 0)) throw new Error("Championship seeds must be uint32 integers.");
    for (let i = 0; i < opponents.length; i++) {
      const stream = effectiveSeed(seed, i);
      if (streams.has(stream)) throw new Error("Championship seeds overlap after opponent offsets.");
      streams.add(stream);
    }
  }

  for (const entrant of entrants) {
    const agg = new Map<
      string,
      { wins: number; losses: number; draws: number; usableCount: number; issues: string[] }
    >();
    for (const { archetype } of opponents) {
      agg.set(archetype.id, { wins: 0, losses: 0, draws: 0, usableCount: 0, issues: [] });
    }
    const seedRecords: ChampionshipSeedRecord[] = [];

    for (let i = 0; i < seeds.length; i++) {
      options.signal?.throwIfAborted();
      const seed = seeds[i];
      const outcomes: MatchupOutcome[] = await runGauntlet(engine, entrant.deck, opponents, {
        games,
        seed,
        earlyStop: false,
        aiProfile: options.aiProfile ?? "Default",
        concurrency: options.concurrency ?? 2,
        perGameTimeoutSec: options.perGameTimeoutSec ?? 120,
        signal: options.signal,
      });

      let seedW = 0;
      let seedL = 0;
      let seedD = 0;
      for (const [index, outcome] of outcomes.entries()) {
        const slot = agg.get(outcome.archetypeId);
        if (!slot) continue;
        const { run } = outcome;
        if (outcome.assessment.status === "withheld" || run.winRate === null) {
          slot.issues.push(`Seed ${seed}: ${outcome.assessment.reasons.join(" ")}`);
          continue;
        }
        if (run.seed !== effectiveSeed(seed, index) || run.aiProfile !== (options.aiProfile ?? "Default")) {
          slot.issues.push(`Seed ${seed}: wrong seed or pilot returned by the engine.`);
          continue;
        }
        if (run.stoppedEarly || run.timeouts || run.games !== games || run.wins + run.losses + run.draws !== games) {
          slot.issues.push(`Seed ${seed}: incomplete (${run.wins + run.losses + run.draws}/${games}, ${run.timeouts} timeouts).`);
          continue;
        }
        options.onUsableMatchup?.(outcome);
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
      options.signal?.throwIfAborted();
    }

    const matchups: ChampionshipMatchupStanding[] = [];
    let totalW = 0;
    let totalL = 0;
    let totalD = 0;

    for (const { archetype } of opponents) {
      const slot = agg.get(archetype.id)!;
      const decided = slot.wins + slot.losses;
      const withheld = slot.usableCount !== seeds.length || decided === 0;
      const wr = withheld ? null : slot.wins / decided;
      matchups.push({
        archetypeId: archetype.id,
        name: archetype.name,
        metaShare: archetype.metaShare,
        wins: slot.wins,
        losses: slot.losses,
        draws: slot.draws,
        withheld,
        ...(slot.issues.length ? { issues: slot.issues } : {}),
        winRate: wr,
      });
      if (!withheld && wr !== null) {
        totalW += slot.wins;
        totalL += slot.losses;
        totalD += slot.draws;
      }
    }

    const totalDecided = totalW + totalL;
    const rawWinRate = totalDecided > 0 ? totalW / totalDecided : null;
    // Never silently reweight the objective around missing opponents. Custom
    // fields with no published shares weight opponents equally, not by decisions.
    const weightedWinRate = measurementFromMatchups(matchups).rate;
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
  /** Optional reproducible final challenge. Overlapping effective seeds are remapped. */
  holdoutSeeds?: readonly number[];
  holdoutGamesPerOpponentPerSeed?: number;
  gamesPerOpponentPerSeed?: number;
  minScreenLift?: number;
  minConfirmLift?: number;
  concurrency?: number;
  aiProfile?: string;
  perGameTimeoutSec?: number;
  signal?: AbortSignal;
  onProgress?: (msg: string) => void;
  /** At most once, after the entire selected list passes fresh validation. */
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

export const DEFAULT_HOLDOUT_SEEDS = 4;

export function championshipHoldoutGames(opponentCount: number, seedCount = DEFAULT_HOLDOUT_SEEDS): number {
  return Math.ceil(DEFAULT_VALIDATION_GAMES / (Math.max(1, opponentCount) * Math.max(1, seedCount)));
}

function planSeeds(input: ChampionshipOptimizeInput) {
  const used = new Set<number>();
  const reserve = (requested: number) => {
    if (!Number.isSafeInteger(requested)) throw new Error("Championship seeds must be integers.");
    let seed = requested >>> 0;
    // A distinct *base* seed is not enough: runGauntlet offsets each opponent.
    while (input.opponents.some((_, i) => used.has(effectiveSeed(seed, i)))) {
      seed = (seed + 0x9e3779b9) >>> 0;
    }
    input.opponents.forEach((_, i) => used.add(effectiveSeed(seed, i)));
    return seed;
  };
  const confirm = (input.confirmSeeds?.length ? input.confirmSeeds : DEFAULT_CHAMPIONSHIP_SEEDS).map(reserve);
  const screen = (input.screenSeeds?.length ? input.screenSeeds : confirm.slice(0, 2)).map(reserve);
  // Draw once before selection. Supplying the saved baseline holdout seeds
  // replays both arms. The independent-game test must not share game streams.
  const holdout = (input.holdoutSeeds?.length ? input.holdoutSeeds
    : Array.from({ length: DEFAULT_HOLDOUT_SEEDS }, () => Math.floor(Math.random() * 2 ** 32))).map(reserve);
  const holdoutVariant = holdout.map((seed) => reserve(Math.imul(seed ^ 0x85ebca6b, 0xc2b2ae35)));
  const holdoutGamesPerOpponentPerSeed = input.holdoutGamesPerOpponentPerSeed
    ?? championshipHoldoutGames(input.opponents.length, holdout.length);
  if (!Number.isSafeInteger(holdoutGamesPerOpponentPerSeed) || holdoutGamesPerOpponentPerSeed < 1) {
    throw new Error("Holdout games per opponent per seed must be a positive integer.");
  }
  return { screen, confirm, holdout, holdoutVariant, holdoutGamesPerOpponentPerSeed };
}

export interface ChampionshipOptimizeResult {
  initialStanding: ChampionshipStanding;
  championStanding: ChampionshipStanding;
  championMain: DeckEntry[];
  /** Either no change or the single validated whole-list change. */
  promotions: ChampionshipPromotion[];
  provisionalPromotions: ChampionshipPromotion[];
  /** Null when no challenger was selected. */
  holdout: PromotionDecision | null;
  seedPlan: ReturnType<typeof planSeeds>;
  testedCandidates: number;
}

/**
 * Universal multi-round tournament optimizer:
 * 1. Benchmarks the input deck across `confirmSeeds`.
 * 2. Generates coupled packages, field-hazard counters, and 1-for-1 swaps from
 *    oracle text (never hardcoded card names), filtering out unsupported Forge cards.
 * 3. Screens and confirms tentative improvements; neither is proof.
 * 4. Challenges the frozen finalist against a fresh run of the original, once.
 */
export async function optimizeDeckChampionship(
  input: ChampionshipOptimizeInput,
): Promise<ChampionshipOptimizeResult> {
  input.signal?.throwIfAborted();
  const seedPlan = planSeeds(input);
  const { screen: screenSeeds, confirm: confirmSeeds } = seedPlan;
  const games = Math.max(1, Math.trunc(input.gamesPerOpponentPerSeed ?? 8));
  const maxRounds = Math.max(1, Math.trunc(input.maxRounds ?? 2));
  const candidatesPerRound = Math.max(1, Math.trunc(input.candidatesPerRound ?? 4));
  const minScreenLift = input.minScreenLift ?? 0.01;
  const minConfirmLift = input.minConfirmLift ?? 0.005;
  const sideEntries = input.side?.map((e) => ({ ...e })) ?? [];
  const opponents = input.opponents.map((o) => ({ ...o, archetype: { ...o.archetype } }));

  const toDeck = (name: string, entries: readonly DeckEntry[]): EngineDeck =>
    toEngineDeck({
      // Multi-round change summaries can exceed the engine's deck-name limit.
      name: name.slice(0, 200),
      mainboard: entries.map((e) => ({ quantity: e.quantity, card: e.card })),
      sideboard: sideEntries.map((e) => ({ quantity: e.quantity, card: e.card })),
    });

  const original = input.main.map((e) => ({ ...e }));
  let currentMain = original;
  const seenLists = new Set<string>([deckSignature(original)]);
  const tried = new Set<string>();
  const unsupported = new Set<string>();
  const provisionalPromotions: ChampionshipPromotion[] = [];
  const evidence: EvidenceRun[] = [];
  let testedCandidates = 0;

  const seedHook = (ev: { entrantName: string; seedIndex: number; totalSeeds: number; wins: number; losses: number }) => {
    input.onProgress?.(`${ev.entrantName} · seed ${ev.seedIndex + 1}/${ev.totalSeeds}: ${ev.wins}-${ev.losses}`);
  };

  const play = async (
    id: string, name: string, entries: DeckEntry[], seeds: number[], budget = games,
    collectFeedback = false,
  ) => {
    const [standing] = await runMultiSeedChampionship(
      input.engine, [{ id, name, deck: toDeck(name, entries) }], opponents,
      {
        seeds, gamesPerOpponentPerSeed: budget, concurrency: input.concurrency,
        aiProfile: input.aiProfile, perGameTimeoutSec: input.perGameTimeoutSec,
        signal: input.signal, onSeedComplete: seedHook,
        onUsableMatchup: collectFeedback ? (outcome) => {
          const records = outcome.run.gameRecords?.filter((g) => !g.review?.truncated) ?? [];
          const reviewed = extractGames([{ ...outcome, games: records }], entries).games;
          if (!reviewed.length) return;
          evidence.push({
            at: Date.now(), signature: deckSignature(entries),
            deck: Object.fromEntries(entries.map((e) => [e.card.oracleId, e.quantity])),
            games: reviewed,
          });
        } : undefined,
      },
    );
    return standing;
  };

  input.onProgress?.(`Benchmarking baseline "${input.deckName}" across ${confirmSeeds.length} seeds...`);
  const initialStanding = await play("baseline", input.deckName, original, confirmSeeds, games, true);
  let championStanding = initialStanding;

  for (let round = 1; round <= maxRounds; round++) {
    const prevWr = championStanding.weightedWinRate;
    if (prevWr === null) {
      input.onProgress?.("Incomplete baseline coverage. No challenger selected.");
      break;
    }
    const matchWr = new Map(championStanding.matchups.map((m) => [m.archetypeId, m.winRate]));
    const oppSummaries: OpponentArchetypeSummary[] = opponents.map((o) => {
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

    const report = reportFromRuns(evidence, currentMain, { kind: "meta" });
    if (!evidence.length) input.onProgress?.("No usable game reviews. Using structural and field suggestions only.");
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
    input.signal?.throwIfAborted();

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
      } catch (error) {
        input.signal?.throwIfAborted();
        if ((error as Error)?.name === "AbortError") throw error;
        // Keep candidates if checkDeck fails transiently
      }
      candidates = candidates.filter(
        (c) => !c.changes.some((ch) => ch.delta > 0 && unsupported.has(ch.oracleId)),
      );
    }

    if (candidates.length === 0) break;

    const screenBase = await play("champ-screen", championStanding.name, currentMain, screenSeeds);
    const screenBaseWr = screenBase.weightedWinRate;
    if (screenBaseWr === null) {
      input.onProgress?.("Incomplete screening coverage. Stopping search.");
      break;
    }

    let bestCandidate: { cand: Candidate; entries: DeckEntry[]; screenWr: number } | null = null;
    for (const cand of candidates) {
      const nextEntries = applyTrialChanges(currentMain, cand.changes);
      const key = candidateKey(cand);
      tried.add(key);
      // Candidate generation sees only the main deck. Count sideboard copies
      // too before allowing any addition (including an existing-card boost).
      const combined = [...nextEntries, ...sideEntries];
      const exceedsLimit = cand.changes.some(({ oracleId, delta }) => {
        if (delta <= 0) return false;
        const copies = combined.filter((e) => e.card.oracleId === oracleId);
        return !copies.length || copies.reduce((n, e) => n + e.quantity, 0)
          > maxCopiesForCard(copies[0].card, input.format as ConstructedFormat);
      });
      if (exceedsLimit) continue;
      const signature = deckSignature(nextEntries);
      if (seenLists.has(signature)) continue;
      seenLists.add(signature);
      testedCandidates += 1;
      input.onProgress?.(`Round ${round}: screening [${cand.label}]...`);
      const screened = await play(key, cand.label, nextEntries, screenSeeds);
      const wr = screened.weightedWinRate;
      if (wr !== null && wr >= screenBaseWr + minScreenLift && (!bestCandidate || wr > bestCandidate.screenWr)) {
        bestCandidate = { cand, entries: nextEntries, screenWr: wr };
      }
    }

    if (!bestCandidate) break;

    const confirmKey = candidateKey(bestCandidate.cand);
    input.onProgress?.(`Round ${round}: confirming [${bestCandidate.cand.label}] across ${confirmSeeds.length} seeds...`);
    const confirmed = await play(confirmKey, bestCandidate.cand.label, bestCandidate.entries, confirmSeeds, games, true);
    const nextWr = confirmed.weightedWinRate;
    if (nextWr === null) break;
    // This one-SE threshold is only a search heuristic, not a promotion test.
    const nBase = effectiveGames(measurementFromMatchups(championStanding.matchups));
    const nNext = effectiveGames(measurementFromMatchups(confirmed.matchups));
    const standardError = Math.sqrt(0.25 * (1 / nBase + 1 / nNext));
    if (nextWr >= prevWr + Math.max(minConfirmLift, standardError)) {
      const promotion: ChampionshipPromotion = {
        round,
        label: bestCandidate.cand.label,
        changes: bestCandidate.cand.changes,
        previousWeightedWinRate: prevWr,
        newWeightedWinRate: nextWr,
        standing: confirmed,
      };
      provisionalPromotions.push(promotion);
      currentMain = bestCandidate.entries;
      championStanding = confirmed;
      input.onProgress?.(
        `Round ${round}: provisional [${promotion.label}] (${(prevWr * 100).toFixed(1)}% -> ${(nextWr * 100).toFixed(1)}% weighted)`,
      );
    } else {
      break;
    }
  }

  input.signal?.throwIfAborted();
  const search = { testedCandidates, seedPlan, provisionalPromotions };
  if (!provisionalPromotions.length) {
    return { ...search, initialStanding, championStanding: initialStanding, championMain: original, promotions: [], holdout: null };
  }

  // No reviews, selection, retries or intermediate deck updates beyond this point.
  const budget = seedPlan.holdoutGamesPerOpponentPerSeed;
  const perOpponent = budget * seedPlan.holdout.length;
  input.onProgress?.(`Final challenge: ${perOpponent * opponents.length} fresh games per list against the same field.`);
  const base = await play("baseline", input.deckName, original, seedPlan.holdout, budget);
  const label = provisionalPromotions.map((p) => p.label).join("; ");
  const finalist = await play("finalist", label, currentMain, seedPlan.holdoutVariant, budget);
  const holdout = evaluatePromotion(
    measurementFromMatchups(base.matchups), measurementFromMatchups(finalist.matchups), perOpponent, opponents.length,
  );
  input.onProgress?.(`Final challenge ${holdout.status}: ${holdout.reason}`);
  input.signal?.throwIfAborted();
  const result = { ...search, initialStanding: base, holdout };
  if (holdout.status !== "promoted" || base.weightedWinRate === null || finalist.weightedWinRate === null) {
    return { ...result, championStanding: base, championMain: original, promotions: [] };
  }
  const promotion: ChampionshipPromotion = {
    round: provisionalPromotions[provisionalPromotions.length - 1].round,
    label, changes: provisionalPromotions.flatMap((p) => p.changes),
    previousWeightedWinRate: base.weightedWinRate, newWeightedWinRate: finalist.weightedWinRate,
    standing: finalist,
  };
  input.onPromotion?.(promotion, currentMain);
  return { ...result, championStanding: finalist, championMain: currentMain, promotions: [promotion] };
}
