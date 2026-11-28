import { create } from "zustand";
import { db, type SavedDeck } from "./db";
import { parseDecklistText } from "./deckParser";
import type { GauntletArchetype, GauntletCard } from "./engine";

/**
 * Opponent decks the user adds for playtesting: pasted lists or saved decks.
 * They are stored as gauntlet archetypes with a 0% meta share, so they run
 * exactly like the meta decks but never count toward the meta-weighted rate.
 */

const KEY = "etf-custom-opponents-v1";
const MAX_OPPONENTS = 40;
export const MIN_MAIN = 40;
export const MAX_MAIN = 250;
export const MAX_SIDE = 15;

export const isCustomOpponent = (a: Pick<GauntletArchetype, "id">) => a.id.startsWith("custom-");

function load(): GauntletArchetype[] {
  try {
    const raw = typeof localStorage === "undefined" ? null : localStorage.getItem(KEY);
    const v: unknown = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(v)) return [];
    return v.filter((a): a is GauntletArchetype =>
      !!a && typeof a === "object" && typeof (a as GauntletArchetype).id === "string" && isCustomOpponent(a as GauntletArchetype)
      && typeof (a as GauntletArchetype).name === "string" && Array.isArray((a as GauntletArchetype).main) && Array.isArray((a as GauntletArchetype).side));
  } catch { return []; }
}
function save(list: GauntletArchetype[]) {
  try { localStorage.setItem(KEY, JSON.stringify(list)); } catch { /* storage full or blocked */ }
}

const count = (cards: GauntletCard[]) => cards.reduce((n, c) => n + c.qty, 0);

function merge(cards: { name: string; qty: number }[]): GauntletCard[] {
  const m = new Map<string, number>();
  for (const c of cards) {
    const name = c.name.trim();
    if (!name || c.qty <= 0) continue;
    m.set(name, Math.min(99, (m.get(name) ?? 0) + c.qty));
  }
  return [...m].map(([name, qty]) => ({ name, qty }));
}

/** Throws a user-facing message when the list cannot be played. */
function validate(name: string, main: GauntletCard[], side: GauntletCard[]) {
  if (!name.trim()) throw new Error("Give the deck a name.");
  const m = count(main);
  if (m < MIN_MAIN) throw new Error(`The main deck has ${m} cards; Forge needs at least ${MIN_MAIN}.`);
  if (m > MAX_MAIN) throw new Error(`The main deck has ${m} cards, which is more than ${MAX_MAIN}.`);
  if (count(side) > MAX_SIDE) throw new Error(`The sideboard has ${count(side)} cards; the limit is ${MAX_SIDE}.`);
}

function makeOpponent(name: string, main: GauntletCard[], side: GauntletCard[], sourceUrl = ""): GauntletArchetype {
  const id = `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  return { id, name: name.trim().slice(0, 80), colors: [], metaShare: 0, sourceUrl, main, side };
}

/**
 * Match names against the card database (ignoring case, accepting front-face
 * names of double-faced cards) and return them in the database's spelling.
 */
async function canonicalNames(cards: GauntletCard[]): Promise<GauntletCard[]> {
  const names = [...new Set(cards.map((c) => c.name))];
  const exact = await db.cards.where("name").anyOfIgnoreCase(names).toArray();
  const byLower = new Map(exact.map((c) => [c.name.toLowerCase(), c.name]));
  const missing = names.filter((n) => !byLower.has(n.toLowerCase()));
  const faces = await Promise.all(missing.map((n) => db.cards.where("name").startsWithIgnoreCase(`${n} // `).first()));
  missing.forEach((n, i) => { const f = faces[i]; if (f) byLower.set(n.toLowerCase(), f.name); });
  const unknown = names.filter((n) => !byLower.has(n.toLowerCase()));
  if (unknown.length) {
    const shown = unknown.slice(0, 4).join(", ");
    throw new Error(`Not found in the card database: ${shown}${unknown.length > 4 ? ` and ${unknown.length - 4} more` : ""}. Check the spelling.`);
  }
  return merge(cards.map((c) => ({ name: byLower.get(c.name.toLowerCase())!, qty: c.qty })));
}

/**
 * Build an opponent from a pasted decklist (Arena, MTGO or plain "4 Card Name"
 * lines). A sideboard can follow a "Sideboard" line or a single blank line.
 */
export async function opponentFromText(name: string, text: string): Promise<GauntletArchetype> {
  const blocks = text.split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean);
  let parsed = parseDecklistText(text);
  // MTGO-style: main deck, blank line, then up to 15 sideboard cards with no header.
  if (blocks.length === 2 && parsed.sideboard.length === 0) {
    const split = parseDecklistText(`${blocks[0]}\nSideboard\n${blocks[1]}`);
    if (split.sideboard.reduce((n, e) => n + e.quantity, 0) <= MAX_SIDE) parsed = split;
  }
  if (parsed.multipleDecksDetected) throw new Error("This looks like more than one decklist. Paste a single deck.");
  if (parsed.unmatched.length) throw new Error(`Could not read: "${parsed.unmatched[0].slice(0, 60)}". Use lines like "4 Card Name".`);
  const main = await canonicalNames(merge(parsed.mainboard.map((e) => ({ name: e.cardName, qty: e.quantity }))));
  const side = await canonicalNames(merge(parsed.sideboard.map((e) => ({ name: e.cardName, qty: e.quantity }))));
  validate(name, main, side);
  return makeOpponent(name, main, side);
}

/** Build an opponent from one of the user's saved decks. */
export async function opponentFromSavedDeck(deck: SavedDeck): Promise<GauntletArchetype> {
  const ids = [...Object.keys(deck.mainboard), ...Object.keys(deck.sideboard)];
  const cards = await db.cards.where("oracleId").anyOf(ids).toArray();
  const nameOf = new Map(cards.map((c) => [c.oracleId, c.name]));
  const toCards = (rec: Record<string, number>) => {
    const missing = Object.keys(rec).filter((id) => !nameOf.has(id));
    if (missing.length) throw new Error(`${missing.length} card${missing.length === 1 ? " is" : "s are"} missing from the card database. Re-import the card data and try again.`);
    return merge(Object.entries(rec).map(([id, qty]) => ({ name: nameOf.get(id)!, qty })));
  };
  const main = toCards(deck.mainboard);
  const side = toCards(deck.sideboard);
  validate(deck.name, main, side);
  return makeOpponent(deck.name, main, side);
}

interface CustomOpponentsState {
  opponents: GauntletArchetype[];
  add: (a: GauntletArchetype) => void;
  remove: (id: string) => void;
}

export const useCustomOpponents = create<CustomOpponentsState>((set, get) => ({
  opponents: load(),
  add: (a) => {
    const list = [...get().opponents.filter((o) => o.id !== a.id), a].slice(-MAX_OPPONENTS);
    save(list);
    set({ opponents: list });
  },
  remove: (id) => {
    const list = get().opponents.filter((o) => o.id !== id);
    save(list);
    set({ opponents: list });
  },
}));

/** Plain-text decklist ("4 Name" lines, blank line, sideboard) for copying. */
export function decklistText(a: Pick<GauntletArchetype, "main" | "side">): string {
  const lines = a.main.map((c) => `${c.qty} ${c.name}`);
  if (a.side.length) lines.push("", "Sideboard", ...a.side.map((c) => `${c.qty} ${c.name}`));
  return lines.join("\n");
}
