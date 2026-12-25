import type { CardRecord } from "../types";
import type { DeckEntry } from "../legality";

export interface FieldDeckSource {
  id: string;
  name: string;
  metaShare: number;
  /** Observed ladder win rate, when the snapshot carries one. */
  ladderWinRate?: number;
  main: Array<{ name: string; qty: number }>;
}

export interface FieldDeck {
  id: string;
  name: string;
  share: number;
  ladderWinRate?: number;
  entries: DeckEntry[];
  /** Share of listed copies that resolved to a known card. */
  resolved: number;
}

function indexByName(cards: CardRecord[]): Map<string, CardRecord> {
  const byName = new Map<string, CardRecord>();
  for (const c of cards) {
    byName.set(c.name.toLowerCase(), c);
    const front = c.name.split(" // ")[0].toLowerCase();
    if (!byName.has(front)) byName.set(front, c);
  }
  return byName;
}

/** Resolve metagame archetype lists against a card pool; drops decks that resolve below 80%. */
export function resolveFieldDecks(archetypes: FieldDeckSource[], cards: CardRecord[]): FieldDeck[] {
  const byName = indexByName(cards);
  const out: FieldDeck[] = [];
  for (const a of archetypes) {
    const entries: DeckEntry[] = [];
    let listed = 0;
    let known = 0;
    for (const { name, qty } of a.main) {
      listed += qty;
      const card = byName.get(name.toLowerCase());
      if (!card) continue;
      known += qty;
      entries.push({ card, quantity: qty, board: "main" });
    }
    if (listed === 0 || known / listed < 0.95) continue;
    out.push({ id: a.id, name: a.name, share: a.metaShare, ladderWinRate: a.ladderWinRate, entries, resolved: known / listed });
  }
  return out;
}
