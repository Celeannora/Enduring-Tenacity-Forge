/**
 * powerScore.ts — Raw card quality signal (0–40)
 *
 * Two sources, in priority order:
 *  1. Real competitive signal (`competitivePower`) when the card appears in the
 *     bundled top-decklist snapshot — this is the trustworthy anchor.
 *  2. Heuristic fallback (EDHREC rank, rarity, game_changer flag, cmc, type line)
 *     for cards with no competitive data (new/fringe cards).
 *
 * NOTE: EDHREC rank is Commander popularity, not constructed power; it remains a
 * weak *fallback-only* prior. Once the competitive snapshot has broad coverage,
 * the heuristic should matter only at the margins.
 */

import type { CardRecord } from "./types";
import { getFormatRules, type ConstructedFormat } from "./formats";

/**
 * Blend weight for the competitive signal when it is available. The heuristic is
 * kept as a small smoother/tiebreaker so two staples with identical play data
 * still order sensibly by curve/type.
 */
const COMPETITIVE_BLEND = 0.8;

/**
 * Appearing in an aggregated winning-deck sample is itself evidence of
 * constructed viability. In 60-card formats that evidence becomes a floor, so a
 * card the metagame actually plays can never rank below an unproven card that
 * only has Commander popularity behind it. Without this floor the corrupted
 * `copiesAvg` values in the bundled snapshot (average of 1 copy for ~96% of
 * entries, because the refresh parser discarded decklist quantities) push real
 * staples *below* unplayed mythics.
 */
const PRESENCE_FLOOR = 18;

/**
 * Ceiling for a card with no competitive data at all in a 60-card format. The
 * fallback heuristic still orders unknown cards sensibly among themselves, but
 * cannot outrank the proven-play floor above.
 */
const ABSENT_COMPETITIVE_CAP = 14;

/** Singleton formats (Commander, Brawl) where EDHREC rank is a real signal. */
export function isSingletonFormat(format?: ConstructedFormat): boolean {
  return getFormatRules(format).maxCopies === 1;
}

/**
 * Returns a raw power score 0–40. Higher = stronger card in isolation.
 *
 * @param card - The card to score.
 * @param competitivePower - Optional 0–40 competitive signal (from
 *   `competitivePower.getCompetitivePower`). When provided (non-null), it
 *   dominates the score; the heuristic acts only as a minor smoother. When
 *   omitted/null, the pure heuristic is used (backwards-compatible).
 */
export function computePowerScore(
  card: CardRecord,
  competitivePower?: number | null,
  format?: ConstructedFormat,
): number {
  const hasCompetitive = competitivePower != null && Number.isFinite(competitivePower);

  // 60-card constructed: proven play orders above unproven popularity, in both
  // directions (floor for cards the metagame plays, cap for cards it does not).
  // Only when a format is actually supplied: the one- and two-argument forms
  // keep their original format-agnostic semantics for existing callers.
  if (format !== undefined && !isSingletonFormat(format)) {
    if (hasCompetitive) {
      const heuristic = computeConstructedHeuristicPowerScore(card);
      const blended = COMPETITIVE_BLEND * (competitivePower as number) + (1 - COMPETITIVE_BLEND) * heuristic;
      return round1(Math.min(40, Math.max(0, Math.max(blended, PRESENCE_FLOOR))));
    }
    return round1(Math.min(ABSENT_COMPETITIVE_CAP, computeConstructedHeuristicPowerScore(card)));
  }

  const heuristic = computeHeuristicPowerScore(card);
  if (hasCompetitive) {
    const blended = COMPETITIVE_BLEND * (competitivePower as number) + (1 - COMPETITIVE_BLEND) * heuristic;
    return round1(Math.min(40, Math.max(0, blended)));
  }
  return heuristic;
}

/**
 * Constructed (60-card) power heuristic for cards lacking competitive data.
 *
 * Deliberately excludes EDHREC rank and the `game_changer` flag: both are
 * Commander-popularity signals, and in a 60-card format they select staples of a
 * different format. Rarity, curve efficiency and card type remain, because they
 * are format-neutral and still order unknown cards sensibly.
 */
export function computeConstructedHeuristicPowerScore(card: CardRecord): number {
  let score = 0;

  if (card.rarity === "mythic") score += 10;
  else if (card.rarity === "rare") score += 7;
  else if (card.rarity === "uncommon") score += 4;
  else score += 1;

  const tl = card.typeLine ?? "";
  const isCreature = tl.includes("Creature");
  const isInstant = tl.includes("Instant");
  const isSorcery = tl.includes("Sorcery");

  if (card.cmc <= 2 && (isCreature || isInstant)) score += 4;
  else if (card.cmc <= 3 && (isCreature || isSorcery)) score += 2;

  if (tl.includes("Planeswalker")) score += 4;

  return Math.min(40, score);
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

/**
 * Pure heuristic power score 0–40 (no competitive data). Exported for tests and
 * for callers that explicitly want the data-free signal.
 */
export function computeHeuristicPowerScore(card: CardRecord): number {
  let score = 0;

  // Game changer flag (Wizards curated)
  if (card.gameChanger === 1) score += 12;

  // Rarity tier
  if (card.rarity === "mythic") score += 10;
  else if (card.rarity === "rare") score += 7;
  else if (card.rarity === "uncommon") score += 4;
  else score += 1; // common

  // EDHREC rank (lower = more played = stronger signal)
  if (card.edhrecRank != null) {
    if (card.edhrecRank < 500)        score += 12;
    else if (card.edhrecRank < 2000)  score += 9;
    else if (card.edhrecRank < 5000)  score += 6;
    else if (card.edhrecRank < 10000) score += 3;
  }

  // CMC efficiency bonus: low-cost cards with relevant types score higher
  const tl = card.typeLine ?? "";
  const isCreature = tl.includes("Creature");
  const isInstant  = tl.includes("Instant");
  const isSorcery  = tl.includes("Sorcery");

  if (card.cmc <= 2 && (isCreature || isInstant)) score += 4;
  else if (card.cmc <= 3 && (isCreature || isSorcery)) score += 2;

  // Planeswalkers are generically powerful
  if (tl.includes("Planeswalker")) score += 4;

  return Math.min(40, score);
}
