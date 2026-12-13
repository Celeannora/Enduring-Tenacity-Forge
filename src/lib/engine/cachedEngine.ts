/**
 * Result cache for any simulation engine. A matchup is deterministic for a given
 * (engine version, AI profile, seed, games, deck contents), so rerunning an
 * unchanged baseline or an opponent block is wasted wall time. Runs with timeouts
 * are never cached because they depend on machine load.
 */
import { runCacheKey } from "./evidence";
import type { EngineCapabilities, MatchupRequest, SimulationEngine, SimulationRun } from "./types";

export interface RunStore {
  get(key: string): SimulationRun | undefined;
  set(key: string, run: SimulationRun): void;
}

export class MemoryRunStore implements RunStore {
  private readonly map = new Map<string, SimulationRun>();
  constructor(initial: Iterable<[string, SimulationRun]> = []) {
    for (const [k, v] of initial) this.map.set(k, v);
  }
  get(key: string) { return this.map.get(key); }
  set(key: string, run: SimulationRun) { this.map.set(key, run); }
  get size() { return this.map.size; }
  entries() { return this.map.entries(); }
}

export function withRunCache(engine: SimulationEngine, store: RunStore = new MemoryRunStore()): SimulationEngine & { hits: number; misses: number } {
  let version: string | undefined;
  const wrapped = {
    hits: 0,
    misses: 0,
    id: engine.id,
    capabilities: (signal?: AbortSignal): Promise<EngineCapabilities> => engine.capabilities(signal),
    checkDeck: (deck: Parameters<SimulationEngine["checkDeck"]>[0], signal?: AbortSignal) => engine.checkDeck(deck, signal),
    pool: engine.pool?.bind(engine),
    resizePool: engine.resizePool?.bind(engine),
    async runMatchup(req: MatchupRequest, options?: Parameters<SimulationEngine["runMatchup"]>[1]): Promise<SimulationRun> {
      version ??= (await engine.capabilities(options?.signal)).engineVersion;
      const key = runCacheKey(engine.id, version, req);
      const hit = store.get(key);
      if (hit) { wrapped.hits++; return hit; }
      wrapped.misses++;
      const run = await engine.runMatchup(req, options);
      if (run.timeouts === 0) store.set(key, run);
      return run;
    },
  };
  return wrapped as unknown as SimulationEngine & { hits: number; misses: number };
}
