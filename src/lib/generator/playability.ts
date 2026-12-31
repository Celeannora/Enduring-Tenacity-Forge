/**
 * Name-free playability model. Everything derives from oracle text, type line,
 * mana value and stats, so it applies to any card in any format.
 *
 * It answers the questions a human asks at the table that win rate against a
 * fixed gauntlet does not: can my answers hit what the opponent plays, does a
 * random card in my hand do something on its own, do I draw extra cards, and
 * what do I do with mana when I flood.
 */
import type { CardRecord } from "../types";
import type { DeckEntry } from "../legality";

const isLand = (c: CardRecord) => c.typeLine.includes("Land");
const text = (c: CardRecord) => (c.oracleText ?? "").toLowerCase();

/** Fraction of a generic threat distribution (uniform MV 1-6) that a limit "N or less" can reach. */
const reach = (n: number) => Math.min(1, (n + 1) / 6);

/**
 * How much of what an opponent may play this answer can actually hit, 0-1.
 * "Destroy target creature with mana value 2 or less" is about 0.5; unrestricted
 * removal of any nonland permanent is 1.
 */
export function answerCoverage(card: CardRecord): number {
  const t = text(card);
  let cov = 1;
  const mv = /mana value (\d+) or less/.exec(t) ?? /(?:power|toughness) (\d+) or less/.exec(t);
  if (mv) {
    cov *= reach(Number(mv[1]));
    if (card.cmc > Number(mv[1]) && card.cmc >= 4) cov *= 0.7;
  }
  const gt = /(?:mana value|power|toughness) (\d+) or greater/.exec(t);
  if (gt) cov *= Math.max(0.2, Math.min(1, (7 - Number(gt[1])) / 6));
  if (/\{[2-9]\}[^:]*:\s*[\s\S]*?(?:destroy|exile|deals? \d+ damage)/.test(t)) cov *= 0.4;
  if (card.cmc >= 4 && !card.typeLine.includes("Instant") && /until (?:this |\w+ )leaves the battlefield/.test(t)) {
    cov *= 0.55;
  }
  if (/target (?:attacking|blocking|tapped)|attacking or blocking|attacking creature/.test(t)) cov *= 0.6;
  if (/creature with (?:flying|reach|a counter)|creature (?:that|which) (?:has|have)/.test(t)) cov *= 0.5;
  if (/\bnon[a-z-]+ creature/.test(t)) cov *= 0.85;
  const creatureOnly = /target creature/.test(t) && !/nonland permanent|any target|planeswalker|target permanent/.test(t);
  if (creatureOnly) cov *= 0.85;
  return Math.max(0.1, cov);
}

/** An answer is narrow when it reaches under 60% of a generic threat distribution. */
export const isNarrowAnswer = (card: CardRecord) => answerCoverage(card) < 0.6;

const GATED = /\b(?:if you(?:'ve)? gained|if you(?:'ve)? (?:lost|sacrificed|cast|drew)|you gained|your second card|second card each turn|first time you|prepared|becomes prepared|whenever (?:you|another|a)[^.]*(?:gain|lose|sacrifice|die|dies)[^.]*life|sacrifice another|if an opponent|opponent casts|this turn|can't attack or block unless)\b/;
const EVASION = /\b(?:flying|menace|trample|unblockable|can't be blocked|haste|deathtouch|lifelink|first strike|double strike|hexproof|ward)\b/;
const UNCOND_VALUE = /(?:when(?:ever)? [^.]*enters[^.]*(?:draw|create|destroy|exile|search|return)|draw (?:a|two|three|\d+) cards?|create (?:a|two|three|\d+)[^.]*token|search your library|scry|surveil|exile target|destroy target)/;

/** True when the card's main effect sits behind a condition on another event. */
export function isConditional(card: CardRecord): boolean {
  if (isLand(card)) return false;
  const t = text(card);
  const body = t.replace(/\([^)]*\)/g, "");
  const etb = /when (?:this|it)[^.]*enters/.test(body) && /(?:draw|create|destroy|exile|search|return)/.test(body);
  return GATED.test(body) && !etb;
}

/**
 * Value of a card on its own with an empty synergy board, roughly 0-1.5.
 * Bodies are rated by stats per mana plus evasion; spells by what they do
 * unconditionally; gated text is discounted.
 */
export function standaloneValue(card: CardRecord): number {
  if (isLand(card)) return 1;
  const t = text(card).replace(/\([^)]*\)/g, "");
  const mv = Math.max(1, card.cmc);
  let v = 0;
  const isCreature = /creature/i.test(card.typeLine.split("//")[0]);
  if (isCreature) {
    const p = Number.parseFloat(card.power ?? "0") || 0;
    const tough = Number.parseFloat(card.toughness ?? "0") || 0;
    v += (p + tough) / (2 * mv) * 0.55 + Math.min(p, 5) * 0.06;
  }
  if (EVASION.test(t)) v += 0.3;
  if (UNCOND_VALUE.test(t)) v += 0.4;
  if (/draw (?:a|two|three|\d+) cards?/.test(t) && !GATED.test(t)) v += 0.2;
  if (/(?:^|\n)(?:when|whenever|at)[^.\n]*(?:you gain|gain life|drain|loses? 1 life)/.test(t)) v += 0.05;
  if (!isCreature && !UNCOND_VALUE.test(t) && !EVASION.test(t)) v += 0.15;
  if (GATED.test(t)) v *= 0.75;
  if (isConditional(card)) v *= 0.8;
  if (/can't attack or block unless/.test(t)) v *= 0.35;
  // Fodder: a small body whose only text is a death trigger does nothing until it
  // is already gone, so it is a blank draw on its own.
  if (isCreature && mv <= 2) {
    const p = Number.parseFloat(card.power ?? "0") || 0;
    const tough = Number.parseFloat(card.toughness ?? "0") || 0;
    const onlyDeath = /^when (?:this creature|it|[a-z ,']+) dies[^.]*\.?$/.test(t.trim().split("\n").filter(Boolean).join(" ").replace(/\.\s*$/, ""));
    if (onlyDeath && p + tough <= 3) v *= 0.6;
  }
  return v;
}

/** Unconditional or repeatable card advantage and selection. */
export function isCardFlow(card: CardRecord): boolean {
  if (isLand(card)) return false;
  const t = text(card).replace(/\([^)]*\)/g, "");
  if (/draw (?:a|two|three|\d+) cards?/.test(t) && !/your second card|second card each turn/.test(t)) return true;
  if (/(?:^|\n)[^.\n]*(?:whenever|at the beginning)[^.\n]*draw a card/.test(t)) return true;
  if (/(?:look at|reveal) the top (?:\w+) cards?[^.]*(?:put|into your hand)|surveil|scry [2-9]|exile the top[^.]*you may (?:play|cast)|investigate|create a clue/.test(t)) return true;
  if (/\b(?:flashback|escape|madness|adventure|cycling|disturb)\b/.test(t) || /adventure/i.test(card.typeLine)) return true;
  return false;
}

/** Cards that turn spare mana into value when the deck floods. */
export function isManaSink(card: CardRecord): boolean {
  const t = text(card).replace(/\([^)]*\)/g, "");
  if (/\{x\}/.test(t) && !isLand(card)) return true;
  if (/\b(?:kicker|flashback|cycling|channel|escape|crew|monstrosity|level up|adamant|spree|prototype|embalm|eternalize|offspring|squad|replicate|overload|entwine|buyback|multikicker|bargain)\b/.test(t)) return true;
  if (/\{[2-9x]\}[^:\n]*:[^\n]*(?:draw|create|put a|deals|gets?|\+1\/\+1|return|untap)/.test(t)) return true;
  if (isLand(card) && /\{[1-9]\}[^:\n]*:[^\n]*(?:draw|create|put|becomes|deals|surveil|scry)/.test(t)) return true;
  if (isLand(card) && /\bcreature\b[^.]*\bland\b|becomes a [^.]*creature/.test(t)) return true;
  if (!isLand(card) && /\/\/ /.test(card.typeLine) && /land/i.test(card.typeLine.split("//")[1] ?? "")) return true;
  return false;
}

export interface PlayabilityReport {
  nonlandCopies: number;
  /** Fraction of answer copies that reach a typical threat. 1 is perfect. */
  answerCopies: number;
  narrowAnswerCopies: number;
  unrestrictedAnswerCopies: number;
  /** Share of nonland copies with standalone value under the floor. */
  chaffShare: number;
  conditionalShare: number;
  orphanOneOfs: number;
  flowCopies: number;
  sinkCopies: number;
  /** Mean standalone value of a nonland card, a proxy for topdeck quality. */
  topdeckValue: number;
  issues: string[];
}

export const STANDALONE_FLOOR = 0.45;

export function playabilityReport(
  entries: DeckEntry[],
  opts: { archetype?: string; deckSize?: number; isAnswer: (c: CardRecord) => boolean; locked?: Set<string> },
): PlayabilityReport {
  const main = entries.filter((e) => e.board === "main");
  const nonland = main.filter((e) => !isLand(e.card));
  const n = nonland.reduce((s, e) => s + e.quantity, 0) || 1;
  let answer = 0, narrow = 0, chaff = 0, cond = 0, orphan = 0, flow = 0, sink = 0, valueSum = 0;
  for (const e of main) {
    if (isManaSink(e.card)) sink += e.quantity;
    if (isLand(e.card)) continue;
    const v = standaloneValue(e.card);
    valueSum += v * e.quantity;
    const locked = opts.locked?.has(e.card.oracleId);
    if (opts.isAnswer(e.card)) {
      answer += e.quantity;
      if (isNarrowAnswer(e.card)) narrow += e.quantity;
    }
    if (isCardFlow(e.card)) flow += e.quantity;
    if (!locked && v < STANDALONE_FLOOR && /creature/i.test(e.card.typeLine.split("//")[0]) && !opts.isAnswer(e.card) && !isCardFlow(e.card)) chaff += e.quantity;
    if (!locked && isConditional(e.card)) cond += e.quantity;
    const big = (opts.deckSize ?? 60) >= 60 && (opts.deckSize ?? 60) < 99;
    if (big && !locked && e.quantity === 1 && !/legendary/i.test(e.card.typeLine) && !isCardFlow(e.card) && !opts.isAnswer(e.card)) orphan += 1;
  }
  const report: PlayabilityReport = {
    nonlandCopies: n,
    answerCopies: answer,
    narrowAnswerCopies: narrow,
    unrestrictedAnswerCopies: answer - narrow,
    chaffShare: chaff / n,
    conditionalShare: cond / n,
    orphanOneOfs: orphan,
    flowCopies: flow,
    sinkCopies: sink,
    topdeckValue: valueSum / n,
    issues: [],
  };
  const scale = (opts.deckSize ?? 60) / 60;
  const flowNeed = Math.round((opts.archetype === "Aggro" ? 3 : opts.archetype === "Control" ? 8 : 6) * scale);
  if (narrow > Math.max(2, Math.round(4 * scale))) report.issues.push(`narrow answers ${narrow} > cap`);
  if (answer > 0 && report.unrestrictedAnswerCopies < Math.min(answer, Math.round(4 * scale))) report.issues.push("too few unrestricted answers");
  if (report.chaffShare > 0.1) report.issues.push(`chaff share ${(report.chaffShare * 100).toFixed(0)}% > 10%`);
  if (report.conditionalShare > 0.4) report.issues.push(`conditional share ${(report.conditionalShare * 100).toFixed(0)}% > 40%`);
  if (orphan > 0) report.issues.push(`${orphan} orphan one-of(s)`);
  if (flow < flowNeed) report.issues.push(`card flow ${flow} < ${flowNeed}`);
  return report;
}
