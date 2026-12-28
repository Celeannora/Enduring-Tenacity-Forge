/**
 * Fitness-driven local search. Starting from a generated deck, repeatedly tries
 * one-for-one swaps (including spell <-> basic land to tune land count) and
 * keeps a swap only when modelled fitness rises and the deck-score guard holds.
 * Seed/focus cards (locked) are never removed. Deterministic given a seed;
 * all candidates come from the pool and are chosen by text-derived value only.
 */
import type { CardRecord } from "../types";
import type { DeckEntry } from "../legality";
import { maxCopiesForCard } from "../legality";
import { isCardLegalInFormat } from "../formats";
import { makeRng } from "./optimizer";
import { deckFitness, type FitnessContext, type FitnessResult } from "./fitness";
import { deckScore, cardScore } from "./weights";
import type { GenerateOptions } from "./types";

export interface FitnessSearchResult {
  entries: DeckEntry[];
  before: FitnessResult;
  after: FitnessResult;
  evaluated: number;
  accepted: number;
  log: string[];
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
    /** Minimum fraction of the starting deck score a swap may leave. */
    scoreGuard?: number;
  },
): FitnessSearchResult {
  const rng = makeRng(ctx.seed ?? 1);
  const iterations = ctx.iterations ?? 250;
  const guard = ctx.scoreGuard ?? 0.9;
  let entries = clone(start);
  const evalFit = (list: DeckEntry[]) => deckFitness(list, { ...ctx.fitness, trials: ctx.fitness.trials ?? 250, seed: ctx.fitness.seed ?? 5 });
  const before = evalFit(entries);
  let best = before;
  // Goldfish cannot see what removal does, so answers are a constraint, not a term to trade away.
  const answerFloor = Math.min(before.playability.unrestrictedAnswerCopies, Math.ceil(0.22 * before.playability.nonlandCopies));
  const baseScore = deckScore(entries, ctx.options, ctx.targetAvgCmc).total;
  const inDeck = (list: DeckEntry[], id: string) => list.find((e) => e.board === "main" && e.card.oracleId === id);

  // Candidate shortlist: legal, in-colour spells ranked by generator value against the starting deck.
  const ranked = ctx.pool
    .filter((c) => !isLand(c) && isCardLegalInFormat(c, ctx.options.format))
    .map((c) => ({ c, s: cardScore(c, entries, ctx.options, ctx.targetAvgCmc) }))
    .filter((x) => Number.isFinite(x.s))
    .sort((a, b) => b.s - a.s || a.c.oracleId.localeCompare(b.c.oracleId))
    .slice(0, ctx.candidates ?? 90)
    .map((x) => x.c);

  // The generator already tuned the land count from curve and colour needs; stay within one of it.
  const landTotal = (list: DeckEntry[]) => list.filter((e) => e.board === "main" && isLand(e.card)).reduce((n, e) => n + e.quantity, 0);
  const startLands = landTotal(entries);
  const log: string[] = [];
  let accepted = 0;
  let evaluated = 0;
  for (let i = 0; i < iterations; i++) {
    const main = entries.filter((e) => e.board === "main");
    const removable = main.filter((e) => !ctx.locked.has(e.card.oracleId) && e.quantity > 0 && (!isLand(e.card) || e.card.typeLine.includes("Basic")));
    if (removable.length === 0) break;
    const out = removable[Math.floor(rng() * removable.length)];
    const wantLand = !isLand(out.card) && rng() < 0.2; // spell -> basic land
    let incoming: CardRecord | undefined;
    if (isLand(out.card)) {
      incoming = ranked[Math.floor(rng() * ranked.length)];
    } else if (wantLand) {
      incoming = ctx.basics.length ? ctx.basics[Math.floor(rng() * ctx.basics.length)] : undefined;
    } else {
      incoming = ranked[Math.floor(rng() * ranked.length)];
    }
    if (!incoming || incoming.oracleId === out.card.oracleId || ctx.locked.has(incoming.oracleId)) continue;
    const have = inDeck(entries, incoming.oracleId)?.quantity ?? 0;
    if (!incoming.typeLine.includes("Basic") && have >= Math.min(4, maxCopiesForCard(incoming, ctx.options.format))) continue;
    const trial = clone(entries);
    const o = trial.find((e) => e.board === "main" && e.card.oracleId === out.card.oracleId);
    if (!o) continue;
    o.quantity -= 1;
    const existing = inDeck(trial, incoming.oracleId);
    if (existing) existing.quantity += 1;
    else trial.push({ card: incoming, quantity: 1, board: "main" });
    const cleaned = trial.filter((e) => e.quantity > 0);
    if (Math.abs(landTotal(cleaned) - startLands) > 1) continue;
    evaluated++;
    const res = evalFit(cleaned);
    if (res.total <= best.total + 0.002) continue;
    if (res.playability.unrestrictedAnswerCopies < answerFloor) continue;
    if (deckScore(cleaned, ctx.options, ctx.targetAvgCmc).total < guard * baseScore) continue;
    log.push(`-${out.card.name} +${incoming.name}: ${(best.total * 100).toFixed(1)}% -> ${(res.total * 100).toFixed(1)}%`);
    entries = cleaned;
    best = res;
    accepted++;
  }
  // Held-out check: keep the search result only if it also wins on fresh shuffles.
  const heldOut = (list: DeckEntry[]) => deckFitness(list, { ...ctx.fitness, trials: 1000, seed: (ctx.fitness.seed ?? 5) + 1000 });
  const heldBefore = heldOut(start);
  const heldAfter = heldOut(entries);
  if (accepted > 0 && heldAfter.total <= heldBefore.total) {
    log.push(`reverted: held-out ${(heldBefore.total * 100).toFixed(1)}% -> ${(heldAfter.total * 100).toFixed(1)}%`);
    return { entries: clone(start), before: heldBefore, after: heldBefore, evaluated, accepted: 0, log };
  }
  return { entries, before: heldBefore, after: heldAfter, evaluated, accepted, log };
}
