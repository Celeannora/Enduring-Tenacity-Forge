/**
 * Autosave: the active deck is written to the saved-deck table shortly after
 * every change, and the last active deck reopens on the next visit. Without
 * this, a reload silently threw away everything built in the session.
 */
import { useDeckStore } from "./deckStore";
import { db } from "../lib/db";
import { appLog } from "../lib/appLog";
import { snapshotOf, useSaveStatus, type DeckSnapshot } from "./saveStatus";

export const ACTIVE_DECK_KEY = "etf-active-deck-v1";
const DELAY_MS = 800;

/** Set while local data is being erased, so a late save cannot bring a deck back. */
let suspended = false;
export function setAutosaveSuspended(value: boolean) { suspended = value; }

function readActive(): string | null {
  try { return localStorage.getItem(ACTIVE_DECK_KEY); } catch { return null; }
}
function writeActive(id: string) {
  try { localStorage.setItem(ACTIVE_DECK_KEY, id); } catch { /* private mode */ }
}

/** Reopen the last active deck (if any), then save every later change. Returns a stop function. */
export async function startAutosave(): Promise<() => void> {
  const store = useDeckStore;
  const last = readActive();
  if (last && store.getState().entries.length === 0) {
    try {
      if (await db.savedDecks.get(last)) {
        await store.getState().loadSavedDeck(last);
        useSaveStatus.setState({ status: "saved" });
        appLog.info("deck", "Reopened the deck you were working on.");
      }
    } catch (e) {
      appLog.warn("deck", "Could not reopen the last deck.", e);
    }
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancelTimer = () => { if (timer) clearTimeout(timer); timer = undefined; };
  /** Write a deck now. Failures are logged and shown by the save status. */
  const save = (snapshot?: DeckSnapshot) => {
    if (suspended) return;
    void store.getState().saveCurrentDeck({ silent: true, snapshot }).catch(() => undefined);
  };
  const flush = () => {
    if (!timer) return;
    cancelTimer();
    if (store.getState().entries.length > 0) save();
  };
  const unsub = store.subscribe((s, prev) => {
    const switched = s.activeDeckId !== prev.activeDeckId;
    if (switched) {
      // Edits still waiting for the timer belong to the deck being left.
      if (timer) {
        cancelTimer();
        if (prev.entries.length > 0) save(snapshotOf(prev));
      }
      if (s.entries.length > 0) writeActive(s.activeDeckId);
      // A deck that was just opened is already on disk; saving it again would only drop cards missing from the library.
      const failed = useSaveStatus.getState().unsaved?.activeDeckId === s.activeDeckId;
      if (!failed && s.entries.length > 0 && s.savedDecks.some((d) => d.id === s.activeDeckId)) {
        useSaveStatus.setState({ status: "saved" });
        return;
      }
    }
    const changed = switched || s.entries !== prev.entries || s.deckName !== prev.deckName || s.pins !== prev.pins || s.format !== prev.format;
    if (!changed) return;
    if (s.entries.length === 0) {
      // Clearing the list keeps the last saved version, including edits still waiting for the timer.
      if (timer && prev.entries.length > 0) save(snapshotOf(prev));
      cancelTimer();
      useSaveStatus.setState({ status: "idle" });
      return;
    }
    useSaveStatus.setState({ status: "saving" });
    cancelTimer();
    timer = setTimeout(() => {
      timer = undefined;
      writeActive(store.getState().activeDeckId);
      save();
    }, DELAY_MS);
  });

  // Do not wait out the delay when the page is being hidden or closed.
  const onHide = () => { if (document.visibilityState === "hidden") flush(); };
  const onBeforeUnload = (e: BeforeUnloadEvent) => {
    flush();
    if (!suspended && useSaveStatus.getState().unsaved) e.preventDefault();
  };
  document.addEventListener("visibilitychange", onHide);
  window.addEventListener("pagehide", flush);
  window.addEventListener("beforeunload", onBeforeUnload);
  return () => {
    unsub();
    cancelTimer();
    document.removeEventListener("visibilitychange", onHide);
    window.removeEventListener("pagehide", flush);
    window.removeEventListener("beforeunload", onBeforeUnload);
  };
}
