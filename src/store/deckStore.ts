import { create } from "zustand";
import { validateDeck, maxCopiesForCard } from "../lib/legality";
import { checkCompanionRestriction } from "../lib/companion";
import { db } from "../lib/db";
import { appLog } from "../lib/appLog";
import type { CardRecord } from "../lib/types";
import type { DeckEntry, ValidationResult } from "../lib/legality";
import type { CompanionCheckResult } from "../lib/companion";
import type { SavedDeck } from "../lib/db";
import type { ConstructedFormat } from "../lib/formats";
import { sameSnapshot, snapshotOf, useSaveStatus, type DeckSnapshot } from "./saveStatus";

import { assertDeckBudget, assertShareableDecoded, type ShareableDecoded } from "../lib/deckInput";
export type { ShareableDecoded } from "../lib/deckInput";

export interface DeckState {
  activeDeckId: string;
  deckId: string | null;
  deckName: string;
  format: ConstructedFormat;
  entries: DeckEntry[];
  /** oracleId -> locked quantity. Pinned cards are immune to generator/optimizer swaps. */
  pins: Record<string, number>;
  validation: ValidationResult;
  companionCheck: CompanionCheckResult | null;

  // Multi-deck
  savedDecks: SavedDeck[];
  loadSavedDecks: () => Promise<void>;
  /** Save the active deck. `silent` skips the activity-log line (used by autosave); `snapshot` writes a deck that is no longer open. */
  saveCurrentDeck: (options?: { silent?: boolean; snapshot?: DeckSnapshot }) => Promise<void>;
  /** The deck as it was right before the last generator run, for one-click undo. */
  previousVersion: { entries: DeckEntry[]; deckName: string; pins: Record<string, number>; format: ConstructedFormat } | null;
  restorePreviousVersion: () => void;
  loadSavedDeck: (id: string) => Promise<void>;
  deleteSavedDeck: (id: string) => Promise<void>;
  renameSavedDeck: (id: string, name: string) => Promise<void>;
  newDeck: (format?: ConstructedFormat) => void;
  setFormat: (format: ConstructedFormat) => void;

  addCard: (card: CardRecord, board: "main" | "side") => void;
  /** Bounded, atomic import; returns the number of copies actually added. */
  importEntries: (entries: DeckEntry[], replace: boolean) => number;
  /** Generated results are accepted atomically, unlike diagnostic manual editing. */
  applyGeneratedDeck: (entries: DeckEntry[], format: ConstructedFormat, name?: string, options?: { keepPrevious?: boolean }) => ValidationResult;
  removeCard: (oracleId: string, board: "main" | "side") => void;
  setQuantity: (oracleId: string, board: "main" | "side", qty: number) => void;
  moveCard: (oracleId: string, from: "main" | "side", to: "main" | "side") => void;
  /** Toggle a mainboard entry between "card locked" (must appear, count flexible)
   *  and "quantity locked" (exact imported count pinned). Used as seed metadata
   *  by the generator's overflow guard -- flexible-quantity seeds are shed first. */
  toggleQuantityLock: (oracleId: string) => void;
  clearDeck: () => void;
  /** Put back a deck captured before a removal, including its saved-deck identity. */
  restoreDeck: (snapshot: Pick<DeckState, "entries" | "pins" | "activeDeckId"> & Partial<Pick<DeckState, "deckName" | "format">>) => void;
  setDeckName: (name: string) => void;
  loadFromSnapshot: (decoded: ShareableDecoded) => Promise<void>;

  // Card pinning (post-generation locks)
  /** Pin a card at the given quantity (defaults to its current mainboard quantity). */
  pinCard: (oracleId: string, quantity?: number) => void;
  unpinCard: (oracleId: string) => void;
  setPinQuantity: (oracleId: string, quantity: number) => void;
  isPinned: (oracleId: string) => boolean;
}

function makeId(): string {
  return `deck_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * Keep the pins map consistent with mainboard edits. Pins only track mainboard
 * cards. If a mainboard card is removed, drop its pin; if its quantity drops
 * below the pinned amount, clamp the pin down.
 */
function prunePin(
  pins: Record<string, number>,
  oracleId: string,
  board: "main" | "side",
  removed: boolean,
  newMainQty: number
): Record<string, number> {
  if (board !== "main") return pins;
  if (!(oracleId in pins)) return pins;
  if (removed) {
    const next = { ...pins };
    delete next[oracleId];
    return next;
  }
  if (pins[oracleId] > newMainQty) {
    return { ...pins, [oracleId]: newMainQty };
  }
  return pins;
}

function revalidate(
  entries: DeckEntry[], format?: ConstructedFormat
): { validation: ValidationResult; companionCheck: CompanionCheckResult | null } {
  const validation = validateDeck(entries, format);
  // Check properties once per entry; never allocate one slot per untrusted copy.
  const sideCards = entries.filter(e => e.board === "side" && e.quantity > 0).map(e => e.card);
  const mainCards = entries.filter(e => e.board === "main" && e.quantity > 0).map(e => e.card);
  const companionCheck = checkCompanionRestriction(sideCards, mainCards, validation.mainCount);
  return { validation, companionCheck };
}

function entriesToRecord(entries: DeckEntry[], board: "main" | "side"): Record<string, number> {
  return Object.fromEntries(
    entries.filter(e => e.board === board).map(e => [e.card.oracleId, e.quantity])
  );
}

export const useDeckStore = create<DeckState>()((set, get) => ({
  activeDeckId: makeId(),
  deckId: null,
  deckName: "New Deck",
  format: "standard",
  entries: [],
  pins: {},
  previousVersion: null,
  savedDecks: [],
  validation: {
    legal: false,
    mainCount: 0,
    sideCount: 0,
    violations: [{ rule: "MIN_60", message: "Mainboard has 0 cards — minimum is 60." }],
  },
  companionCheck: null,

  // ── Multi-deck ───────────────────────────────────────────────────────────

  async loadSavedDecks() {
    const decks = await db.savedDecks.orderBy("updatedAt").reverse().toArray();
    set({ savedDecks: decks });
  },

  async saveCurrentDeck(options) {
    const snapshot = options?.snapshot ?? snapshotOf(get());
    const { activeDeckId, deckName, entries, pins, format } = snapshot;
    if (activeDeckId === get().activeDeckId) useSaveStatus.setState({ status: "saving" });
    const record: SavedDeck = {
      id:        activeDeckId,
      name:      deckName,
      format,
      updatedAt: Date.now(),
      mainboard: entriesToRecord(entries, "main"),
      sideboard: entriesToRecord(entries, "side"),
      wins:      0,
      losses:    0,
      draws:     0,
      pins:      { ...pins },
    };
    try {
      const existing = await db.savedDecks.get(activeDeckId);
      if (existing) {
        record.wins   = existing.wins;
        record.losses = existing.losses;
        record.draws  = existing.draws;
      }
      await db.savedDecks.put(record);
    } catch (e) {
      appLog.error("deck", `Could not save "${deckName || "Untitled deck"}".`, e);
      useSaveStatus.setState({ unsaved: snapshot, ...(activeDeckId === get().activeDeckId ? { status: "error" as const } : {}) });
      throw e;
    }
    // An edit made while writing is still waiting for the next save.
    if (sameSnapshot(snapshot, snapshotOf(get()))) useSaveStatus.setState({ status: "saved" });
    if (useSaveStatus.getState().unsaved?.activeDeckId === activeDeckId) useSaveStatus.setState({ unsaved: null });
    if (!options?.silent) appLog.info("deck", `Saved "${deckName || "Untitled deck"}".`);
    const decks = await db.savedDecks.orderBy("updatedAt").reverse().toArray();
    set({ savedDecks: decks });
  },

  async loadSavedDeck(id: string) {
    const saved = await db.savedDecks.get(id);
    if (!saved) return;

    const allOracleIds = [
      ...Object.keys(saved.mainboard),
      ...Object.keys(saved.sideboard),
    ];
    const cards = await db.cards.where("oracleId").anyOf(allOracleIds).toArray();
    const cardMap = new Map(cards.map(c => [c.oracleId, c]));

    const entries: DeckEntry[] = [];
    for (const [oracleId, qty] of Object.entries(saved.mainboard)) {
      const card = cardMap.get(oracleId);
      if (card) entries.push({ card, quantity: qty, board: "main" });
    }
    for (const [oracleId, qty] of Object.entries(saved.sideboard)) {
      const card = cardMap.get(oracleId);
      if (card) entries.push({ card, quantity: qty, board: "side" });
    }

    // Only keep pins for cards still present in the loaded mainboard.
    const mainIds = new Set(entries.filter((e) => e.board === "main").map((e) => e.card.oracleId));
    const pins: Record<string, number> = {};
    for (const [oracleId, qty] of Object.entries(saved.pins ?? {})) {
      if (mainIds.has(oracleId)) pins[oracleId] = qty;
    }

    const format = saved.format ?? "standard";
    set({
      previousVersion: null,
      activeDeckId: saved.id,
      deckName:     saved.name,
      entries,
      pins,
      format,
      ...revalidate(entries, format),
    });
    const missing = Object.keys(saved.mainboard).length + Object.keys(saved.sideboard).length - entries.length;
    if (missing > 0) appLog.warn("deck", `Opened "${saved.name}", but ${missing} card${missing === 1 ? " is" : "s are"} missing from your card data.`);
    else appLog.info("deck", `Opened "${saved.name}".`);
  },

  async deleteSavedDeck(id: string) {
    await db.savedDecks.delete(id);
    appLog.info("deck", "Deleted a saved deck.");
    const decks = await db.savedDecks.orderBy("updatedAt").reverse().toArray();
    set({ savedDecks: decks });
  },

  async renameSavedDeck(id: string, name: string) {
    const trimmed = name.trim();
    if (!trimmed) return;
    await db.savedDecks.update(id, { name: trimmed });
    // If this is the active deck, update deckName in store too
    if (get().activeDeckId === id) set({ deckName: trimmed });
    const decks = await db.savedDecks.orderBy("updatedAt").reverse().toArray();
    set({ savedDecks: decks });
  },

  newDeck(format: ConstructedFormat = "standard") {
    const entries: DeckEntry[] = [];
    set({
      activeDeckId: makeId(),
      deckId:       null,
      deckName:     "New Deck",
      format,
      entries,
      pins:         {},
      previousVersion: null,
      ...revalidate(entries, format),
    });
  },

  setFormat(format) {
    const { entries } = get();
    set({ format, ...revalidate(entries, format) });
  },

  // ── Card editing ──────────────────────────────────────────────────────────

  addCard(card, board) {
    const { entries, format } = get();
    const existing   = entries.find(e => e.card.oracleId === card.oracleId && e.board === board);
    const maxCopies  = maxCopiesForCard(card, format);
    const total = entries.filter(e => e.card.oracleId === card.oracleId).reduce((sum, e) => sum + e.quantity, 0);
    if (total >= maxCopies) return;

    let updated: DeckEntry[];
    if (existing) {
      if (existing.quantity >= maxCopies) return;
      updated = entries.map(e =>
        e.card.oracleId === card.oracleId && e.board === board
          ? { ...e, quantity: e.quantity + 1 }
          : e
      );
    } else {
      updated = [...entries, { card, quantity: 1, board }];
    }
    set({ entries: updated, ...revalidate(updated, format) });
  },

  importEntries(incoming, replace) {
    if (!Array.isArray(incoming)) throw new Error("Deck entries must be an array.");
    assertDeckBudget(incoming);
    for (const entry of incoming) {
      if (!entry.card || typeof entry.card.oracleId !== "string" || !entry.card.oracleId ||
          (entry.board !== "main" && entry.board !== "side")) throw new Error("Invalid imported card or board.");
    }
    const current = get();
    const updated = new Map<string, DeckEntry>();
    if (!replace) {
      for (const entry of current.entries) updated.set(JSON.stringify([entry.board, entry.card.oracleId]), { ...entry });
    }
    let added = 0;
    for (const entry of incoming) {
      const key = JSON.stringify([entry.board, entry.card.oracleId]);
      const existing = updated.get(key);
      const previous = existing?.quantity ?? 0;
      // Preserve the editing cap without looping once per requested copy.
      const otherBoardQuantity = [...updated.values()]
        .filter(e => e.card.oracleId === entry.card.oracleId && e.board !== entry.board)
        .reduce((sum, e) => sum + e.quantity, 0);
      const available = Math.max(0, maxCopiesForCard(existing?.card ?? entry.card, current.format) - otherBoardQuantity);
      const quantity = Math.max(previous, Math.min(previous + entry.quantity, available));
      if (quantity > 0) updated.set(key, { ...(existing ?? entry), quantity });
      added += quantity - previous;
    }
    const entries = [...updated.values()];
    assertDeckBudget(entries);
    const validation = revalidate(entries, current.format); // All work completes before any state change.
    set({ entries, ...validation, ...(replace ? { pins: {}, activeDeckId: makeId() } : {}) });
    return added;
  },

  applyGeneratedDeck(incoming, format, name, options) {
    assertDeckBudget(incoming);
    const current = get();
    const entries = incoming.map((entry) => {
      const wasLocked = current.entries.some((old) => old.board === entry.board &&
        old.card.oracleId === entry.card.oracleId && old.quantityLocked);
      return { ...entry, ...(wasLocked ? { quantityLocked: true } : {}) };
    });
    const checked = revalidate(entries, format);
    for (const [oracleId, quantity] of Object.entries(current.pins)) {
      const actual = entries.filter((entry) => entry.board === "main" && entry.card.oracleId === oracleId)
        .reduce((sum, entry) => sum + entry.quantity, 0);
      if (actual !== quantity) {
        checked.validation.violations.push({
          rule: "PIN_QUANTITY",
          message: `Pinned card ${oracleId} requires exactly ${quantity} mainboard copies; received ${actual}.`,
        });
        checked.validation.legal = false;
      }
    }
    if (!checked.validation.legal) return checked.validation;
    const previousVersion = options?.keepPrevious ? current.previousVersion : current.entries.length > 0
      ? { entries: current.entries, deckName: current.deckName, pins: { ...current.pins }, format: current.format }
      : null;
    set({ entries, format, previousVersion, ...(name === undefined ? {} : { deckName: name }), ...checked });
    return checked.validation;
  },

  restorePreviousVersion() {
    const prev = get().previousVersion;
    if (!prev) return;
    set({ entries: prev.entries, deckName: prev.deckName, pins: prev.pins, format: prev.format, previousVersion: null, ...revalidate(prev.entries, prev.format) });
    appLog.info("deck", "Went back to the deck from before generating.");
  },

  removeCard(oracleId, board) {
    const { entries, pins, format } = get();
    const existing   = entries.find(e => e.card.oracleId === oracleId && e.board === board);
    if (!existing) return;
    const removed = existing.quantity <= 1;
    const updated = removed
      ? entries.filter(e => !(e.card.oracleId === oracleId && e.board === board))
      : entries.map(e =>
          e.card.oracleId === oracleId && e.board === board
            ? { ...e, quantity: e.quantity - 1 }
            : e
        );
    set({ entries: updated, pins: prunePin(pins, oracleId, board, removed, existing.quantity - 1), ...revalidate(updated, format) });
  },

  setQuantity(oracleId, board, qty) {
    const { entries, pins, format }  = get();
    const card         = entries.find(e => e.card.oracleId === oracleId)?.card;
    const otherBoardQuantity = entries.filter(e => e.card.oracleId === oracleId && e.board !== board)
      .reduce((sum, e) => sum + e.quantity, 0);
    const maxCopies    = Math.max(0, (card ? maxCopiesForCard(card, format) : 4) - otherBoardQuantity);
    const clampedQty   = Math.max(0, Math.min(qty, maxCopies));

    let updated: DeckEntry[];
    if (clampedQty === 0) {
      updated = entries.filter(e => !(e.card.oracleId === oracleId && e.board === board));
    } else {
      const exists = entries.some(e => e.card.oracleId === oracleId && e.board === board);
      if (!exists) return;
      updated = entries.map(e =>
        e.card.oracleId === oracleId && e.board === board
          ? { ...e, quantity: clampedQty }
          : e
      );
    }
    set({ entries: updated, pins: prunePin(pins, oracleId, board, clampedQty === 0, clampedQty), ...revalidate(updated, format) });
  },

  toggleQuantityLock(oracleId) {
    const { entries } = get();
    const updated = entries.map((e) =>
      e.card.oracleId === oracleId && e.board === "main"
        ? { ...e, quantityLocked: !e.quantityLocked }
        : e
    );
    set({ entries: updated });
  },

  moveCard(oracleId, from, to) {
    const { entries, pins, format }    = get();
    const entry          = entries.find(e => e.card.oracleId === oracleId && e.board === from);
    if (!entry) return;

    const withoutSource  = entries.filter(e => !(e.card.oracleId === oracleId && e.board === from));
    const destExisting   = withoutSource.find(e => e.card.oracleId === oracleId && e.board === to);
    const maxCopies      = maxCopiesForCard(entry.card, format);

    const updated: DeckEntry[] = destExisting
      ? withoutSource.map(e =>
          e.card.oracleId === oracleId && e.board === to
            ? { ...e, quantity: Math.min(e.quantity + entry.quantity, maxCopies) }
            : e
        )
      : [...withoutSource, { ...entry, board: to }];

    set({ entries: updated, pins: prunePin(pins, oracleId, from, true, 0), ...revalidate(updated, format) });
  },

  clearDeck() {
    const entries: DeckEntry[] = [];
    set({ entries, pins: {}, activeDeckId: makeId(), ...revalidate(entries, get().format) });
  },

  restoreDeck({ entries, pins, activeDeckId, deckName = get().deckName, format = get().format }) {
    set({ entries, pins, activeDeckId, deckName, format, ...revalidate(entries, format) });
  },

  setDeckName(name) {
    set({ deckName: name });
  },

  async loadFromSnapshot(decoded: ShareableDecoded) {
    // Re-check here: callers can bypass the URL decoder entirely.
    assertShareableDecoded(decoded);
    const allPairs  = [
      ...decoded.main.map(([q, id]) => ({ q, id, board: "main" as const })),
      ...decoded.side.map(([q, id]) => ({ q, id, board: "side" as const })),
    ];
    const oracleIds = allPairs.map(p => p.id);
    const cards     = await db.cards.where("oracleId").anyOf(oracleIds).toArray();
    const cardMap   = new Map(cards.map(c => [c.oracleId, c]));

    const entries: DeckEntry[] = [];
    for (const { q, id, board } of allPairs) {
      const card = cardMap.get(id);
      if (card) entries.push({ card, quantity: q, board });
    }
    set({ entries, pins: {}, deckName: decoded.name, activeDeckId: makeId(), ...revalidate(entries, get().format) });
  },

  // ── Card pinning ────────────────────────────────────────────────────────────

  pinCard(oracleId, quantity) {
    const { entries, pins } = get();
    const mainEntry = entries.find((e) => e.card.oracleId === oracleId && e.board === "main");
    if (!mainEntry) return; // only mainboard cards can be pinned
    const qty = Math.max(1, Math.floor(quantity ?? mainEntry.quantity));
    set({ pins: { ...pins, [oracleId]: Math.min(qty, mainEntry.quantity) } });
  },

  unpinCard(oracleId) {
    const { pins } = get();
    if (!(oracleId in pins)) return;
    const next = { ...pins };
    delete next[oracleId];
    set({ pins: next });
  },

  setPinQuantity(oracleId, quantity) {
    const { entries, pins } = get();
    if (!(oracleId in pins)) return;
    const mainEntry = entries.find((e) => e.card.oracleId === oracleId && e.board === "main");
    if (!mainEntry) return;
    const qty = Math.max(1, Math.min(Math.floor(quantity), mainEntry.quantity));
    set({ pins: { ...pins, [oracleId]: qty } });
  },

  isPinned(oracleId) {
    return oracleId in get().pins;
  },
}));

const mainCache = new WeakMap<DeckEntry[], DeckEntry[]>();
const sideCache = new WeakMap<DeckEntry[], DeckEntry[]>();

export function useMainboardEntries() {
  return useDeckStore(s => {
    const cached = mainCache.get(s.entries);
    if (cached) return cached;
    const filtered = s.entries.filter(e => e.board === "main");
    mainCache.set(s.entries, filtered);
    return filtered;
  });
}
export function useSideboardEntries() {
  return useDeckStore(s => {
    const cached = sideCache.get(s.entries);
    if (cached) return cached;
    const filtered = s.entries.filter(e => e.board === "side");
    sideCache.set(s.entries, filtered);
    return filtered;
  });
}
