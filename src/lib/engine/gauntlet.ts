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
  metaShare: number;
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
  matchupIndex: number;
  matchupCount: number;
  archetypeId: string;
  gamesCompleted: number;
  gamesTotal: number;
}

export interface RunGauntletOptions {
  games: number;
  seed: number;
  aiProfile: string;
  signal?: AbortSignal;
  onProgress?: (p: GauntletProgress) => void;
  onMatchup?: (o: MatchupOutcome) => void;
}

/** Run matchups one after another (bridges run a single job at a time). */
export async function runGauntlet(
  engine: SimulationEngine,
  deck: EngineDeck,
  opponents: readonly { archetype: GauntletArchetype; deck: EngineDeck }[],
  opts: RunGauntletOptions,
): Promise<MatchupOutcome[]> {
  const out: MatchupOutcome[] = [];
  for (const [i, { archetype, deck: opponent }] of opponents.entries()) {
    const req: MatchupRequest = {
      deck,
      opponent,
      games: opts.games,
      // Distinct, reproducible seed per matchup.
      seed: (opts.seed + i * 7919) >>> 0,
      aiProfile: opts.aiProfile,
    };
    opts.onProgress?.({ matchupIndex: i, matchupCount: opponents.length, archetypeId: archetype.id, gamesCompleted: 0, gamesTotal: opts.games });
    const run = await engine.runMatchup(req, {
      signal: opts.signal,
      onProgress: (p) =>
        opts.onProgress?.({ matchupIndex: i, matchupCount: opponents.length, archetypeId: archetype.id, gamesCompleted: p.gamesCompleted, gamesTotal: p.gamesTotal }),
    });
    const outcome: MatchupOutcome = {
      archetypeId: archetype.id,
      name: archetype.name,
      metaShare: archetype.metaShare,
      run,
      assessment: assessRun(run, req),
    };
    out.push(outcome);
    opts.onMatchup?.(outcome);
  }
  return out;
}
