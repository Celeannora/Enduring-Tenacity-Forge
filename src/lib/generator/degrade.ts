/**
 * Legal, deliberately worse variants of a deck. Used as a validation ladder for
 * evaluators: a trustworthy scorer must rank a proven deck above its own
 * degraded copies. Every variant keeps the deck size and the copy limit, and the
 * rules derive from oracle text and card types only, so it works for any format.
 */
import type { CardRecord } from "../types";
import type { DeckEntry } from "../legality";
import { classifyInteraction, interactionValue } from "./interaction";

export interface Degradation {
  family: string;
  label: string;
  entries: DeckEntry[];
}

const list = (json: string | null | undefined): string[] => {
  try { const v: unknown = JSON.parse(json || "[]"); return Array.isArray(v) ? v.map(String) : []; } catch { return []; }
};
const colorsOf = (c: CardRecord) => list(c.colorsJson);
const COPY_LIMIT = 4;
const isLand = (c: CardRecord) => c.typeLine.includes("Land");
const isBasic = (c: CardRecord) => c.typeLine.includes("Basic");
const clone = (es: DeckEntry[]) => es.map((e) => ({ ...e }));

function remove(es: DeckEntry[], pick: (e: DeckEntry) => boolean, count: number): { entries: DeckEntry[]; removed: number } {
  const out = clone(es);
  let removed = 0;
  for (const e of out) {
    while (removed < count && e.quantity > 0 && pick(e)) { e.quantity -= 1; removed += 1; }
    if (removed >= count) break;
  }
  return { entries: out.filter((e) => e.quantity > 0), removed };
}

function add(es: DeckEntry[], card: CardRecord, qty: number): DeckEntry[] {
  const out = clone(es);
  const existing = out.find((e) => e.card.id === card.id && e.board === "main");
  if (existing) existing.quantity += qty;
  else out.push({ card, quantity: qty, board: "main" });
  return out;
}

/** Spread `count` filler copies over the filler cards without exceeding the copy limit. */
function addFiller(es: DeckEntry[], fillers: CardRecord[], count: number): DeckEntry[] {
  let out = es, left = count;
  for (const f of fillers) {
    const have = out.find((e) => e.card.id === f.id)?.quantity ?? 0;
    const room = Math.min(left, COPY_LIMIT - have);
    if (room > 0) { out = add(out, f, room); left -= room; }
  }
  return left === 0 ? out : es.concat([]);
}

const mostPlayedBasic = (es: DeckEntry[]): CardRecord | undefined =>
  [...es].filter((e) => isBasic(e.card)).sort((a, b) => b.quantity - a.quantity)[0]?.card;

/** Cheapest creatures with no rules text, used as neutral filler. */
export function fillerCards(pool: readonly CardRecord[], colors: readonly string[]): CardRecord[] {
  return pool
    .filter((c) => /Creature/.test(c.typeLine) && !(c.oracleText ?? "").trim() && c.cmc >= 2 && c.cmc <= 3 && colorsOf(c).every((x) => colors.includes(x)))
    .sort((a, b) => (Number(a.power) || 0) - (Number(b.power) || 0) || a.cmc - b.cmc)
    .slice(0, 4);
}

export function degradations(entries: DeckEntry[], pool: readonly CardRecord[]): Degradation[] {
  const main = entries.filter((e) => e.board === "main");
  const colors = [...new Set(main.flatMap((e) => colorsOf(e.card)))];
  const out: Degradation[] = [];
  const basic = mostPlayedBasic(main);
  const fillers = fillerCards(pool, colors);
  const filler = fillers.length > 0;

  // Land count: five fewer or five extra lands, trading against spells at the copy limit.
  if (basic) {
    const spells = [...main].filter((e) => !isLand(e.card)).sort((a, b) => b.card.cmc - a.card.cmc);
    const cut = remove(main, (e) => isLand(e.card) && isBasic(e.card), 5);
    if (cut.removed === 5) {
      let es = cut.entries, left = 5;
      for (const sp of spells) {
        const room = Math.min(left, COPY_LIMIT - sp.quantity);
        if (room > 0) { es = add(es, sp.card, room); left -= room; }
        if (left === 0) break;
      }
      if (left === 0) out.push({ family: "too few lands", label: "-5 lands", entries: es });
    }
    const fewer = remove(main, (e) => !isLand(e.card) && e.card.id === spells[0]?.card.id, 5);
    const rest = remove(fewer.entries, (e) => !isLand(e.card), 5 - fewer.removed);
    out.push({ family: "too many lands", label: "+5 lands", entries: add(rest.entries, basic, 5) });
  }

  // Strip interaction: swap the best answers for neutral filler creatures.
  if (filler) {
    const answers = [...main]
      .filter((e) => !isLand(e.card) && interactionValue(e.card) >= 1 && classifyInteraction(e.card).kind !== "counter")
      .sort((a, b) => interactionValue(b.card) - interactionValue(a.card));
    const take = Math.min(4, answers.reduce((s, e) => s + e.quantity, 0));
    if (take >= 2) {
      let left = take;
      let es = clone(main);
      for (const a of answers) {
        const r = remove(es, (e) => e.card.id === a.card.id, left);
        es = r.entries; left -= r.removed;
        if (left <= 0) break;
      }
      out.push({ family: "no interaction", label: `-${take} answers`, entries: addFiller(es, fillers, take) });
    }
    // Chaff: replace the highest-cmc non-land cards with vanilla filler.
    const top = [...main].filter((e) => !isLand(e.card)).sort((a, b) => b.card.cmc - a.card.cmc);
    let es = clone(main), n = 0;
    for (const t of top) {
      const r = remove(es, (e) => e.card.id === t.card.id, 6 - n);
      es = r.entries; n += r.removed;
      if (n >= 6) break;
    }
    out.push({ family: "chaff", label: "-6 top cards for filler", entries: addFiller(es, fillers, n) });
  }

  // Colour break: swap every multicolour-producing land for a basic of the most played colour.
  const multi = main.filter((e) => isLand(e.card) && !isBasic(e.card) && list(e.card.producedManaJson).length > 1);
  if (basic && multi.reduce((s, e) => s + e.quantity, 0) >= 4) {
    let es = clone(main), n = 0;
    for (const m of multi) { const r = remove(es, (e) => e.card.id === m.card.id, m.quantity); es = r.entries; n += r.removed; }
    out.push({ family: "colour break", label: "-duals", entries: add(es, basic, n) });
  }
  return out;
}
