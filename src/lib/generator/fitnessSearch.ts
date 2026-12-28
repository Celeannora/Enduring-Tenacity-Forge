/**
 * Fitness-driven local search. Starting from a generated deck, repeatedly tries
 * one-for-one swaps (including spell <-> basic land to tune land count) or
 * opt-in coordinated moves. A package costs one evaluation of the WHOLE list.
 * Seed/focus cards (locked) are never removed. Deterministic given a seed;
 * all candidates come from the pool and are chosen by text-derived value only.
 */
import type { CardRecord } from "../types";
import { maxCopiesForCard, type DeckEntry } from "../legality";
import { makeRng } from "./optimizer";
import { deckFitness, type FitnessContext, type FitnessResult } from "./fitness";
import { deckScore, cardScore } from "./weights";
import type { GenerateOptions } from "./types";
import { buildPool } from "./pool";
import { validateGenerationResult } from "./validation";
import { discoverDirectionalPackages } from "./packageSearch";

export const MAX_FITNESS_EVALUATIONS = 10_000;

export interface FitnessSearchDiagnostics {
  mode: "single" | "package";
  /** Actual fitness evaluations exclude one baseline and two holdout calls. */
  budget: number;
  attempts: number;
  evaluated: number;
  singleEvaluated: number;
  packageAttempts: number;
  packageEvaluated: number;
  /** Evaluated moves with at least one addition outside the initial single-card shortlist. */
  packageOutsideShortlist: number;
  /** Search-stage improvements, before the independent check of the whole list. */
  packageAccepted: number;
  /** Number of moves retained after the holdout check. */
  accepted: number;
  heldBefore: number;
  heldAfter: number;
  heldOutPassed: boolean | null;
  log: string[];
}

export interface FitnessSearchResult {
  entries: DeckEntry[];
  before: FitnessResult;
  after: FitnessResult;
  evaluated: number;
  accepted: number;
  log: string[];
  diagnostics: FitnessSearchDiagnostics;
}

function clone(entries: DeckEntry[]): DeckEntry[] {
  return entries.map((e) => ({ ...e }));
}

const isLand = (c: CardRecord) => c.typeLine.includes("Land");

export function fitnessSearch(
  start: DeckEntry[],
  ctx: {
    pool: CardRecord[];
    basics: CardRecord[];
    options: GenerateOptions;
    locked: Set<string>;
    targetAvgCmc: number;
    fitness: FitnessContext;
    iterations?: number;
    candidates?: number;
    seed?: number;
    mode?: "single" | "package";
    landFloor?: number;
    /** Minimum fraction of the starting deck score a swap may leave. */
    scoreGuard?: number;
  },
): FitnessSearchResult {
  const search = ctx.options.fitnessSearch;
  const mode = ctx.mode ?? search?.mode ?? "single";
  const rng = makeRng(ctx.seed ?? search?.seed ?? 1);
  const requested = ctx.iterations ?? search?.iterations ?? 250;
  const budget = Number.isSafeInteger(requested) && requested > 0 ? Math.min(requested, MAX_FITNESS_EVALUATIONS) : 0;
  const guard = ctx.scoreGuard ?? 0.9;
  let entries = clone(start);
  const scoring = {
    ...ctx.fitness,
    strategyScoring: (ctx.fitness.strategyScoring ?? ctx.options.strategyScoring) === true,
    trials: ctx.fitness.trials ?? 250,
    seed: ctx.fitness.seed ?? 5,
  };
  const evalFit = (list: DeckEntry[]) => deckFitness(list, scoring);
  const before = evalFit(entries);
  let best = before;
  // Goldfish cannot see what removal does, so answers are a constraint, not a term to trade away.
  const answerFloor = Math.min(before.playability.unrestrictedAnswerCopies, Math.ceil(0.22 * before.playability.nonlandCopies));
  const baseScore = deckScore(entries, ctx.options, ctx.targetAvgCmc).total;
  const locked = new Set([...ctx.locked, ...(ctx.fitness.locked ?? [])]);
  for (const e of start) if (e.quantityLocked) locked.add(e.card.oracleId);
  for (const e of ctx.options.focusEntries ?? []) locked.add(e.card.oracleId);
  for (const e of ctx.options.seedEntries ?? []) {
    if (e.quantityLocked || ctx.options.seedPolicy !== "inspiration") locked.add(e.card.oracleId);
  }
  // Preserve preferences already in the list; never require an absent preference.
  const preferred = new Set(ctx.options.preferEntries?.map(e => e.card.oracleId));
  const available = (c: CardRecord) => !locked.has(c.oracleId);
  const basics = buildPool(ctx.basics, ctx.options).filter(c => available(c) && isLand(c) && c.typeLine.includes("Basic"));
  const all = buildPool(ctx.pool, ctx.options)
    .filter(c => !isLand(c) && available(c))
    .map((c) => ({ c, s: cardScore(c, entries, ctx.options, ctx.targetAvgCmc) }))
    .filter((x) => Number.isFinite(x.s))
    .sort((a, b) => b.s - a.s || a.c.oracleId.localeCompare(b.c.oracleId))
    .map((x) => x.c);
  const ranked = all.slice(0, ctx.candidates ?? 90);
  const shortlist = new Set(ranked.map(c => c.oracleId));
  // Do not let the current deck's playsets crowd legal additions out of
  // bounded role buckets. Revalidate the *current* list again on each trial.
  const copies = new Map<string, number>();
  for (const { card, quantity } of start) copies.set(card.oracleId, (copies.get(card.oracleId) ?? 0) + quantity);
  const packages = mode === "package" && budget > 0
    ? discoverDirectionalPackages(
      all.filter(c => (copies.get(c.oracleId) ?? 0) < maxCopiesForCard(c, ctx.options.format)),
      start.filter(e => e.board === "main").map(e => e.card), Math.min(budget, 32))
    : [];

  // The generator already tuned the land count from curve and colour needs; stay within one of it.
  const landTotal = (list: DeckEntry[]) => list.filter((e) => e.board === "main" && isLand(e.card)).reduce((n, e) => n + e.quantity, 0);
  const startLands = landTotal(entries);
  const log: string[] = [];
  const signature = (list: DeckEntry[]) => JSON.stringify(list.filter(e => e.board === "main")
    .map(e => [e.card.oracleId, e.quantity]).sort());
  const seen = new Set([signature(start)]);
  const pick = <T>(items: T[]) => items[Math.floor(rng() * items.length)];
  let attempts = 0, evaluated = 0, accepted = 0;
  let packageAttempts = 0, packageEvaluated = 0, packageOutsideShortlist = 0, packageAccepted = 0;
  // Alternate with singles, at most three donor draws per package. Invalid
  // moves and duplicates cost attempts, not artificial fitness evaluations.
  while (evaluated < budget && attempts < 8 * budget) {
    const move = attempts % 2 === 0 && packageAttempts < 3 * packages.length
      ? packages[packageAttempts++ % packages.length] : undefined;
    attempts++;
    const trial = clone(entries);
    const donors = trial.filter(e => e.board === "main" && available(e.card) && !preferred.has(e.card.oracleId) &&
      (!isLand(e.card) || (!move && e.card.typeLine.includes("Basic"))) &&
      !move?.cards.some(c => c.oracleId === e.card.oracleId));
    const cuts: CardRecord[] = [];
    const adds: CardRecord[] = [];
    for (let slot = 0; slot < (move?.cards.length ?? 1); slot++) {
      const out = pick(donors.filter(e => e.quantity > 0));
      if (!out) break;
      const incoming = move ? move.cards[slot] :
        pick(!isLand(out.card) && basics.length && rng() < 0.2 ? basics : ranked);
      if (!incoming || incoming.oracleId === out.card.oracleId) break;
      out.quantity--;
      cuts.push(out.card);
      adds.push(incoming);
      const existing = trial.find(e => e.board === "main" && e.card.oracleId === incoming.oracleId);
      if (existing) existing.quantity++;
      else trial.push({ card: incoming, quantity: 1, board: "main" });
    }
    if (adds.length !== (move?.cards.length ?? 1)) continue;
    const cleaned = trial.filter((e) => e.quantity > 0);
    const lands = landTotal(cleaned);
    if (Math.abs(lands - startLands) > 1 || lands < (ctx.landFloor ?? 0)) continue;
    const key = signature(cleaned);
    if (seen.has(key) || !validateGenerationResult(cleaned, ctx.options).legal) continue;
    seen.add(key);
    evaluated++;
    if (move) {
      packageEvaluated++;
      if (adds.some(c => !shortlist.has(c.oracleId))) packageOutsideShortlist++;
    }
    const res = evalFit(cleaned);
    if (!Number.isFinite(res.total) || !(res.total > best.total + 0.002)) continue;
    if (res.playability.unrestrictedAnswerCopies < answerFloor) continue;
    const score = deckScore(cleaned, ctx.options, ctx.targetAvgCmc).total;
    if (!Number.isFinite(score) || !(score >= guard * baseScore)) continue;
    const why = move ? `package (${move.reason}) ` : "";
    const changes = cuts.map((c, i) => `-${c.name} +${adds[i].name}`).join(", ");
    log.push(`${why}${changes}: ${(best.total * 100).toFixed(1)}% -> ${(res.total * 100).toFixed(1)}%`);
    entries = cleaned;
    best = res;
    accepted++;
    if (move) packageAccepted++;
  }
  // Held-out check: keep the search result only if it also wins on fresh shuffles.
  const heldOut = (list: DeckEntry[]) => deckFitness(list, { ...scoring, trials: 1000, seed: scoring.seed + 1000 });
  const heldBefore = heldOut(start);
  const heldAfter = heldOut(entries);
  const heldOutPassed = accepted > 0 ? Number.isFinite(heldAfter.total) && heldAfter.total > heldBefore.total : null;
  if (heldOutPassed === false) {
    log.push(`reverted: held-out ${(heldBefore.total * 100).toFixed(1)}% -> ${(heldAfter.total * 100).toFixed(1)}%`);
    entries = clone(start);
    accepted = 0;
  }
  const diagnostics: FitnessSearchDiagnostics = {
    mode, budget, attempts, evaluated, singleEvaluated: evaluated - packageEvaluated,
    packageAttempts, packageEvaluated, packageOutsideShortlist, packageAccepted, accepted,
    heldBefore: heldBefore.total, heldAfter: heldAfter.total, heldOutPassed, log,
  };
  return { entries, before: heldBefore, after: heldOutPassed ? heldAfter : heldBefore, evaluated, accepted, log, diagnostics };
}
