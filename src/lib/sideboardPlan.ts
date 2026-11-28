/**
 * sideboardPlan.ts — Role-based sideboard guide.
 *
 * Earlier versions matched invented phrases ("fast aggression", "single target
 * removal") against oracle text, so the plan was mostly empty or wrong. This
 * version works from two things that can actually be measured:
 *
 *  1. An opponent profile — creature count, average mana value, artifacts and
 *     enchantments, graveyard reliance — taken from the opponent's real list
 *     when we have it, otherwise from typical numbers for its macro archetype.
 *  2. Each card's roles (from `assignRoles`) plus a few oracle-text checks for
 *     answers the role tagger doesn't separate (artifact/enchantment removal,
 *     "can't be countered").
 *
 * Every card gets a score against the profile with the reasons attached.
 * Swaps are paired greedily: the best sideboard card replaces the worst main
 * card while the incoming card scores clearly higher (by SWAP_MARGIN).
 */
import type { CardRecord } from "./types";
import type { DeckEntry } from "./legality";
import { assignRoles } from "./roles";
import { axisPhrase, buildSynergyProfile, type MechanicAxis } from "./generator/synergyModel";

export interface SideboardPlanCard {
  oracleId: string;
  name: string;
  quantity: number;
  rationale: string;
}

export interface SideboardPlan {
  opponentArchetype: string;
  bringIn: SideboardPlanCard[];
  takeOut: SideboardPlanCard[];
  notes: string;
}

export type OpponentMacro = "Aggro" | "Tempo" | "Midrange" | "Control" | "Combo" | "Ramp" | "Prison";

export interface OpponentProfile {
  name: string;
  macro: OpponentMacro;
  /** Creature cards in the 60. */
  creatures: number;
  /** Average mana value of nonland cards. */
  avgMV: number;
  /** Nonland artifacts + enchantments. */
  artifactsEnchantments: number;
  /** Cards that use the graveyard as a resource (reanimate, escape, flashback, delve…). */
  graveyard: number;
  /** Instants and sorceries. */
  spells: number;
  /** Counterspells in the 60. */
  counterspells: number;
  /** True when the profile was measured from a real list rather than assumed. */
  measured: boolean;
}

/** Typical numbers per macro, used when we have no list. Rough Standard medians. */
const MACRO_DEFAULTS: Record<OpponentMacro, Omit<OpponentProfile, "name" | "macro" | "measured">> = {
  Aggro:    { creatures: 24, avgMV: 2.0, artifactsEnchantments: 3, graveyard: 0, spells: 10, counterspells: 0 },
  Tempo:    { creatures: 16, avgMV: 2.3, artifactsEnchantments: 2, graveyard: 1, spells: 18, counterspells: 6 },
  Midrange: { creatures: 18, avgMV: 2.9, artifactsEnchantments: 4, graveyard: 1, spells: 12, counterspells: 2 },
  Control:  { creatures: 4,  avgMV: 3.1, artifactsEnchantments: 4, graveyard: 1, spells: 26, counterspells: 10 },
  Combo:    { creatures: 12, avgMV: 2.6, artifactsEnchantments: 4, graveyard: 6, spells: 18, counterspells: 3 },
  Ramp:     { creatures: 16, avgMV: 3.6, artifactsEnchantments: 3, graveyard: 1, spells: 12, counterspells: 1 },
  Prison:   { creatures: 6,  avgMV: 3.0, artifactsEnchantments: 14, graveyard: 0, spells: 10, counterspells: 3 },
};

export const OPPONENT_MACROS = Object.keys(MACRO_DEFAULTS) as OpponentMacro[];

function toMacro(name: string): OpponentMacro {
  const l = name.toLowerCase();
  return OPPONENT_MACROS.find((m) => l.includes(m.toLowerCase())) ?? "Midrange";
}

export function profileForMacro(macro: string, name = macro): OpponentProfile {
  const m = toMacro(macro);
  return { name, macro: m, measured: false, ...MACRO_DEFAULTS[m] };
}

const GRAVEYARD_RE = /\b(escape|flashback|delve|unearth|disturb|embalm|eternalize|jump-start|retrace)\b|return target .*card from your graveyard|from your graveyard to the battlefield|cards? in your graveyard/;

/** Measure a profile from a real decklist. `macro` is the caller's best read of the archetype. */
export function profileFromList(name: string, macro: string, entries: DeckEntry[]): OpponentProfile {
  const main = entries.filter((e) => e.board !== "side");
  let creatures = 0, artEnch = 0, gy = 0, spells = 0, mvSum = 0, nonland = 0, counters = 0;
  for (const { card, quantity: q } of main) {
    const tl = card.typeLine ?? "";
    if (tl.includes("Land")) continue;
    nonland += q;
    mvSum += card.cmc * q;
    if (tl.includes("Creature")) creatures += q;
    else if (tl.includes("Artifact") || tl.includes("Enchantment")) artEnch += q;
    if (tl.includes("Instant") || tl.includes("Sorcery")) spells += q;
    if (GRAVEYARD_RE.test((card.oracleText ?? "").toLowerCase())) gy += q;
    if (assignRoles(card).includes("Counterspell")) counters += q;
  }
  return {
    name,
    macro: toMacro(macro),
    creatures,
    avgMV: nonland > 0 ? mvSum / nonland : MACRO_DEFAULTS[toMacro(macro)].avgMV,
    artifactsEnchantments: artEnch,
    graveyard: gy,
    spells,
    counterspells: counters,
    measured: true,
  };
}

const GRAVEYARD_ONLY_EXILE_RE = /exile (?:target|up to \w+ target) cards? from (?:a|target player's|an opponent's) graveyard|exile .{0,30}graveyards?/;
const BOARD_REMOVAL_RE = /destroy target|exile (?:target|another target|up to \w+ target) (?:creature|permanent|nonland|artifact|enchantment|planeswalker)|damage to (?:target|any|each)|fights?/;
const ART_ENCH_REMOVAL_RE = /(destroy|exile) target (artifact|enchantment|nonland permanent|artifact or enchantment)|(destroy|exile) all (artifacts|enchantments)/;

export interface CardScore {
  score: number;
  reasons: string[];
}

/** Score one card against an opponent. Positive = better in this matchup, negative = worse. */
export function scoreCardVs(card: CardRecord, opp: OpponentProfile): CardScore {
  const reasons: string[] = [];
  let score = 0;
  const add = (v: number, why: string) => { score += v; reasons.push(why); };
  if ((card.typeLine ?? "").includes("Land")) return { score: 0, reasons };

  const roles = new Set(assignRoles(card));
  const text = (card.oracleText ?? "").toLowerCase();
  // The role tagger calls any "exile all …" a board wipe; only creature sweepers count here.
  if (roles.has("BoardWipe") && !/creature/.test(text)) roles.delete("BoardWipe");
  // "Exile target card from a graveyard" is graveyard hate, not removal.
  if (roles.has("Removal") && GRAVEYARD_ONLY_EXILE_RE.test(text) && !BOARD_REMOVAL_RE.test(text)) roles.delete("Removal");
  const isCreature = (card.typeLine ?? "").includes("Creature");
  const fast = opp.avgMV <= 2.4 && opp.creatures >= 14;
  const slow = opp.avgMV >= 3.0 || opp.creatures <= 8;

  if (roles.has("Removal")) {
    if (opp.creatures >= 14) add(card.cmc <= 2 ? 2 : 1, `${card.cmc <= 2 ? "cheap " : ""}removal vs ${opp.creatures} creatures`);
    else if (opp.creatures <= 8) add(-1, `few targets (${opp.creatures} creatures)`);
  }
  if (roles.has("BoardWipe")) {
    if (opp.creatures >= 18 && opp.avgMV <= 2.6) add(3, "sweeper vs a wide, cheap board");
    else if (opp.creatures <= 10) add(-2, `sweeper with few targets (${opp.creatures} creatures)`);
  }
  if (roles.has("Counterspell")) {
    if (slow || opp.macro === "Combo") add(2, `counters line up with ${opp.spells} spells and an avg MV of ${opp.avgMV.toFixed(1)}`);
    else if (fast) add(-1, "too reactive vs a fast curve");
  }
  if (roles.has("Discard")) {
    if (slow || opp.macro === "Combo") add(2, "discard strips key spells before they land");
    else if (fast) add(-1, "discard is weak once their hand is empty");
  }
  if (roles.has("GraveyardHate")) {
    if (opp.graveyard >= 4) add(3, `graveyard hate vs ${opp.graveyard} graveyard cards`);
    else add(-1, "little graveyard use to punish");
  }
  if (ART_ENCH_REMOVAL_RE.test(text)) {
    if (opp.artifactsEnchantments >= 6) add(2, `answers their ${opp.artifactsEnchantments} artifacts/enchantments`);
    else if (!roles.has("Removal")) add(-1, "few artifacts/enchantments to hit");
  }
  if (roles.has("Lifegain") && !isCreature) {
    if (fast) add(1, "lifegain buys time vs aggro");
    else add(-1, "lifegain does little here");
  }
  if (isCreature && /\blifelink\b/.test(text) && fast) add(1, "lifelink races a fast deck");
  if (/can't be countered/.test(text) && opp.counterspells >= 4) add(2, `can't be countered (they run ${opp.counterspells} counterspells)`);
  if ((roles.has("CardDraw") || roles.has("ValueEngine") || roles.has("Planeswalker")) && opp.macro === "Control") add(1, "card advantage wins long games");
  if (isCreature && card.cmc <= 2 && (opp.macro === "Control" || opp.macro === "Ramp" || opp.macro === "Combo")) add(1, "early pressure vs a slow deck");
  if (card.cmc >= 5 && !roles.has("BoardWipe") && fast) add(-1, `MV ${card.cmc} is slow vs aggro`);

  return { score, reasons };
}

/** Minimum score gap for a swap to be worth it. */
export const SWAP_MARGIN = 2;
/** More swaps than this rebuild the deck instead of tuning it. */
export const MAX_SWAPS = 7;

type Unit = { card: CardRecord; score: CardScore; core: number; coreWhy: string };

export interface SideboardPlanOptions {
  /** Cards that are never taken out (seeds and locked cards). */
  protect?: ReadonlySet<string>;
  maxSwaps?: number;
}

/**
 * How much a main-deck card is worth to the deck's own plan, independent of
 * the opponent. Threats and theme payoffs carry value that the matchup score
 * alone (which starts at 0) does not see.
 */
function coreValues(mainboard: DeckEntry[]): (card: CardRecord) => { v: number; why: string } {
  const profiles = new Map(mainboard.map((e) => [e.card.oracleId, buildSynergyProfile(e.card)]));
  const counts = new Map<MechanicAxis, number>();
  for (const e of mainboard) {
    const p = profiles.get(e.card.oracleId)!;
    if (p.isLand) continue;
    for (const a of new Set([...p.sourceTags, ...p.payoffTags])) counts.set(a, (counts.get(a) ?? 0) + e.quantity);
  }
  const themes = new Set([...counts.entries()].filter(([a, n]) => n >= 8 && a !== "draw" && a !== "etb").map(([a]) => a));
  return (card) => {
    const p = profiles.get(card.oracleId);
    const theme = p ? [...p.payoffTags].find((a) => themes.has(a)) : undefined;
    if (theme) return { v: 2, why: `pays off your ${axisPhrase(theme)} plan` };
    if ((card.typeLine ?? "").includes("Creature") || (card.typeLine ?? "").includes("Planeswalker")) return { v: 1, why: "one of your threats" };
    return { v: 0, why: "" };
  };
}

/** Build the guide. Swaps are 1-for-1, never exceed the sideboard's quantities, and stop at MAX_SWAPS. */
export function buildSideboardPlan(opp: OpponentProfile, mainboard: DeckEntry[], sideboard: DeckEntry[], options: SideboardPlanOptions = {}): SideboardPlan {
  const protect = options.protect ?? new Set<string>();
  const maxSwaps = options.maxSwaps ?? MAX_SWAPS;
  const core = coreValues(mainboard);
  const expand = (es: DeckEntry[], main: boolean) => es.flatMap((e) => Array.from({ length: e.quantity }, () => e.card))
    .filter((c) => !(c.typeLine ?? "").includes("Land"))
    .filter((c) => !main || !protect.has(c.oracleId))
    .map((card): Unit => {
      const cv = main ? core(card) : { v: 0, why: "" };
      return { card, score: scoreCardVs(card, opp), core: cv.v, coreWhy: cv.why };
    });
  const value = (u: Unit) => u.score.score + u.core;
  const ins = expand(sideboard, false).sort((a, b) => value(b) - value(a));
  const outs = expand(mainboard, true).sort((a, b) => value(a) - value(b));

  const bring = new Map<string, SideboardPlanCard>();
  const take = new Map<string, SideboardPlanCard>();
  const push = (m: Map<string, SideboardPlanCard>, u: Unit, fallback: string) => {
    const cur = m.get(u.card.oracleId);
    if (cur) { cur.quantity += 1; return; }
    m.set(u.card.oracleId, { oracleId: u.card.oracleId, name: u.card.name, quantity: 1, rationale: u.score.reasons.join("; ") || fallback });
  };
  for (let i = 0; i < Math.min(ins.length, outs.length, maxSwaps); i++) {
    const inn = ins[i], out = outs[i];
    if (inn.score.score <= 0 || value(inn) - value(out) < SWAP_MARGIN) break;
    push(bring, inn, "better here");
    push(take, out, "lowest impact in this matchup");
  }

  const swaps = [...bring.values()].reduce((s, c) => s + c.quantity, 0);
  const basis = opp.measured
    ? `Based on their list: ${opp.creatures} creature${opp.creatures === 1 ? "" : "s"}, avg MV ${opp.avgMV.toFixed(1)}, ${opp.artifactsEnchantments} artifacts/enchantments, ${opp.graveyard} graveyard cards.`
    : `No list for this opponent, so this assumes a typical ${opp.macro} deck (${opp.creatures} creatures, avg MV ${opp.avgMV.toFixed(1)}).`;
  const kept = protect.size > 0 ? " Seeds and locked cards are never taken out." : "";
  const notes = sideboard.length === 0
    ? `Your deck has no sideboard yet — add cards on the Side tab in Build (or generate a Bo3 deck) to get swaps. ${basis}`
    : swaps === 0
      ? `No swap clears the bar: nothing in the sideboard is clearly better than your weakest main card here. ${basis}`
      : `${swaps} swap${swaps === 1 ? "" : "s"}${swaps >= maxSwaps ? ` (capped at ${maxSwaps} so the deck keeps its plan)` : ""}. ${basis}${kept}`;
  return { opponentArchetype: opp.name, bringIn: [...bring.values()], takeOut: [...take.values()], notes };
}

/** Back-compat wrapper: plan against a macro archetype with assumed numbers. */
export function generateSideboardPlan(opponentArchetype: string, mainboard: DeckEntry[], sideboard: DeckEntry[]): SideboardPlan {
  return buildSideboardPlan(profileForMacro(opponentArchetype), mainboard, sideboard);
}

/** Used by the generator to fill a sideboard: how much a card helps vs a typical deck of `opponentArchetype`. */
export function rateSideboardCard(card: CardRecord, opponentArchetype: string): number {
  return Math.max(0, scoreCardVs(card, profileForMacro(opponentArchetype)).score);
}
