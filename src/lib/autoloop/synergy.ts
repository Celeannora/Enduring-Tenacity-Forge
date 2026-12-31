/**
 * synergy.ts: a plain-text check of whether a card feeds the deck's engine.
 *
 * Every tag comes from a pattern in the card's own rules text, so each match
 * can be shown to the user. A card never gets a tag from its name or its
 * popularity. This only decides which swaps are tried first; a swap is kept
 * only if it wins on fresh games.
 */
import type { CardRecord } from "../types";
import {
  axisLinks,
  axisPhrase,
  buildSynergyProfile,
  type CardSynergyProfile,
  type MechanicAxis,
} from "../generator/synergyModel";

export type SynergyTag = "lifegain" | "lifeloss" | Exclude<MechanicAxis, "lifegain">;

const GAIN_PAYOFF = /whenever you gain life|when you gain life|each time you gain life/i;
const LOSS_PAYOFF = /whenever an opponent loses life|whenever a player loses life|whenever (?:one or more )?opponents? lose/i;
const GAIN_SOURCE = /\blifelink\b|you gain \d+ life|you gain life equal|gain(?:s)? (?:x|\d+) life|you gain that much life|you gain life/i;
const LOSS_SOURCE = /each opponent loses \d+ life|each opponent loses life|target (?:opponent|player) loses \d+ life|target opponent loses life|opponents? lose \d+ life|loses x life|loses that much life|deals? \d+ damage to each opponent|each opponent loses x life/i;

const text = (c: CardRecord) => (c.oracleText ?? "").replace(/\([^)]*\)/g, " ");

function safeProfile(card: CardRecord): CardSynergyProfile {
  return buildSynergyProfile({
    ...card,
    oracleText: text(card),
    typeLine: card.typeLine ?? "",
    cmc: card.cmc ?? 0,
    keywordsJson: card.keywordsJson ?? "[]",
  });
}

/** What a card needs from the rest of the deck. */
export function needsOf(card: CardRecord): Set<SynergyTag> {
  const t = text(card), out = new Set<SynergyTag>();
  if (GAIN_PAYOFF.test(t)) out.add("lifegain");
  if (LOSS_PAYOFF.test(t)) out.add("lifeloss");
  const profile = safeProfile(card);
  for (const axis of profile.payoffTags) {
    if (axis === "lifegain") continue;
    out.add(axis);
  }
  return out;
}

/** What a card supplies to the rest of the deck. */
export function givesOf(card: CardRecord): Set<SynergyTag> {
  const t = text(card), out = new Set<SynergyTag>();
  if (GAIN_SOURCE.test(t)) out.add("lifegain");
  if (LOSS_SOURCE.test(t)) out.add("lifeloss");
  const profile = safeProfile(card);
  for (const axis of profile.sourceTags) {
    if (axis === "lifegain") continue;
    out.add(axis);
  }
  return out;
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
  const cardProfile = safeProfile(card);
  const seedProfiles = seeds.map((s) => ({ seed: s, profile: safeProfile(s), needs: needsOf(s), gives: givesOf(s) }));
  const hits: SynergyTag[] = [];
  const bits: string[] = [];

  for (const g of givesOf(card)) {
    const match = seedProfiles.find(({ needs, profile }) => {
      if (!needs.has(g)) return false;
      if (g === "typal") return axisLinks("typal", cardProfile, profile);
      return true;
    });
    if (!match) continue;
    hits.push(g);
    bits.push(describeTagReason(g, match.seed.name, false));
  }

  // Bidirectional payoff check: if the card's own payoff needs are supplied by a seed
  // (e.g. a donate seed supplying permanents, or a lifegain enabler seed like Authority of the Consuls
  // feeding a lifegain payoff creature), recognise the synergy link.
  if (hits.length === 0) {
    for (const n of needsOf(card)) {
      const donorSeed = seedProfiles.find(({ gives, profile }) => {
        if (!gives.has(n)) return false;
        if (n === "typal") return axisLinks("typal", profile, cardProfile);
        return true;
      });
      if (!donorSeed) continue;
      hits.push(n);
      if (n === "donate") {
        bits.push(describeTagReason("donate", donorSeed.seed.name, true));
      } else {
        bits.push(`rewards ${n === "lifegain" ? "lifegain" : n === "lifeloss" ? "lifeloss" : axisPhrase(n)} from ${donorSeed.seed.name}`);
      }
    }
  }

  return hits.length ? { tags: hits, reason: bits.join(" and ") } : null;
}
