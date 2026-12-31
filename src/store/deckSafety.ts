/** Actions that replace or re-save the active deck without losing work. */
import { useDeckStore } from "./deckStore";
import { snapshotOf, useSaveStatus } from "./saveStatus";
import { appLog } from "../lib/appLog";

let starting = false;

/** True unless autosave already has this exact deck on disk. */
const needsSave = () => useDeckStore.getState().entries.length > 0 && useSaveStatus.getState().status !== "saved";

/**
 * Save the active deck, then start an empty one in the same format and offer
 * Undo. If the save fails the current deck stays open and this returns false.
 */
export async function startNewDeck(): Promise<boolean> {
  if (starting) return false;
  starting = true;
  try {
    if (useDeckStore.getState().entries.length === 0) {
      useDeckStore.getState().newDeck(useDeckStore.getState().format);
      return true;
    }
    if (needsSave()) {
      try { await useDeckStore.getState().saveCurrentDeck({ silent: true }); }
      catch { return false; } // The save status shows the failure.
    }
    const st = useDeckStore.getState();
    const replaced = snapshotOf(st);
    st.newDeck(st.format);
    useSaveStatus.setState({ replaced });
    appLog.info("deck", `Saved "${replaced.deckName || "Untitled deck"}" and started a new deck.`);
    return true;
  } finally { starting = false; }
}

/** Save the active deck, then open another. A deck that cannot be saved stays available through the save notice. */
export async function openSavedDeck(id: string): Promise<void> {
  if (needsSave()) {
    try { await useDeckStore.getState().saveCurrentDeck({ silent: true }); } catch { /* shown by the save notice */ }
  }
  await useDeckStore.getState().loadSavedDeck(id);
}

/** Reopen the deck that "New deck" replaced. Cards added since are autosaved as their own deck. */
export function undoNewDeck(): void {
  const { replaced } = useSaveStatus.getState();
  if (!replaced) return;
  useDeckStore.getState().restoreDeck(replaced);
  useSaveStatus.setState({ replaced: null });
}

/** Try again to write the deck that failed to save, even if another deck is open now. */
export async function retrySave(): Promise<void> {
  const { unsaved } = useSaveStatus.getState();
  const st = useDeckStore.getState();
  const other = unsaved && unsaved.activeDeckId !== st.activeDeckId ? unsaved : undefined;
  try { await st.saveCurrentDeck({ silent: true, snapshot: other }); } catch { /* the status keeps showing the failure */ }
}
