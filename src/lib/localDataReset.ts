import { db } from "./db";

const RESET_CHANNEL_NAME = "etf-local-data-reset-v1";
let resetChannel: BroadcastChannel | null = null;

/** Reload other open app tabs so they cannot restore stale in-memory data. */
export function watchForLocalDataReset(beforeReload?: () => void): void {
  if (typeof window === "undefined" || typeof BroadcastChannel === "undefined" || resetChannel) return;

  resetChannel = new BroadcastChannel(RESET_CHANNEL_NAME);
  resetChannel.onmessage = (event: MessageEvent) => {
    if (event.data !== "reset") return;
    beforeReload?.();
    window.location.reload();
  };
  window.addEventListener("pagehide", () => {
    resetChannel?.close();
    resetChannel = null;
  }, { once: true });
}

/** Remove this app's data for the current origin. The caller should reload on success. */
export async function clearLocalAppData(): Promise<void> {
  resetChannel?.postMessage("reset");

  // Dexie deletes the app's IndexedDB, including cards, decks, matches, and caches.
  await db.delete();

  window.localStorage.clear();
  window.sessionStorage.clear();

  if ("caches" in window) {
    const cacheNames = await window.caches.keys();
    await Promise.all(cacheNames.map((cacheName) => window.caches.delete(cacheName)));
  }
}
