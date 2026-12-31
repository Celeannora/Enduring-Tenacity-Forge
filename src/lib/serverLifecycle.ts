/**
 * Heartbeat and restart bridge for the launcher-managed local app server.
 * In-app restart requests are handed to the launcher, which safely replaces the
 * exact Vite process it owns. Ordinary web deployments simply reload the page.
 */
import { appLog } from "./appLog";

const BEAT_MS = 15_000;
const RESTART_TIMEOUT_MS = 30_000;
const CONTROL_HEADER = "X-ETF-App-Control";
let activeTab: string | null = null;

function getTabId(): string {
  activeTab ??= (crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`)
    .replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40);
  return activeTab;
}

export function startServerHeartbeat(): void {
  if (typeof window === "undefined") return;
  const tab = getTabId();
  let mode: "unknown" | "managed" | "unsupported" = "unknown";
  let lost = false;
  let interval: number | undefined;
  const beat = async () => {
    if (mode === "unsupported") return;
    try {
      const response = await fetch(`/__etf/alive?tab=${tab}`, { method: "POST", cache: "no-store", keepalive: true });
      if (mode === "unknown") {
        mode = response.headers.get(CONTROL_HEADER) === "1" ? "managed" : "unsupported";
        if (mode === "managed") {
          appLog.info("server", "Connected to the launcher-managed app server. It closes after the last app tab, and can restart from Settings.");
        } else if (interval !== undefined) {
          window.clearInterval(interval);
          interval = undefined;
        }
      }
      if (lost) { lost = false; appLog.success("server", "Reconnected to the local app server."); }
    } catch {
      if (mode === "managed" && !lost) {
        lost = true;
        appLog.warn("server", "The local app server is not responding. If you closed the launcher, start the app again with Start Enduring Tenacity.");
      }
    }
  };
  void beat();
  interval = window.setInterval(() => { void beat(); }, BEAT_MS);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") void beat(); });
  window.addEventListener("pagehide", () => { navigator.sendBeacon?.(`/__etf/bye?tab=${tab}`); }, { once: true });
}

/** Restart the owned local server and reload this tab; return false for ordinary web servers. */
export async function restartApplication(): Promise<boolean> {
  if (typeof window === "undefined") return false;
  const response = await fetch("/__etf/restart", { method: "POST", cache: "no-store" });
  if (response.headers.get(CONTROL_HEADER) !== "1") {
    window.location.reload();
    return false;
  }
  if (!response.ok) throw new Error(`The app server rejected the restart request (${response.status}).`);

  const tab = getTabId();
  const deadline = Date.now() + RESTART_TIMEOUT_MS;
  let serverWentDown = false;
  while (Date.now() < deadline) {
    await new Promise((resolve) => window.setTimeout(resolve, 300));
    try {
      const health = await fetch(`/__etf/alive?tab=${tab}`, { method: "POST", cache: "no-store" });
      if (!health.ok) continue;
      if (serverWentDown && health.headers.get(CONTROL_HEADER) === "1") {
        window.location.reload();
        return true;
      }
    } catch {
      serverWentDown = true;
    }
  }
  throw new Error("The launcher did not restart the app server in time. Use R in the launcher window or reopen the app.");
}
