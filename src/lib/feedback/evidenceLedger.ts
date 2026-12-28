/**
 * evidenceLedger.ts — Per-deck memory for the test → tune → retest loop.
 *
 *  - Runs: compact per-game facts for every test of the deck (see StoredGame),
 *    so card evidence keeps accumulating across runs instead of starting over.
 *  - Trials: every head-to-head "current list vs. with changes" result, so a
 *    replacement that already lost is not offered again.
 *  - Seeds: the cards a deck was built around; the tuner never cuts them.
 *
 * Stored in localStorage; bounded per deck and in total.
 */
import { create } from "zustand";
import type { EvidenceRun, StoredGame } from "./deckFeedback";
import type { PromotionDecision } from "../autoloop/promotion";

export interface TrialChange { oracleId: string; name: string; delta: number }

export interface Trial {
  at: number;
  changes: TrialChange[];
  /** Decided games: current list, then the variant. */
  base: { wins: number; losses: number };
  variant: { wins: number; losses: number };
  /** Variant minus current, in win-rate points (0-1). */
  diff: number | null;
  ci95: [number, number] | null;
  outcome: "kept" | "reverted" | "pending" | "inconclusive";
  /** One fresh whole-list comparison, never cumulative or per-swap evidence. */
  promotion?: {
    baseSignature: string;
    variantSignature: string;
    sideSignature: string;
    decision: PromotionDecision;
  };
}

export interface DeckEvidence {
  runs: EvidenceRun[];
  trials: Trial[];
  seeds: string[];
  updatedAt: number;
}

const KEY = "etf-card-evidence-v1";
const MAX_GAMES_PER_DECK = 600;
const MAX_TRIALS = 40;
const MAX_DECKS = 12;

const empty = (): DeckEvidence => ({ runs: [], trials: [], seeds: [], updatedAt: 0 });

/** On disk, card ids are replaced by their index in the run's decklist (ids are 36-character UUIDs). */
export interface PackedRun { at: number; signature: string; deck: Record<string, number>; g: unknown[][] }
interface PackedDeck { runs: PackedRun[]; trials: Trial[]; seeds: string[]; updatedAt: number }

export function packRun(run: EvidenceRun): PackedRun {
  const keys = Object.keys(run.deck);
  const ix = new Map(keys.map((k, i) => [k, i]));
  const i = (id: string) => ix.get(id) ?? -1;
  const pairs = (xs: [string, number][]) => xs.flatMap(([id, n]) => [i(id), n]);
  return {
    at: run.at, signature: run.signature, deck: run.deck,
    g: run.games.map((g) => [g.m, g.s, g.w, g.d.map(i), pairs(g.c), pairs(g.h), pairs(g.x), g.e.map(i), g.sc, g.fl]),
  };
}

export function unpackRun(p: PackedRun): EvidenceRun {
  const keys = Object.keys(p.deck);
  const id = (n: unknown) => keys[n as number];
  const pairs = (xs: unknown): [string, number][] => {
    const a = xs as number[], out: [string, number][] = [];
    for (let k = 0; k + 1 < a.length; k += 2) if (keys[a[k]]) out.push([keys[a[k]], a[k + 1]]);
    return out;
  };
  const games: StoredGame[] = p.g.map((r) => ({
    m: r[0] as string, s: r[1] as number, w: r[2] as 0 | 1 | null,
    d: (r[3] as number[]).map(id).filter(Boolean), c: pairs(r[4]), h: pairs(r[5]), x: pairs(r[6]),
    e: (r[7] as number[]).map(id).filter(Boolean), sc: r[8] as boolean | null, fl: r[9] as boolean | null,
  }));
  return { at: p.at, signature: p.signature, deck: p.deck, games };
}

function load(): Record<string, DeckEvidence> {
  try {
    const raw = typeof localStorage === "undefined" ? null : localStorage.getItem(KEY);
    const v: unknown = raw ? JSON.parse(raw) : {};
    if (!v || typeof v !== "object" || Array.isArray(v)) return {};
    const out: Record<string, DeckEvidence> = {};
    for (const [id, d] of Object.entries(v as Record<string, PackedDeck>)) {
      out[id] = { runs: (d.runs ?? []).map(unpackRun), trials: d.trials ?? [], seeds: d.seeds ?? [], updatedAt: d.updatedAt ?? 0 };
    }
    return out;
  } catch { return {}; }
}

function save(all: Record<string, DeckEvidence>) {
  const ids = Object.keys(all);
  if (ids.length > MAX_DECKS) {
    ids.sort((a, b) => all[a].updatedAt - all[b].updatedAt);
    for (const id of ids.slice(0, ids.length - MAX_DECKS)) delete all[id];
  }
  const packed: Record<string, PackedDeck> = {};
  for (const [id, d] of Object.entries(all)) packed[id] = { ...d, runs: d.runs.map(packRun) };
  for (let attempt = 0; attempt < 6; attempt++) {
    try { localStorage.setItem(KEY, JSON.stringify(packed)); return; } catch {
      // Storage full: drop the oldest run of the largest deck and try again.
      const biggest = Object.values(packed).sort((a, b) => b.runs.length - a.runs.length)[0];
      if (!biggest || biggest.runs.length === 0) return;
      biggest.runs.shift();
    }
  }
}

/** Keep the newest games, dropping whole runs from the oldest end. */
function trim(runs: EvidenceRun[]): EvidenceRun[] {
  const out: EvidenceRun[] = [];
  let n = 0;
  for (let i = runs.length - 1; i >= 0; i--) {
    if (n + runs[i].games.length > MAX_GAMES_PER_DECK && out.length > 0) break;
    out.unshift(runs[i]);
    n += runs[i].games.length;
  }
  return out;
}

interface LedgerState {
  decks: Record<string, DeckEvidence>;
  addRun: (deckId: string, run: EvidenceRun) => void;
  addTrial: (deckId: string, trial: Trial) => void;
  settleTrial: (deckId: string, at: number, outcome: "kept" | "reverted") => void;
  rememberSeeds: (deckId: string, seeds: string[]) => void;
  clearDeck: (deckId: string) => void;
}

export const useEvidence = create<LedgerState>((set, get) => {
  const update = (deckId: string, f: (d: DeckEvidence) => DeckEvidence) => {
    const all = { ...get().decks };
    all[deckId] = { ...f(all[deckId] ?? empty()), updatedAt: Date.now() };
    save(all);
    set({ decks: all });
  };
  return {
    decks: load(),
    addRun: (deckId, run) => update(deckId, (d) => ({ ...d, runs: trim([...d.runs, run]) })),
    addTrial: (deckId, trial) => update(deckId, (d) => ({ ...d, trials: [...d.trials, trial].slice(-MAX_TRIALS) })),
    settleTrial: (deckId, at, outcome) => update(deckId, (d) => ({ ...d, trials: d.trials.map((t) => (t.at === at ? { ...t, outcome } : t)) })),
    rememberSeeds: (deckId, seeds) => update(deckId, (d) => ({ ...d, seeds: [...new Set(seeds)] })),
    clearDeck: (deckId) => {
      const all = { ...get().decks };
      delete all[deckId];
      save(all);
      set({ decks: all });
    },
  };
});

export const rememberSeeds = (deckId: string, seeds: string[]) => useEvidence.getState().rememberSeeds(deckId, seeds);

/**
 * Cards that were tried as additions and lost the head-to-head, so they are
 * not offered again as replacements for this deck.
 */
export function failedAdds(ev: DeckEvidence | undefined): Set<string> {
  const out = new Set<string>();
  for (const t of ev?.trials ?? []) {
    // A failed challenge or a manual bundle is not a rejection of its parts.
    // Preserve the original trial and only exclude isolated replacements.
    if (t.outcome !== "reverted" || t.promotion) continue;
    const added = new Set(t.changes.filter((c) => c.delta > 0).map((c) => c.oracleId));
    const cut = new Set(t.changes.filter((c) => c.delta < 0).map((c) => c.oracleId));
    if (added.size === 1 && cut.size <= 1) for (const id of added) out.add(id);
  }
  return out;
}

/** Two-proportion difference with a normal-approximation 95% interval. */
export function compareRates(a: { wins: number; losses: number }, b: { wins: number; losses: number }): { diff: number; ci95: [number, number] } {
  const na = a.wins + a.losses, nb = b.wins + b.losses;
  if (na === 0 || nb === 0) return { diff: 0, ci95: [-1, 1] };
  const pa = a.wins / na, pb = b.wins / nb;
  const se = Math.sqrt((pa * (1 - pa)) / na + (pb * (1 - pb)) / nb) || 1 / Math.sqrt(Math.min(na, nb));
  const diff = pb - pa;
  return { diff, ci95: [Math.max(-1, diff - 1.96 * se), Math.min(1, diff + 1.96 * se)] };
}
