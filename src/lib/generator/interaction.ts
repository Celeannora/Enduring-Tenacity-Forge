/**
 * Name-free interaction model. Everything is derived from oracle text, type
 * line and mana value, so it applies to any card in any format.
 */
import type { CardRecord } from "../types";
import type { DeckEntry } from "../legality";
import { answerCoverage, isNarrowAnswer } from "./playability";

export type InteractionKind = "spot" | "edict" | "sweeper" | "counter" | "none";

export interface InteractionInfo {
  kind: InteractionKind;
  instant: boolean;
  cmc: number;
}

/** Aggregate matchup features of the field the deck will face. All shares are 0-1. */
export interface MetaProfile {
  /** Meta-weighted density of cheap (MV <= 2) creatures: how fast the field applies pressure. */
  pressure: number;
  /** Meta-weighted share of creature copies that carry ward, hexproof or protection. */
  protectedShare: number;
  /** Meta-weighted share of creature copies with toughness <= 2 (sweeper targets). */
  lowToughnessShare: number;
  /** Fraction of the field's meta share whose lists could be resolved to card data. */
  resolvedShare: number;
}

const SWEEPER = /(?:creatures your opponents control|all creatures|each creature|each other creature) get -[\dx]+\/-(?:[1-9]\d*|x)\b|(?:destroy|exile) all (?:(?:tapped|untapped|other|attacking|nonland|non-[a-z]+)\s+)?(?:artifacts and )?creatures|deals? [\dx]+ damage to each creature/;
const SPOT = /(?:destroy|exile) target [^.]*?\b(?:creature|nonland permanent|permanent)\b(?! you control)|target creature (?!you control)[^.]*?gets? -(?:[2-9]|x)\/-(?:[2-9]|x)|deals? (?:[2-9]|\d{2,}|x) damage to (?:target creature|any target|target creature or planeswalker)/;
const EDICT = /(?:target opponent|each opponent|target player) sacrifices (?:a|an|another) [^.]*creature/;
const COUNTER = /counter target [^.]*spell/;
const SELF_DRAIN = /\byou lose [\dx]+ life\b|\bpay [\dx]+ life\b/;

const cache = new Map<string, InteractionInfo>();

export function classifyInteraction(card: CardRecord): InteractionInfo {
  const key = `${card.oracleId}:${card.cmc}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const text = (card.oracleText ?? "").toLowerCase();
  let kind: InteractionKind = "none";
  if (!card.typeLine.includes("Land")) {
    if (COUNTER.test(text)) kind = "counter";
    else if (SWEEPER.test(text)) kind = "sweeper";
    else if (SPOT.test(text)) kind = "spot";
    else if (EDICT.test(text)) kind = "edict";
  }
  // Face-aware: only the front face's type and keywords decide timing. An Adventure
  // instant half attached to a creature does not make the creature's ETB instant-speed.
  const frontType = card.typeLine.split("//")[0];
  const ownsTiming = card.typeLine.includes("//") && /adventure/i.test(card.typeLine) ? false : true;
  const instant = /\binstant\b/i.test(frontType) || (ownsTiming && /\bflash\b/i.test(text));
  const actCost = kind !== "none" ? /\{(\d+)\}[^:\n]*:\s*[^\n]*(?:destroy|exile|counter|deals? \d+ damage)/.exec(text) : null;
  const effectiveCmc = actCost ? card.cmc + Number(actCost[1]) : card.cmc;
  const info = { kind, instant, cmc: effectiveCmc };
  cache.set(key, info);
  return info;
}

/** 0 when the card is not interaction; roughly 0.2-1.5 otherwise. Faster, instant, untargeted-by-ward answers rank higher. */
export function interactionValue(card: CardRecord, profile?: MetaProfile): number {
  const info = classifyInteraction(card);
  if (info.kind === "none") return 0;
  if (info.kind === "sweeper" && info.cmc > 6) return 0;
  const base = info.kind === "spot" ? 1 : info.kind === "sweeper" ? 0.9 : info.kind === "counter" ? 0.7 : 0.55;
  const speed = info.cmc <= 2 ? 1.25 : info.cmc === 3 ? 1 : info.cmc === 4 ? 0.75 : 0.45;
  const instant = info.instant ? 1.15 : 1;
  const wardDiscount = info.kind === "spot" ? 1 - 0.5 * (profile?.protectedShare ?? 0) : 1;
  return base * speed * instant * wardDiscount * answerCoverage(card);
}

export function isCheapInteraction(card: CardRecord): boolean {
  const info = classifyInteraction(card);
  if (info.kind === "none") return false;
  return info.cmc <= 2 || (info.instant && info.cmc <= 3);
}

export function hasSelfDrain(card: CardRecord): boolean {
  return SELF_DRAIN.test((card.oracleText ?? "").toLowerCase());
}

/** Score added to a candidate in a field that pressures the player; negative for self-inflicted life loss. */
export function interactionScoreTerm(card: CardRecord, profile?: MetaProfile): number {
  if (!profile || profile.resolvedShare < 0.5) return 0;
  const pressure = Math.min(1, profile.pressure);
  let term = 30 * interactionValue(card, profile) * pressure;
  if (hasSelfDrain(card)) term -= 10 * pressure;
  return term;
}

export function isInstantInteraction(card: CardRecord): boolean {
  const info = classifyInteraction(card);
  return info.kind !== "none" && info.kind !== "edict" && info.instant;
}

export function isEarlySweeper(card: CardRecord): boolean {
  const info = classifyInteraction(card);
  if (info.kind !== "sweeper" || info.cmc > 4) return false;
  // Exclude Spree/kicker cards whose sweeper mode requires +3 or more extra mana.
  if (/\+\s*\{[3-9]/.test(card.oracleText ?? "")) return false;
  return true;
}

export interface InteractionCounts {
  total: number;
  cheap: number;
  /** Copies of instant-speed (or flash) removal that can answer a creature on the opponent's turn. */
  instant: number;
  /** Copies of sweepers castable by turn 4. */
  sweeper: number;
}

/** Copies of interaction cards, cheap interaction, instant-speed answers and early sweepers in a deck. */
export function countInteraction(entries: DeckEntry[]): InteractionCounts {
  const out: InteractionCounts = { total: 0, cheap: 0, instant: 0, sweeper: 0 };
  for (const e of entries) {
    // Answers that reach under 60% of a generic threat distribution (for example
    // "mana value 2 or less") do not count toward the floors: they are dead cards
    // against anything bigger, however cheap they look on paper.
    if (e.board !== "main" || interactionValue(e.card) <= 0 || isNarrowAnswer(e.card)) continue;
    out.total += e.quantity;
    if (isCheapInteraction(e.card)) out.cheap += e.quantity;
    if (isInstantInteraction(e.card)) out.instant += e.quantity;
    if (isEarlySweeper(e.card)) out.sweeper += e.quantity;
  }
  return out;
}

/**
 * Interaction copies a deck should hold given how hard the field pressures it.
 * Total 8-14 and cheap 5-8 by pressure; instant-speed share is 40% of the total
 * (answers that trade on the opponent's turn); early sweepers are wanted only
 * when most of the field's creatures have toughness <= 2.
 */
export function interactionTarget(profile?: MetaProfile, archetype?: string, deckSize = 60): InteractionCounts | null {
  if (!profile || profile.resolvedShare < 0.5) return null;
  const pressure = Math.min(1, profile.pressure);
  if (pressure < 0.15) return null;
  // Decks that win by racing or assembling a plan spend fewer slots on answers;
  // control decks spend more. Sizes scale linearly from the 60-card baseline.
  const share = ARCHETYPE_ANSWER_SHARE[archetype ?? ""] ?? 1;
  const scale = share * (deckSize / 60);
  const total = Math.round((8 + 6 * pressure) * scale);
  return {
    total,
    cheap: Math.min(total, Math.round((5 + 3 * pressure) * scale)),
    instant: Math.round(total * 0.4),
    sweeper: profile.lowToughnessShare >= 0.5 && share >= 0.9 ? 2 : 0,
  };
}

/** Relative number of answer slots by archetype label (Midrange = 1). */
export const ARCHETYPE_ANSWER_SHARE: Record<string, number> = {
  Aggro: 0.55,
  Ramp: 0.65,
  Combo: 0.75,
  Tempo: 0.9,
  Midrange: 1,
  Control: 1.3,
};
