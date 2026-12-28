/** Narrow executable subset of the shared semantics. Unknown conditions and
 * unsupported timing are diagnostics, not permission to resolve an effect. */
import type { CardRecord } from "../types";
import { cardSemantics } from "../cardSemantics";

export function raceEffects(card: CardRecord) {
  const text = (card.oracleText ?? "").replace(/\([^)]*\)/g, "");
  const directGain: number[] = [];
  let creatureGain = 0, gainMill = 0, amountMill = 0, endMill = 0;
  let mill = 0, selfMill = 0, lifeMill = false, unsupported = false;
  let spellDamage = 0, noncreatureDamage = 0;
  const modal = /choose (one|two|up to)|\bas an additional cost\b/i.test(text);
  const controlled = /whenever (another|a) creature (?:you control enters|enters (?:the battlefield )?under your control)/i.exec(text);
  for (const e of cardSemantics(card).events) {
    if (e.role === "amplifier") unsupported = true;
    if (e.alternative) continue; // Choose the opponent for targeted mill.
    if (e.axis === "lifeloss" && e.role === "source" && e.requires === "spellslinger" && e.amount) {
      // No credit for activated, targeted or conditional riders. The source
      // must already be on the battlefield when the matching spell is cast.
      if (/^whenever you cast an instant or sorcery spell, [^.:]+ deals \d+ damage to each opponent\./im.test(text)) spellDamage += e.amount;
      else if (/^whenever you cast a noncreature spell, [^.:]+ deals \d+ damage to each opponent\./im.test(text)) noncreatureDamage += e.amount;
      else unsupported = true;
    }
    if (e.role !== "source" || !["lifegain", "mill", "selfMill"].includes(e.axis)) continue;
    const spell = /Instant|Sorcery/.test(card.typeLine);
    const immediate = !e.conditional && ((e.trigger === "cast" && spell) ||
      (e.trigger === "etb" && !e.requires && /^when [^,]+ enters(?: the battlefield)?,/im.test(text)));
    const n = e.amount ?? 0;
    if (modal || e.threshold || /\bif you (?:control|have|cast)|\bonly once each turn\b/i.test(text)) {
      unsupported = true;
    } else if (e.axis === "lifegain") {
      if (e.trigger === "combat") continue; // Actual lifelink damage is handled in combat.
      if (e.beneficiary !== "self" || !n) unsupported = true;
      else if (controlled && e.trigger === "etb" && e.requires === "etb") {
        creatureGain += n;
        if (controlled[1].toLowerCase() === "a" && /Creature/.test(card.typeLine)) directGain.push(n);
      }
      else if (immediate) directGain.push(n);
      else unsupported = true;
    } else if (e.axis === "selfMill" || e.beneficiary === "self") {
      if (immediate && n) selfMill += n;
      else unsupported = true;
    } else if (e.trigger === "lifeGain" && e.basis === "count" && n) gainMill += n;
    else if (e.trigger === "lifeGain" && e.basis === "amount") amountMill++;
    else if (e.trigger === "endStep" && e.requires === "lifegain" && e.basis === "amount" &&
             /your end step/i.test(text)) endMill++;
    else if (immediate && e.basis === "currentLife") lifeMill = true;
    else if (immediate && n) mill += n;
    else unsupported = true;
  }
  return { directGain, creatureGain, gainMill, amountMill, endMill, mill, selfMill, lifeMill, spellDamage, noncreatureDamage, unsupported };
}

/** Opponent starts on the draw with seven cards in hand. Emptying a library
 * never wins immediately; only a failed draw ends the race. */
export class RaceEvents {
  life = 20;
  remaining = 53;
  milled = 0;
  gained = 0;
  gainedThisTurn = 0;
  gainEvents = 0;

  mill(n: number) {
    const removed = Math.min(this.remaining, Math.max(0, Math.floor(n)));
    this.milled += removed;
    this.remaining -= removed;
  }

  opponentDrawFailed() {
    if (!this.remaining) return true;
    this.remaining--;
    return false;
  }

  gain(n: number, board: readonly { effects: ReturnType<typeof raceEffects> }[]) {
    if (n <= 0) return;
    this.life += n;
    this.gainedThisTurn += n;
    this.gained += n;
    this.gainEvents++;
    for (const { effects } of board) this.mill(effects.gainMill + effects.amountMill * n);
  }
}
