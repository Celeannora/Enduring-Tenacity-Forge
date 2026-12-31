import { db } from "./db";
import type { SimpleEntry } from "./deckCompare";
import { parseDecklistText } from "./deckParser";
import { getGauntletSnapshot } from "./engine/gauntletField";
import type { CardRecord } from "./types";

const simple = (card: CardRecord, quantity: number): SimpleEntry => ({
  name: card.name, quantity, cmc: card.cmc, typeLine: card.typeLine, setCode: card.setCode?.toLowerCase(), enriched: true,
});

/** One row per card, so repeated lines add up instead of replacing each other. */
function merge(entries: SimpleEntry[]): SimpleEntry[] {
  const out = new Map<string, SimpleEntry>();
  for (const e of entries) {
    const key = e.name.toLowerCase();
    const had = out.get(key);
    out.set(key, had ? { ...had, quantity: had.quantity + e.quantity } : e);
  }
  return [...out.values()];
}

/** Resolve names to local cards, ignoring case and accepting a front-face name for a two-sided card. */
async function fromNames(rows: { name: string; quantity: number }[]): Promise<SimpleEntry[]> {
  if (rows.length === 0) return [];
  const english = (c: CardRecord) => !c.lang || c.lang === "en";
  const byName = new Map<string, CardRecord>();
  for (const c of await db.cards.where("name").anyOfIgnoreCase(rows.map((r) => r.name)).toArray()) {
    if (english(c) && !byName.has(c.name.toLowerCase())) byName.set(c.name.toLowerCase(), c);
  }
  const missing = [...new Set(rows.map((r) => r.name))].filter((n) => !byName.has(n.toLowerCase()));
  await Promise.all(missing.map(async (n) => {
    const front = n.split(" // ")[0].trim();
    const card = (await db.cards.where("name").startsWithIgnoreCase(`${front} // `).limit(4).toArray()).find(english)
      ?? (front !== n ? await db.cards.where("name").equalsIgnoreCase(front).first() : undefined);
    if (card) byName.set(n.toLowerCase(), card);
  }));
  return merge(rows.map((r) => {
    const card = byName.get(r.name.toLowerCase());
    return card ? simple(card, r.quantity) : { ...r, enriched: false };
  }));
}

/** Mainboard of the deck picked in Compare: "paste", "saved:<id>", or "bo1:<id>" / "bo3:<id>". */
export async function loadCompareDeck(source: string, pasted: string): Promise<SimpleEntry[]> {
  if (source === "paste") {
    const rows = parseDecklistText(pasted).mainboard.map((e) => ({ name: e.cardName, quantity: e.quantity }));
    if (rows.length === 0) throw new Error("No cards found. Use one card per line, like \"4 Lightning Bolt\".");
    return fromNames(rows);
  }
  const split = source.indexOf(":");
  const kind = source.slice(0, split), id = source.slice(split + 1);
  if (kind === "saved") {
    const deck = await db.savedDecks.get(id);
    if (!deck) throw new Error("That saved deck no longer exists.");
    const rows = Object.entries(deck.mainboard);
    if (rows.length === 0) throw new Error("That deck has no mainboard cards.");
    const cards = new Map((await db.cards.where("oracleId").anyOf(rows.map(([key]) => key)).toArray()).map((c) => [c.oracleId, c]));
    let unknown = 0;
    return rows.map(([key, quantity]) => {
      const card = cards.get(key);
      return card ? simple(card, quantity) : { name: `Unknown card ${++unknown}`, quantity, enriched: false };
    });
  }
  const deck = getGauntletSnapshot(kind === "bo3" ? "bo3" : "bo1").archetypes.find((a) => a.id === id);
  if (!deck) throw new Error("That meta deck is no longer in the list.");
  return fromNames(deck.main.map((c) => ({ name: c.name, quantity: c.qty })));
}
