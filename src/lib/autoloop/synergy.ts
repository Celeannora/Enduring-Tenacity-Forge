/**
 * synergy.ts: a plain-text check of whether a card feeds the deck's engine.
 *
 * Every tag comes from a pattern in the card's own rules text, so each match
 * can be shown to the user. A card never gets a tag from its name or its
 * popularity. This only decides which swaps are tried first; a swap is kept
 * only if it wins on fresh games.
 */
import type { CardRecord } from "../types";

export type SynergyTag = "lifegain" | "lifeloss";

const GAIN_PAYOFF = /whenever you gain life|when you gain life|each time you gain life/i;
const LOSS_PAYOFF = /whenever an opponent loses life|whenever a player loses life|whenever (?:one or more )?opponents? lose/i;
const GAIN_SOURCE = /\blifelink\b|you gain \d+ life|you gain life equal|gain(?:s)? (?:x|\d+) life|you gain that much life|you gain life/i;
const LOSS_SOURCE = /each opponent loses \d+ life|each opponent loses life|target (?:opponent|player) loses \d+ life|target opponent loses life|opponents? lose \d+ life|loses x life|loses that much life|deals? \d+ damage to each opponent|each opponent loses x life/i;

const text = (c: CardRecord) => (c.oracleText ?? "").replace(/\([^)]*\)/g, " ");

/** What a card needs from the rest of the deck. */
export function needsOf(card: CardRecord): Set<SynergyTag> {
  const t = text(card), out = new Set<SynergyTag>();
  if (GAIN_PAYOFF.test(t)) out.add("lifegain");
  if (LOSS_PAYOFF.test(t)) out.add("lifeloss");
  return out;
}

/** What a card supplies to the rest of the deck. */
export function givesOf(card: CardRecord): Set<SynergyTag> {
  const t = text(card), out = new Set<SynergyTag>();
  if (GAIN_SOURCE.test(t)) out.add("lifegain");
  if (LOSS_SOURCE.test(t)) out.add("lifeloss");
  return out;
}

export interface SynergyMatch { tags: SynergyTag[]; reason: string }

/**
 * Does `card` supply something the engine cards (the seeds) need?
 * Returns null when it does not.
 */
export function feedsEngine(card: CardRecord, seeds: readonly CardRecord[]): SynergyMatch | null {
  const needs = new Map<SynergyTag, string>();
  for (const s of seeds) for (const n of needsOf(s)) if (!needs.has(n)) needs.set(n, s.name);
  const hits: SynergyTag[] = [];
  const bits: string[] = [];
  for (const g of givesOf(card)) {
    const by = needs.get(g);
    if (!by) continue;
    hits.push(g);
    bits.push(g === "lifegain" ? `gains life for ${by}` : `makes opponents lose life for ${by}`);
  }
  return hits.length ? { tags: hits, reason: bits.join(" and ") } : null;
}
