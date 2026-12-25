/**
 * Name-free strategic profile of a deck, used by the matchup model. Every field
 * is a 0-1 share of nonland cards (or a normalised rate) read from card text.
 */
import type { DeckEntry } from "../legality";
import { classifyInteraction, interactionValue } from "./interaction";
import { isCardFlow } from "./playability";
import type { GoldfishMetrics } from "./goldfish";

export interface DeckProfile {
  /** Creature copies / nonland copies. */
  creatures: number;
  /** Creatures with mana value 2 or less / nonland copies. */
  cheapCreatures: number;
  /** Creatures with flying, menace, trample or similar / creature copies. */
  evasive: number;
  /** Creatures with ward, hexproof, indestructible, recursion or token-makers / creature copies. */
  resilient: number;
  /** Coverage-weighted answers / nonland copies. */
  removal: number;
  counters: number;
  sweepers: number;
  lifegain: number;
  flow: number;
  /** Cards that reuse the graveyard (reanimate, flashback, escape, delirium-style). */
  graveyard: number;
  /** Cards that care about artifacts/enchantments/lands entering or sacrificing (engines). */
  engine: number;
  /** Direct damage to face and drain / nonland copies. */
  reach: number;
  avgCmc: number;
  lands: number;
  /** Aggression: 1 when the deck kills by turn 5, 0 when it never kills by 9. */
  speed: number;
}

const EVASION = /\b(flying|menace|trample|can't be blocked|unblockable|skulk|shadow)\b/i;
const RESILIENT = /\b(ward|hexproof|indestructible|persist|undying|flashback|escape|return[^.]*from (?:your|a) graveyard)\b|create[s]? (?:a|an|two|three|\d+)[^.]*token/i;
const LIFEGAIN = /\b(lifelink)\b|\bgain(?:s)? (?:\d+|x|a|that much|twice that much) life/i;
const GRAVE = /from (?:your|a) graveyard|\b(flashback|escape|delirium|exploit|disturb|unearth|embalm|eternalize)\b|mill|self-mill/i;
const ENGINE = /whenever (?:a|an|another)[^.,]*(?:artifact|enchantment|land|creature)[^.,]*(?:enters|dies|you control)|\bsacrifice (?:a|an|another)\b|constellation|landfall|energy/i;
const REACH = /deals? \d+ damage to (?:any target|each opponent|target player|target opponent)|each opponent loses \d+/i;

export function deckProfile(entries: DeckEntry[], goldfish?: Pick<GoldfishMetrics, "killByTurn5" | "killByTurn9">): DeckProfile {
  let nonland = 0, creatures = 0, cheap = 0, evasive = 0, resilient = 0, removal = 0, counters = 0, sweepers = 0;
  let lifegain = 0, flow = 0, grave = 0, engine = 0, reach = 0, cmcSum = 0, lands = 0;
  for (const e of entries) {
    if (e.board !== "main") continue;
    const c = e.card;
    const q = e.quantity;
    if (c.typeLine.includes("Land")) { lands += q; continue; }
    nonland += q;
    cmcSum += c.cmc * q;
    const text = (c.oracleText ?? "").replace(/\([^)]*\)/g, "");
    if (/Creature/.test(c.typeLine.split("//")[0])) {
      creatures += q;
      if (c.cmc <= 2) cheap += q;
      if (EVASION.test(text)) evasive += q;
      if (RESILIENT.test(text)) resilient += q;
    }
    const v = interactionValue(c);
    if (v > 0) {
      const kind = classifyInteraction(c).kind;
      if (kind === "counter") counters += q;
      else if (kind === "sweeper") sweepers += q;
      removal += Math.min(1, v) * q;
    }
    if (LIFEGAIN.test(text)) lifegain += q;
    if (isCardFlow(c)) flow += q;
    if (GRAVE.test(text)) grave += q;
    if (ENGINE.test(text)) engine += q;
    if (REACH.test(text)) reach += q;
  }
  const n = nonland || 1;
  const cr = creatures || 1;
  const speed = goldfish ? Math.max(0, Math.min(1, 0.5 * goldfish.killByTurn5 * 3 + 0.5 * goldfish.killByTurn9)) : 0.5;
  return {
    creatures: creatures / n, cheapCreatures: cheap / n, evasive: evasive / cr, resilient: resilient / cr,
    removal: removal / n, counters: counters / n, sweepers: sweepers / n, lifegain: lifegain / n, flow: flow / n,
    graveyard: grave / n, engine: engine / n, reach: reach / n, avgCmc: cmcSum / n, lands, speed,
  };
}
