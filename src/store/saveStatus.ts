/**
 * Whether the active deck is on disk. Kept apart from the deck itself so the
 * save code, autosave and the status UI can share it.
 */
import { create } from "zustand";
import type { DeckState } from "./deckStore";

/** Everything needed to write a deck, or put it back exactly as it was. */
export type DeckSnapshot = Pick<DeckState, "activeDeckId" | "deckName" | "entries" | "pins" | "format">;

interface SaveStatusState {
  /** "saving" also covers the short wait before autosave writes. */
  status: "idle" | "saving" | "saved" | "error";
  /** The last deck that could not be written. It may no longer be the active deck. */
  unsaved: DeckSnapshot | null;
  /** The deck that "New deck" replaced, for Undo. */
  replaced: DeckSnapshot | null;
}

export const useSaveStatus = create<SaveStatusState>()(() => ({ status: "idle", unsaved: null, replaced: null }));

export const snapshotOf = ({ activeDeckId, deckName, entries, pins, format }: DeckSnapshot): DeckSnapshot =>
  ({ activeDeckId, deckName, entries, pins, format });

export const sameSnapshot = (a: DeckSnapshot, b: DeckSnapshot): boolean =>
  a.activeDeckId === b.activeDeckId && a.deckName === b.deckName && a.entries === b.entries && a.pins === b.pins && a.format === b.format;
