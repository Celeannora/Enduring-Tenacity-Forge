/**
 * appLog.ts — A small, bounded activity log for the whole app.
 *
 * Records what the app did (card data, generation, engine connection, test runs,
 * exports) plus unexpected errors, so a player can see what happened and copy it
 * into a bug report. Kept in memory and mirrored to localStorage (last 500 entries).
 */
import { useSyncExternalStore } from "react";

export type LogLevel = "info" | "success" | "warn" | "error";
export type LogSource = "app" | "cards" | "deck" | "generator" | "engine" | "test" | "server" | "console";

export interface LogEntry {
  id: number;
  at: number;
  level: LogLevel;
  source: LogSource;
  message: string;
  detail?: string;
}

export const LOG_SOURCES: { id: LogSource; label: string }[] = [
  { id: "app", label: "App" },
  { id: "cards", label: "Card data" },
  { id: "deck", label: "Deck" },
  { id: "generator", label: "Generator" },
  { id: "engine", label: "Forge engine" },
  { id: "test", label: "Testing" },
  { id: "server", label: "Local server" },
  { id: "console", label: "Browser console" },
];

const KEY = "etf-app-log-v1";
const MAX = 500;
const MAX_TEXT = 2000;

let entries: LogEntry[] = load();
let nextId = entries.reduce((m, e) => Math.max(m, e.id), 0) + 1;
const listeners = new Set<() => void>();
let saveTimer: ReturnType<typeof setTimeout> | null = null;

function load(): LogEntry[] {
  try {
    const raw = typeof localStorage === "undefined" ? null : localStorage.getItem(KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? (parsed as LogEntry[]).filter(e => e && typeof e.message === "string").slice(-MAX) : [];
  } catch {
    return [];
  }
}

function persist() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try { localStorage.setItem(KEY, JSON.stringify(entries)); } catch { /* storage full or blocked */ }
  }, 500);
}

function clip(s: string): string {
  return s.length > MAX_TEXT ? s.slice(0, MAX_TEXT - 1) + "…" : s;
}

export function log(level: LogLevel, source: LogSource, message: string, detail?: unknown): void {
  const entry: LogEntry = { id: nextId++, at: Date.now(), level, source, message: clip(message) };
  if (detail !== undefined && detail !== null && detail !== "") {
    entry.detail = clip(detail instanceof Error ? `${detail.name}: ${detail.message}` : typeof detail === "string" ? detail : safeJson(detail));
  }
  entries = [...entries.slice(-(MAX - 1)), entry];
  persist();
  listeners.forEach(l => l());
}

function safeJson(v: unknown): string {
  try { return JSON.stringify(v); } catch { return String(v); }
}

export const appLog = {
  info: (s: LogSource, m: string, d?: unknown) => log("info", s, m, d),
  success: (s: LogSource, m: string, d?: unknown) => log("success", s, m, d),
  warn: (s: LogSource, m: string, d?: unknown) => log("warn", s, m, d),
  error: (s: LogSource, m: string, d?: unknown) => log("error", s, m, d),
};

export function clearLog(): void {
  entries = [];
  persist();
  listeners.forEach(l => l());
}

export function getLog(): readonly LogEntry[] { return entries; }

function subscribe(l: () => void) {
  listeners.add(l);
  return () => { listeners.delete(l); };
}

export function useAppLog(): readonly LogEntry[] {
  return useSyncExternalStore(subscribe, getLog, getLog);
}

/** Problems since the log viewer was last opened, for the header badge. */
let seenUpTo = 0;
export function markLogSeen(): void { seenUpTo = nextId - 1; listeners.forEach(l => l()); }
export function unseenProblems(list: readonly LogEntry[]): number {
  return list.filter(e => e.id > seenUpTo && (e.level === "error" || e.level === "warn") && e.source !== "console").length;
}

export function formatLog(list: readonly LogEntry[]): string {
  return list.map(e => {
    const t = new Date(e.at).toISOString();
    return `${t} ${e.level.toUpperCase().padEnd(7)} [${e.source}] ${e.message}${e.detail ? `\n    ${e.detail}` : ""}`;
  }).join("\n");
}

let captured = false;
/** Record uncaught errors and console warnings/errors. Safe to call more than once. */
export function captureGlobalErrors(): void {
  if (captured || typeof window === "undefined") return;
  captured = true;
  window.addEventListener("error", (e) => log("error", "app", e.message || "Unexpected error", e.error ?? `${e.filename}:${e.lineno}`));
  window.addEventListener("unhandledrejection", (e) => log("error", "app", "Unhandled promise rejection", e.reason));
  for (const level of ["warn", "error"] as const) {
    // eslint-disable-next-line no-console -- wrapping only warn/error, chosen above
    const orig = console[level].bind(console);
    // eslint-disable-next-line no-console -- see above
    console[level] = (...args: unknown[]) => {
      orig(...args);
      try {
        const text = args.map(a => (a instanceof Error ? a.message : typeof a === "string" ? a : safeJson(a))).join(" ");
        log(level, "console", text);
      } catch { /* never break console */ }
    };
  }
}
