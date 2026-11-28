/**
 * serverLifecycle.ts — Tells the local app server this tab is open, so the server
 * (and the Forge engine with it) can stop on its own once every tab is closed.
 * Only active against the dev server the launcher runs; a static build skips it.
 */
import { appLog } from "./appLog";

const BEAT_MS = 15_000;

export function startServerHeartbeat(): void {
  if (!import.meta.env.DEV || typeof window === "undefined") return;
  const tab = (crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40);
  let announced = false;
  let lost = false;
  const beat = async () => {
    try {
      const r = await fetch(`/__etf/alive?tab=${tab}`, { method: "POST", cache: "no-store", keepalive: true });
      if (!announced) {
        announced = true;
        if (r.headers.get("X-ETF-Auto-Exit") === "1") {
          appLog.info("server", "Connected to the local app server. It stops by itself about 20 seconds after the last app tab closes.");
        }
      }
      if (lost) { lost = false; appLog.success("server", "Reconnected to the local app server."); }
    } catch {
      if (!lost) { lost = true; appLog.warn("server", "The local app server is not responding. If you closed the launcher, start the app again with Setup and Play."); }
    }
  };
  void beat();
  setInterval(() => { void beat(); }, BEAT_MS);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") void beat(); });
  window.addEventListener("pagehide", () => { navigator.sendBeacon?.(`/__etf/bye?tab=${tab}`); });
}
