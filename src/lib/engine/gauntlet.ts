/**
 * engine/gauntlet.ts — Run the current deck against a field of real Standard
 * lists (src/data/meta/standard-gauntlet.json) on a local engine.
 *
 * Everything here is engine-agnostic and side-effect free apart from the
 * injected engine and card lookup, so it is unit-testable without Forge.
 */

import type { CardRecord } from "../types";
import { assessRun, type EvidenceAssessment } from "./evidence";
import { toEngineCardRef } from "./identity";
import { wilsonInterval, Z_95 } from "./stats";
import type { EngineCardRef, EngineDeck, EngineDeckEntry, MatchupRequest, SimulationEngine, SimulationRun } from "./types";

export interface GauntletCard { name: string; qty: number }

export interface GauntletArchetype {
  id: string;
  name: string;
  colors: string[];
  /** Share of the field. 0 = selectable, but left out of the weighted rate. */
  metaShare: number;
  /** Ladder win rate when the source lists one. */
  ladderWinRate?: number;
  sourceUrl: string;
  main: GauntletCard[];
  side: GauntletCard[];
}

export interface GauntletSnapshot {
  schemaVersion: 1;
  format: "standard";
  updatedAt: string;
  source: string;
  archetypes: GauntletArchetype[];
}

/** Look up cards by exact name; must return every printing it knows for each requested name. */
export type CardLookup = (names: string[]) => Promise<CardRecord[]>;

function frontFace(name: string): string {
  const i = name.indexOf(" // ");
  return i > 0 ? name.slice(0, i) : name;
}

/** A reference for a card the local database does not have; the engine still resolves it by name. */
export function nameOnlyCardRef(name: string): EngineCardRef {
  return {
    oracleId: `name:${name}`.slice(0, 64),
    name,
    forgeName: frontFace(name),
    forgeScript: "",
    forgeEdition: "",
    xmageSet: "",
    xmageNumber: "",
  };
}

/** Prefer the newest non-digital paper printing so Forge picks a sensible edition. */
function pickPrinting(cards: CardRecord[]): CardRecord {
  return [...cards].sort((a, b) => (b.importedAt ?? "").localeCompare(a.importedAt ?? "") || a.id.localeCompare(b.id))[0];
}

/**
 * Resolve gauntlet decks to EngineDecks through the app's card database.
 * Names from deck sites are usually Scryfall names; double-faced cards are
 * sometimes given by their front face only, which is matched as a fallback.
 */
export async function resolveGauntletDecks(
  archetypes: readonly GauntletArchetype[],
  lookup: CardLookup,
): Promise<Map<string, EngineDeck>> {
  const names = new Set<string>();
  for (const a of archetypes) for (const c of [...a.main, ...a.side]) names.add(c.name);
  const found = await lookup([...names]);
  const byName = new Map<string, CardRecord[]>();
  const byFront = new Map<string, CardRecord[]>();
  for (const card of found) {
    (byName.get(card.name) ?? byName.set(card.name, []).get(card.name)!).push(card);
    const f = frontFace(card.name);
    if (f !== card.name) (byFront.get(f) ?? byFront.set(f, []).get(f)!).push(card);
  }
  const refFor = (name: string): EngineCardRef => {
    const hits = byName.get(name) ?? byFront.get(name);
    return hits && hits.length ? toEngineCardRef(pickPrinting(hits)) : nameOnlyCardRef(name);
  };
  const toEntries = (cards: readonly GauntletCard[]): EngineDeckEntry[] => {
    const merged = new Map<string, EngineDeckEntry>();
    for (const c of cards) {
      const ref = refFor(c.name);
      const e = merged.get(ref.oracleId);
      if (e) e.quantity = Math.min(99, e.quantity + c.qty);
      else merged.set(ref.oracleId, { quantity: Math.min(99, c.qty), card: ref });
    }
    return [...merged.values()];
  };
  const out = new Map<string, EngineDeck>();
  for (const a of archetypes) out.set(a.id, { name: a.name, main: toEntries(a.main), side: toEntries(a.side) });
  return out;
}

/** Default opponents: the `n` archetypes with the highest meta share. */
export function defaultOpponents(archetypes: readonly GauntletArchetype[], n = 8): string[] {
  return [...archetypes].sort((a, b) => b.metaShare - a.metaShare).slice(0, n).map((a) => a.id);
}

export interface MatchupOutcome {
  archetypeId: string;
  name: string;
  metaShare: number;
  run: SimulationRun;
  assessment: EvidenceAssessment;
}

export interface GauntletSummary {
  /** Meta-share-weighted win rate over matchups that produced a win rate. */
  weightedWinRate: number | null;
  /** Normal-approximation 95% interval for the weighted rate. */
  ci95: [number, number] | null;
  /** Share of the selected field's meta share that has a usable result. */
  coveredShare: number;
  matchups: number;
  withheld: number;
}

export function summarizeGauntlet(outcomes: readonly MatchupOutcome[]): GauntletSummary {
  const totalShare = outcomes.reduce((s, o) => s + Math.max(0, o.metaShare), 0);
  const usable = outcomes.filter((o) => o.run.winRate !== null && o.assessment.status !== "withheld");
  const weights = usable.map((o) => Math.max(0, o.metaShare) || 1e-9);
  const wSum = weights.reduce((a, b) => a + b, 0);
  let rate: number | null = null;
  let ci: [number, number] | null = null;
  if (usable.length && wSum > 0) {
    let mean = 0;
    let variance = 0;
    usable.forEach((o, i) => {
      const w = weights[i] / wSum;
      const p = o.run.winRate as number;
      const n = o.run.wins + o.run.losses;
      mean += w * p;
      // Use the Wilson-adjusted spread so 0/n and n/n matchups still carry uncertainty.
      const iv = wilsonInterval(o.run.wins, n);
      const half = iv ? (iv[1] - iv[0]) / 2 / Z_95 : 0.5;
      variance += w * w * half * half;
    });
    const half = Z_95 * Math.sqrt(variance);
    rate = mean;
    ci = [Math.max(0, mean - half), Math.min(1, mean + half)];
  }
  return {
    weightedWinRate: rate,
    ci95: ci,
    coveredShare: totalShare > 0 ? usable.reduce((s, o) => s + Math.max(0, o.metaShare), 0) / totalShare : 0,
    matchups: outcomes.length,
    withheld: outcomes.length - usable.length,
  };
}

export interface GauntletProgress {
  /** Matchups finished so far (also the index of the next one to report). */
  matchupIndex: number;
  matchupCount: number;
  /** The matchup that most recently reported progress. */
  archetypeId: string;
  /** Games finished in matchups that are still running. */
  gamesCompleted: number;
  /** Games requested across the matchups that are still running. */
  gamesTotal: number;
  /** Matchups being played right now. */
  running: number;
}

export interface RunGauntletOptions {
  games: number;
  seed: number;
  aiProfile: string;
  /** Matchups to run at once; the engine's limits.maxConcurrentJobs caps it. Default 1. */
  concurrency?: number;
  earlyStop?: boolean;
  /** Allow running with stripped unsupported cards instead of failing fast on preflight check. */
  allowUnsupported?: boolean;
  perGameTimeoutSec?: number;
  signal?: AbortSignal;
  onProgress?: (p: GauntletProgress) => void;
  /** Called as each matchup finishes, in completion order. */
  onMatchup?: (o: MatchupOutcome) => void;
}

/**
 * Run every matchup, up to `concurrency` at a time (one per engine), and
 * return the outcomes in opponent order. The first failure cancels the rest.
 */
export async function runGauntlet(
  engine: SimulationEngine,
  deck: EngineDeck,
  opponents: readonly { archetype: GauntletArchetype; deck: EngineDeck }[],
  opts: RunGauntletOptions,
): Promise<MatchupOutcome[]> {
  if (!opts.allowUnsupported) {
    const check = await engine.checkDeck(deck);
    const unsupported = check.filter((c) => !c.supported);
    if (unsupported.length > 0) {
      const detail = unsupported.map((c) => c.reason ?? c.oracleId).join("; ");
      throw new Error(`Deck contains ${unsupported.length} unsupported engine card(s): ${detail}`);
    }
  }
  const out: (MatchupOutcome | undefined)[] = new Array(opponents.length);
  const width = Math.max(1, Math.min(opponents.length, Math.floor(opts.concurrency ?? 1)));
  const live = new Map<number, { done: number; total: number }>();
  let finished = 0;
  let next = 0;
  const inner = new AbortController();
  const onOuterAbort = () => inner.abort();
  opts.signal?.addEventListener("abort", onOuterAbort, { once: true });
  if (opts.signal?.aborted) inner.abort();

  const report = (archetypeId: string) => {
    let done = 0, total = 0;
    for (const p of live.values()) { done += p.done; total += p.total; }
    opts.onProgress?.({ matchupIndex: finished, matchupCount: opponents.length, archetypeId, gamesCompleted: done, gamesTotal: total, running: live.size });
  };

  const lane = async () => {
    while (next < opponents.length && !inner.signal.aborted) {
      const i = next++;
      const { archetype, deck: opponent } = opponents[i];
      const req: MatchupRequest = {
        deck,
        opponent,
        games: opts.games,
        // Distinct, reproducible seed per matchup.
        seed: (opts.seed + i * 7919) >>> 0,
        aiProfile: opts.aiProfile,
        ...(opts.earlyStop !== undefined ? { earlyStop: opts.earlyStop } : {}),
        ...(opts.allowUnsupported !== undefined ? { allowUnsupported: opts.allowUnsupported } : {}),
        ...(opts.perGameTimeoutSec !== undefined ? { perGameTimeoutSec: opts.perGameTimeoutSec } : {}),
      };
      live.set(i, { done: 0, total: opts.games });
      report(archetype.id);
      const run = await engine.runMatchup(req, {
        signal: inner.signal,
        onProgress: (p) => {
          live.set(i, { done: p.gamesCompleted, total: p.gamesTotal });
          report(archetype.id);
        },
      });
      live.delete(i);
      finished++;
      const outcome: MatchupOutcome = {
        archetypeId: archetype.id,
        name: archetype.name,
        metaShare: archetype.metaShare,
        run,
        assessment: assessRun(run, req),
      };
      out[i] = outcome;
      opts.onMatchup?.(outcome);
    }
  };

  try {
    const lanes = Array.from({ length: width }, () => lane());
    const settled = await Promise.allSettled(lanes.map((l) => l.catch((e: unknown) => { inner.abort(); throw e; })));
    const failure = settled.find((r): r is PromiseRejectedResult => r.status === "rejected");
    if (failure) {
      // Prefer a real error over the AbortErrors it caused in other lanes.
      const real = settled.find((r): r is PromiseRejectedResult => r.status === "rejected" && (r.reason as Error)?.name !== "AbortError");
      throw (real ?? failure).reason;
    }
    if (opts.signal?.aborted) {
      const err = new Error("The engine run was cancelled.");
      err.name = "AbortError";
      throw err;
    }
    return out.filter((o): o is MatchupOutcome => o !== undefined);
  } finally {
    opts.signal?.removeEventListener("abort", onOuterAbort);
  }
}
