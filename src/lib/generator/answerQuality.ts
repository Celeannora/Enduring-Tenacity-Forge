import type { CardRecord } from "../types";
import { classifyInteraction, type MetaProfile } from "./interaction";
import { answerCoverage } from "./playability";

/**
 * Detailed rating used only to rank removal against other removal, after the
 * deck is built. Feeding it into general card scoring was tested and rejected:
 * it raised the number of answers and cut threats, and the decks won less.
 */
const ANSWER_EFFECT = /destroy|exile (?:target|all)|deals? [\dx]+ damage|gets? -[\dx]+\/-|sacrifices? (?:a|an) [^.]*creature|counter target/;
const symbolsValue = (cost: string) => [...cost.matchAll(/\{([^}]+)\}/g)].reduce((n, [, s]) => n + (/^\d+$/.test(s) ? Number(s) : s === "t" || s === "q" ? 0 : 1), 0);

/**
 * Mana an answer really costs. A one-mana artifact whose removal needs seven
 * more mana, a Spree mode, or "sacrifice a creature or pay {3}" is not cheap.
 */
export function answerCost(card: CardRecord): { cmc: number; sideEffect: number } {
  const text = (card.oracleText ?? "").toLowerCase();
  const lines = text.replace(/\([^)]*\)/g, "").split("\n");
  let cmc = card.cmc;
  // Any line that answers without its own price means the printed cost is enough.
  const prices = lines.filter((l) => ANSWER_EFFECT.test(l) && !/^as an additional cost/.test(l)).map((l) => {
    const mode = /^\+ ((?:\{[^}]+\})+) —/.exec(l);
    if (mode) return symbolsValue(mode[1]);
    const ability = /^((?:\{[^}]+\})+)[^:"]*:/.exec(l);
    return ability ? symbolsValue(ability[1]) : 0;
  });
  if (prices.length) cmc += Math.min(...prices);
  let sideEffect = 1;
  const extra = lines.find((l) => /^as an additional cost to cast this spell/.test(l));
  if (extra && !/you may/.test(extra)) {
    const pay = /or pay ((?:\{[^}]+\})+)/.exec(extra);
    if (pay) cmc += symbolsValue(pay[1]);
    else if (/or pay \d+ life|pay \d+ life or/.test(extra)) sideEffect = 0.85;
    else if (/sacrifice|discard/.test(extra)) sideEffect = 0.6;
  }
  // X spells need X spent before they kill anything worth a card.
  if (/\{x\}/i.test(card.manaCost ?? "") && /deals? x damage|-x\/-x|(?:mana value|toughness|power) x/.test(text)) cmc += 3;
  // Answers that also gain life or can finish the opponent still matter when there is nothing to kill.
  if (lines.some((l) => ANSWER_EFFECT.test(l) && /\byou gain (?:\d+|x) life/.test(l))) sideEffect *= 1.1;
  if (/damage to any target/.test(text)) sideEffect *= 1.05;
  // Handing the opponent a land, a card or a body gives back part of the trade.
  if (/(?:its|that (?:creature|permanent)'s) controller (?:may search[^.]*land|draws|creates)/.test(text)) sideEffect *= 0.85;
  return { cmc, sideEffect };
}

const COLOR_WORD = "white|blue|black|red|green";

/** Share of likely targets the answer handles, including limits the coarse coverage rating ignores. */
function answerReach(card: CardRecord, t: string): number {
  let cov = answerCoverage(card);
  const mv = /mana value \d+ or less/.test(t);
  // Colour-limited removal is blank against most of the field.
  if (new RegExp(`target (?:${COLOR_WORD}) (?:or (?:${COLOR_WORD}) )?(?:creature|permanent)|that's (?:${COLOR_WORD})\\b`).test(t)) cov *= 0.45;
  // "Power 4 or greater" misses the early creatures a deck most needs to answer.
  const atLeast = /(?:mana value|power|toughness) (\d+) or greater/.exec(t);
  if (!mv && atLeast) cov *= Math.max(0.2, Math.min(1, (7 - Number(atLeast[1])) / 6));
  if (/^enchant (?:artifact|equipment|vehicle)[^.\n]* you control/m.test(t)) cov *= 0.6;
  // Small damage and shrink effects stop early creatures but not the cards that win later.
  if (!/(?:destroy|exile) (?:target|all|up to)[^.]*(?:creature|permanent)/.test(t)) {
    // The first number is the unboosted mode; kicker, tier and void upgrades come later.
    const hit = /deals? (\d+) damage to (?:target|any|each)|gets? -\d+\/-(\d+)|\bx is (\d+) plus/.exec(t);
    const size = hit ? Number(hit[1] ?? hit[2] ?? hit[3]) : 0;
    if (size > 0) cov *= size >= 5 ? 1 : size === 4 ? 0.95 : size === 3 ? 0.87 : size === 2 ? 0.75 : 0.4;
  }
  return Math.max(0.1, cov);
}

/** 0 when the card does not remove a creature; otherwise higher is better, by true cost, speed, reach and side effects. */
export function answerQuality(card: CardRecord, profile?: MetaProfile): number {
  const { kind, instant } = classifyInteraction(card);
  if (kind !== "spot" && kind !== "edict") return 0;
  const { cmc, sideEffect } = answerCost(card);
  // One mana leaves room for a second play in the same turn, which two mana rarely does before turn four.
  const speed = cmc <= 1 ? 1.45 : cmc <= 2 ? 1.25 : cmc === 3 ? 1 : cmc === 4 ? 0.75 : 0.45;
  const wardDiscount = kind === "spot" ? 1 - 0.5 * (profile?.protectedShare ?? 0) : 1;
  return (kind === "spot" ? 1 : 0.55) * speed * (instant ? 1.15 : 1) * wardDiscount * answerReach(card, (card.oracleText ?? "").toLowerCase()) * sideEffect;
}

/** An answer that also gains life or can go at a player still does something with no creature to kill. */
export function isFlexibleAnswer(card: CardRecord): boolean {
  const text = (card.oracleText ?? "").toLowerCase();
  return /damage to any target|\byou gain (?:\d+|x) life/.test(text) && answerCost(card).cmc <= 2;
}
