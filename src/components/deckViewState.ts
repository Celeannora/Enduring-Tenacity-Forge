import { maxCopiesForCard, type DeckEntry } from "../lib/legality";
import type { ConstructedFormat } from "../lib/formats";

export type DeckView = "list" | "cards" | "curve";

const VIEW_KEY = "etf.deckView";
export function loadDeckView(): DeckView {
  try {
    const saved = localStorage.getItem(VIEW_KEY);
    return saved === "cards" || saved === "curve" ? saved : "list";
  } catch {
    return "list";
  }
}

export function saveDeckView(view: DeckView) {
  try { localStorage.setItem(VIEW_KEY, view); } catch { /* storage unavailable: the choice lasts for this session */ }
}

/** Copies of a card across both boards, and whether another can be added. */
export function copyStatus(entries: DeckEntry[], card: DeckEntry["card"], format: ConstructedFormat) {
  const count = entries.filter((e) => e.card.oracleId === card.oracleId).reduce((sum, e) => sum + e.quantity, 0);
  const max = maxCopiesForCard(card, format);
  return { count, max, atLimit: count >= max };
}
