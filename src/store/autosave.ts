/**
 * Autosave: the active deck is written to the saved-deck table shortly after
 * every change, and the last active deck reopens on the next visit. Without
 * this, a reload silently threw away everything built in the session.
 */
import { useDeckStore } from "./deckStore";
import { db } from "../lib/db";
import { appLog } from "../lib/appLog";

export const ACTIVE_DECK_KEY = "etf-active-deck-v1";
const DELAY_MS = 800;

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
        appLog.info("deck", "Reopened the deck you were working on.");
      }
    } catch (e) {
      appLog.warn("deck", "Could not reopen the last deck.", e);
    }
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const unsub = store.subscribe((s, prev) => {
    if (s.activeDeckId !== prev.activeDeckId && s.entries.length > 0) writeActive(s.activeDeckId);
    const changed = s.entries !== prev.entries || s.deckName !== prev.deckName || s.pins !== prev.pins || s.format !== prev.format;
    if (!changed || s.entries.length === 0) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      const st = store.getState();
      if (st.entries.length === 0) return;
      writeActive(st.activeDeckId);
      void st.saveCurrentDeck({ silent: true }).catch((e) => appLog.warn("deck", "Autosave failed.", e));
    }, DELAY_MS);
  });
  return () => { unsub(); if (timer) clearTimeout(timer); };
}
