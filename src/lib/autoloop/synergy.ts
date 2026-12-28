/**
 * synergy.ts: a plain-text check of whether a card feeds the deck's engine.
 *
 * Every tag comes from a pattern in the card's own rules text, so each match
 * can be shown to the user. A card never gets a tag from its name or its
 * popularity. This only decides which swaps are tried first; a swap is kept
 * only if it wins on fresh games.
 */
import type { CardRecord } from "../types";
import { axisPhrase } from "../generator/synergyModel";
import { cardSemantics, semanticLinks, type SemanticAxis } from "../cardSemantics";

export type SynergyTag = SemanticAxis;

/** What a card needs from the rest of the deck. */
export function needsOf(card: CardRecord): Set<SynergyTag> {
  return new Set(cardSemantics(card).events.filter(e => e.role !== "source" && !e.triggerDoubler).map(e => e.axis));
}

/** What a card supplies to the rest of the deck. */
export function givesOf(card: CardRecord): Set<SynergyTag> {
  return new Set(cardSemantics(card).events.filter(e => e.role === "source").map(e => e.axis));
}

export interface SynergyMatch { tags: SynergyTag[]; reason: string }

function describeTagReason(tag: SynergyTag, seedName: string, reverse = false): string {
  if (tag === "lifegain") return `gains life for ${seedName}`;
  if (tag === "lifeloss") return `makes opponents lose life for ${seedName}`;
  if (tag === "donate") {
    return reverse ? `gives ${seedName} a punishing permanent to donate` : `donates permanents for ${seedName}`;
  }
  return `supplies ${axisPhrase(tag)} for ${seedName}`;
}

/**
 * Does `card` supply something the engine cards (the seeds) need?
 * Returns null when it does not.
 */
export function feedsEngine(card: CardRecord, seeds: readonly CardRecord[]): SynergyMatch | null {
  const hits: SynergyTag[] = [];
  const bits: string[] = [];
  for (const seed of seeds) {
    for (const effect of semanticLinks(card, seed)) {
      if (hits.includes(effect.axis)) continue;
      hits.push(effect.axis);
      bits.push(effect.triggerDoubler ? "supplies an eligible creature trigger for " + seed.name :
        describeTagReason(effect.axis, seed.name));
    }
    // Donors and amplifiers also work when the recipient is the proposed card.
    for (const effect of semanticLinks(seed, card)) {
      if (effect.role !== "amplifier" && effect.axis !== "donate") continue;
      // A creature can both enter and double a trigger. Keep one axis, but
      // don't let the entry explanation overwrite the conditional benefit.
      if (!hits.includes(effect.axis)) hits.push(effect.axis);
      const reason = effect.axis === "donate" ? describeTagReason(effect.axis, seed.name, true) :
        effect.triggerDoubler ? "conditionally doubles an eligible trigger of " + seed.name :
        "amplifies " + effect.axis + " from " + seed.name;
      if (!bits.includes(reason)) bits.push(reason);
    }
  }

  return hits.length ? { tags: hits, reason: bits.join(" and ") } : null;
}
