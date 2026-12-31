/**
 * replacements.ts — New cards to try in place of an underperformer.
 *
 * Candidates come from the local card database through the synergy
 * recommender (same colours, legal in the format, scored against the rest of
 * the deck), then are filtered to cards that do the same job at a similar
 * mana value as the card being cut. Cards that already lost a head-to-head
 * test for this deck are left out.
 */
import type { CardRecord } from "../types";
import type { DeckEntry } from "../legality";
import { assignRoles, type CardRole } from "../roles";
import { recommendSynergyCards, type SynergyCandidate } from "../analysis/synergyRecommender";

export interface Replacement {
  card: CardRecord;
  score: number;
  why: string;
}

const JOB: Partial<Record<CardRole, string>> = {
  Beater: "threat", EvasiveThreat: "threat", Finisher: "threat", Planeswalker: "threat",
  Removal: "interaction", Counterspell: "interaction", Bounce: "interaction", Discard: "interaction", BoardWipe: "interaction",
  ValueEngine: "value", CardDraw: "value",
};

function jobsOf(card: CardRecord): Set<string> {
  const jobs = new Set<string>();
  for (const r of assignRoles(card)) { const j = JOB[r]; if (j) jobs.add(j); }
  if (card.typeLine.includes("Creature")) jobs.add("threat");
  return jobs;
}

const isLand = (c: CardRecord) => /\bLand\b/.test(c.typeLine.split(" // ")[0]);

/** Rank recommender candidates as replacements for `cut`. Pure; exported for tests. */
export function rankReplacements(cut: CardRecord, candidates: readonly SynergyCandidate[], exclude: ReadonlySet<string>, limit = 3): Replacement[] {
  const want = jobsOf(cut);
  const out: Replacement[] = [];
  for (const c of candidates) {
    if (exclude.has(c.card.oracleId) || isLand(c.card)) continue;
    const mvGap = Math.abs((c.card.cmc ?? 0) - (cut.cmc ?? 0));
    if (mvGap > 1) continue;
    const jobs = jobsOf(c.card);
    const shared = [...want].filter((j) => jobs.has(j));
    if (want.size > 0 && shared.length === 0) continue;
    const score = c.score + shared.length * 3 - mvGap * 2;
    const job = shared[0] ?? "spell";
    const reason = c.reasons[0]?.replace(/\.$/, "") ?? "fits your colours";
    out.push({ card: c.card, score, why: `Same job (${job}), MV ${c.card.cmc}. ${reason}.` });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, limit);
}

/**
 * Find up to `limit` replacements for each card in `cuts`. One recommender
 * pass over the database serves every cut.
 */
export async function findReplacements(
  cuts: readonly CardRecord[],
  main: readonly DeckEntry[],
  options: { format: string; exclude: ReadonlySet<string>; limit?: number; cardPool?: readonly CardRecord[] },
): Promise<Map<string, Replacement[]>> {
  const result = new Map<string, Replacement[]>();
  if (cuts.length === 0) return result;
  const cutIds = new Set(cuts.map((c) => c.oracleId));
  const deckIds = new Set(main.map((e) => e.card.oracleId));
  // The rest of the deck's spells are the seeds: candidates must fit with what stays.
  const seeds = [...new Map(main.filter((e) => e.board === "main" && !cutIds.has(e.card.oracleId) && !isLand(e.card)).map((e) => [e.card.oracleId, e.card])).values()]
    .sort((a, b) => b.cmc - a.cmc).slice(0, 16);
  const maxCmc = Math.max(...cuts.map((c) => c.cmc ?? 0)) + 1;
  const rec = await recommendSynergyCards(seeds, {
    limit: 400,
    maxCmc,
    excludeOracleIds: new Set([...deckIds, ...options.exclude]),
    legalityFormat: options.format,
    cardPool: options.cardPool,
  });
  const taken = new Set<string>();
  for (const cut of cuts) {
    const picks = rankReplacements(cut, rec.candidates, new Set([...options.exclude, ...deckIds, ...taken]), options.limit ?? 3);
    // Spread the top picks so two cuts do not get the same first choice.
    if (picks[0]) taken.add(picks[0].card.oracleId);
    result.set(cut.oracleId, picks);
  }
  return result;
}
