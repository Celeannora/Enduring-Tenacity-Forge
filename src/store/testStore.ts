import { create } from "zustand";
import type { GauntletMode, GauntletProgress, MatchupOutcome } from "../lib/engine";
import type { CardRecord } from "../lib/types";

/**
 * Test-run state lives outside the Test screen so results survive switching
 * to Build to edit the deck, and so a run keeps reporting while you do.
 */

export type Scope = "quick" | "top8" | "full" | "custom";

export interface TestedInfo { signature: string; at: Date; scope: string; games: number; opponents: number; deckId: string }

/** Compact summary of one test run, kept per deck so versions can be compared. */
export interface RunSummary {
  at: number;
  signature: string;
  scope: string;
  wins: number;
  losses: number;
  weightedWinRate: number | null;
  matchups: { id: string; name: string; wins: number; losses: number }[];
  /** Changes applied from test feedback just before this run, e.g. "-1 Dud". */
  changes?: string[];
  /** The same changes as quantities, so they can be undone after the retest. */
  changeSet?: { oracleId: string; name: string; delta: number }[];
}

type Updater<T> = T | ((prev: T) => T);
const apply = <T,>(u: Updater<T>, prev: T): T => (typeof u === "function" ? (u as (p: T) => T)(prev) : u);

const HISTORY_KEY = "etf-test-history-v1";
const MAX_PER_DECK = 8;
const MAX_DECKS = 30;

function loadHistory(): Record<string, RunSummary[]> {
  try {
    const raw = typeof localStorage === "undefined" ? null : localStorage.getItem(HISTORY_KEY);
    const v: unknown = raw ? JSON.parse(raw) : {};
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, RunSummary[]>) : {};
  } catch { return {}; }
}
function saveHistory(h: Record<string, RunSummary[]>) {
  try { localStorage.setItem(HISTORY_KEY, JSON.stringify(h)); } catch { /* storage full or blocked */ }
}

interface TestState {
  scope: Scope;
  gauntletMode: GauntletMode;
  selected: string[];
  games: number;
  aiProfile: string;
  running: boolean;
  progress: GauntletProgress | null;
  results: MatchupOutcome[];
  tested: TestedInfo | null;
  error: string | null;
  abort: AbortController | null;
  history: Record<string, RunSummary[]>;
  /** A run of any kind (matchups, Auto-improve, championship) has started since the last reset. */
  hasRunData: boolean;
  /** Goes up on every reset, so panels can drop the logs and results they hold themselves. */
  resetCount: number;
  /** A head-to-head test of proposed changes against the current list. */
  trial: TrialState | null;
  /** Changes waiting to be credited to the next run of this deck signature. */
  pendingChanges: { deckId: string; signature: string; changes: string[]; changeSet: { oracleId: string; name: string; delta: number }[] } | null;

  setScope: (u: Updater<Scope>) => void;
  setGauntletMode: (u: Updater<GauntletMode>) => void;
  setSelected: (u: Updater<string[]>) => void;
  setGames: (u: Updater<number>) => void;
  setAiProfile: (u: Updater<string>) => void;
  setRunning: (u: Updater<boolean>) => void;
  setProgress: (u: Updater<GauntletProgress | null>) => void;
  setResults: (u: Updater<MatchupOutcome[]>) => void;
  setTested: (u: Updater<TestedInfo | null>) => void;
  setError: (u: Updater<string | null>) => void;
  setAbort: (c: AbortController | null) => void;
  recordRun: (deckId: string, summary: RunSummary) => void;
  setPendingChanges: (p: TestState["pendingChanges"]) => void;
  setTrial: (u: Updater<TrialState | null>) => void;
  /** Clear the current run. Setup, saved history and pending deck changes are kept. Ignored while a run is active. */
  resetRun: () => void;
}

export interface TrialChange { oracleId: string; name: string; delta: number; card?: CardRecord }

export interface TrialState {
  at: number;
  deckId: string;
  /** Signature of the current list the variant is compared with. */
  baseSignature: string;
  changes: TrialChange[];
  /** Opponent archetype ids and games per matchup, the same as the current results. */
  opponents: string[];
  games: number;
  status: "running" | "done" | "stopped";
  results: MatchupOutcome[];
}

export const useTestStore = create<TestState>((set, get) => ({
  scope: "quick",
  gauntletMode: "auto",
  selected: [],
  games: 12,
  aiProfile: "Default",
  running: false,
  progress: null,
  results: [],
  tested: null,
  error: null,
  abort: null,
  history: loadHistory(),
  pendingChanges: null,
  trial: null,
  hasRunData: false,
  resetCount: 0,

  setScope: (u) => set({ scope: apply(u, get().scope) }),
  setGauntletMode: (u) => set({ gauntletMode: apply(u, get().gauntletMode) }),
  setSelected: (u) => set({ selected: apply(u, get().selected) }),
  setGames: (u) => set({ games: apply(u, get().games) }),
  setAiProfile: (u) => set({ aiProfile: apply(u, get().aiProfile) }),
  setRunning: (u) => {
    const running = apply(u, get().running);
    set(running ? { running, hasRunData: true } : { running });
  },
  setProgress: (u) => set({ progress: apply(u, get().progress) }),
  setResults: (u) => set({ results: apply(u, get().results) }),
  setTested: (u) => set({ tested: apply(u, get().tested) }),
  setError: (u) => set({ error: apply(u, get().error) }),
  setAbort: (c) => set({ abort: c }),
  recordRun: (deckId, summary) => {
    const pending = get().pendingChanges;
    const s = pending && pending.deckId === deckId && pending.signature === summary.signature
      ? { ...summary, changes: pending.changes, changeSet: pending.changeSet } : summary;
    const h = { ...get().history, [deckId]: [...(get().history[deckId] ?? []), s].slice(-MAX_PER_DECK) };
    const ids = Object.keys(h);
    if (ids.length > MAX_DECKS) {
      ids.sort((a, b) => (h[a].at(-1)?.at ?? 0) - (h[b].at(-1)?.at ?? 0));
      for (const id of ids.slice(0, ids.length - MAX_DECKS)) delete h[id];
    }
    saveHistory(h);
    set({ history: h, pendingChanges: s === summary ? pending : null });
  },
  setPendingChanges: (p) => set({ pendingChanges: p }),
  setTrial: (u) => set({ trial: apply(u, get().trial) }),
  resetRun: () => {
    if (get().running || get().abort) return;
    set({ results: [], tested: null, progress: null, error: null, trial: null, hasRunData: false, resetCount: get().resetCount + 1 });
  },
}));

/** Order-independent fingerprint of a main deck, used to spot edits after a test. */
export function deckSignature(entries: readonly { quantity: number; card: { oracleId: string } }[]): string {
  return entries.map((e) => `${e.card.oracleId}:${e.quantity}`).sort().join("|");
}
