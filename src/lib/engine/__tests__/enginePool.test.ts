import { describe, it, expect } from "vitest";
import { finalizeRun } from "../evidence";
import { nameOnlyCardRef, runGauntlet, type GauntletArchetype } from "../gauntlet";
import { EngineProtocolError, parseCapabilities, parsePool, parseRunWire, validateMatchupRequest } from "../protocol";
import { SidecarEngine, type SidecarDeps } from "../sidecarClient";
import { loadTestSpeed, lowMemoryFor, normalizeTestSpeed, parallelSpeedup, resolveEngineCount, saveTestSpeed, TEST_SPEED_KEY } from "../testSpeed";
import { DEFAULT_TEST_SPEED, type SimulationEngine } from "../types";
import { capabilities, matchup } from "./fixtures";

const TOKEN = "t0k3n-abcdefghijklmnop";
const settings = { baseUrl: "http://127.0.0.1:17280", token: TOKEN };
const pool = { engines: 2, ready: 2, starting: 0, max: 4, recommended: 3, cores: 4, memoryMb: 16000, perEngineMb: 2048 };

function bridge(handler: (method: string, url: string, body: unknown) => { status?: number; body?: unknown }) {
  const calls: { method: string; url: string; body: unknown }[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url: String(input), body });
    const r = handler(method, String(input), body);
    return new Response(r.body === undefined ? "" : JSON.stringify(r.body), { status: r.status ?? 200 });
  }) as typeof fetch;
  const deps: SidecarDeps = { fetch: fetchImpl, sleep: async () => undefined };
  return { calls, deps };
}

const result = (games: number, wins: number, losses: number, extra: Record<string, unknown> = {}) => ({
  engine: "forge", engineVersion: "2.0.16", aiProfile: "Default", seed: 42, games, wins, losses, draws: 0, timeouts: 0,
  unsupportedCards: [], aiPoorCards: [], durationMs: 5, ...extra,
});

describe("protocol: early stop and engine pool", () => {
  it("reads optional capability features", () => {
    expect(parseCapabilities(capabilities()).features.enginePool).toBeUndefined();
    const caps = parseCapabilities(capabilities({ features: { deckCheck: true, matchups: true, lineVerify: false, earlyStop: true, enginePool: true } }));
    expect(caps.features).toMatchObject({ earlyStop: true, enginePool: true });
  });

  it("accepts an early-stopped run only with a consistent gamesRequested", () => {
    const r = parseRunWire(result(18, 3, 15, { stoppedEarly: true, gamesRequested: 40 }));
    expect(r).toMatchObject({ games: 18, stoppedEarly: true, gamesRequested: 40 });
    expect(() => parseRunWire(result(18, 3, 15, { stoppedEarly: true, gamesRequested: 10 }))).toThrow(EngineProtocolError);
    expect(() => parseRunWire(result(18, 3, 15, { stoppedEarly: true }))).toThrow(EngineProtocolError);
    expect(parseRunWire(result(18, 3, 15, { stoppedEarly: false })).stoppedEarly).toBeUndefined();
  });

  it("validates pool status and the earlyStop request field", () => {
    expect(parsePool(pool)).toEqual(pool);
    expect(() => parsePool({ ...pool, engines: 9 })).toThrow(EngineProtocolError);
    expect(() => validateMatchupRequest({ ...matchup(), earlyStop: "yes" as unknown as boolean })).toThrow(EngineProtocolError);
    expect(() => validateMatchupRequest({ ...matchup(), earlyStop: true })).not.toThrow();
  });
});

describe("SidecarEngine: early stop and pool", () => {
  const poolCaps = capabilities({ features: { deckCheck: true, matchups: true, lineVerify: false, earlyStop: true, enginePool: true } });

  it("accepts fewer games than requested only when it asked to stop early", async () => {
    const status = (games: number) => ({ jobId: "job1", status: "done", progress: { gamesCompleted: games, gamesTotal: 10 }, result: result(games, 1, games - 1, { stoppedEarly: true, gamesRequested: 10 }) });
    const make = () => bridge((method, url) => {
      if (url.endsWith("/v1/capabilities")) return { body: poolCaps };
      if (method === "POST") return { status: 202, body: { jobId: "job1" } };
      return { body: status(8) };
    });
    const run = await new SidecarEngine("forge", settings, make().deps).runMatchup({ ...matchup(), earlyStop: true });
    expect(run.games).toBe(8);
    expect(run.winRate).toBeCloseTo(1 / 8, 12);
    await expect(new SidecarEngine("forge", settings, make().deps).runMatchup(matchup())).rejects.toThrow(EngineProtocolError);
  });

  it("reads and resizes the pool, and returns null without the feature", async () => {
    const { calls, deps } = bridge((method, url, body) => {
      if (url.endsWith("/v1/capabilities")) return { body: poolCaps };
      if (url.endsWith("/v1/pool")) return { body: method === "POST" ? { ...pool, engines: (body as { engines: number }).engines, ready: 1, starting: 2 } : pool };
      return { status: 404 };
    });
    const engine = new SidecarEngine("forge", settings, deps);
    expect(await engine.pool()).toEqual(pool);
    expect(await engine.resizePool(3)).toMatchObject({ engines: 3, starting: 2 });
    expect(calls.at(-1)).toMatchObject({ method: "POST", body: { engines: 3 } });
    await expect(engine.resizePool(0)).rejects.toThrow();
    const plain = bridge((_m, url) => (url.endsWith("/v1/capabilities") ? { body: capabilities() } : { status: 404 }));
    expect(await new SidecarEngine("forge", settings, plain.deps).pool()).toBeNull();
  });
});

describe("runGauntlet with several engines", () => {
  const arch = (id: string): GauntletArchetype => ({ id, name: id, colors: [], metaShare: 0.1, sourceUrl: "https://example.test", main: [], side: [] });
  const deck = { name: "me", main: [{ quantity: 60, card: nameOnlyCardRef("Z") }], side: [] };
  const opponents = ["a", "b", "c", "d", "e"].map((id) => ({ archetype: arch(id), deck }));
  const won = () => finalizeRun(result(2, 1, 1) as Parameters<typeof finalizeRun>[0]);

  it("runs up to `concurrency` matchups at once and keeps opponent order", async () => {
    let live = 0, peak = 0;
    const finishOrder: string[] = [];
    const delays: Record<string, number> = { a: 30, b: 5, c: 20, d: 1, e: 10 };
    const engine: SimulationEngine = {
      id: "forge",
      capabilities: async () => { throw new Error("unused"); },
      checkDeck: async () => [],
      runMatchup: async (req, options) => {
        live++; peak = Math.max(peak, live);
        options?.onProgress?.({ gamesCompleted: 1, gamesTotal: req.games, status: "running" });
        const id = opponents[(req.seed - 5) / 7919].archetype.id;
        await new Promise((r) => setTimeout(r, delays[id]));
        live--;
        finishOrder.push(id);
        return won();
      },
    };
    const progress: number[] = [];
    const out = await runGauntlet(engine, deck, opponents, {
      games: 2, seed: 5, aiProfile: "Default", concurrency: 2, earlyStop: true, perGameTimeoutSec: 60,
      onProgress: (p) => progress.push(p.running),
    });
    expect(peak).toBe(2);
    expect(out.map((o) => o.archetypeId)).toEqual(["a", "b", "c", "d", "e"]);
    expect(finishOrder).not.toEqual(["a", "b", "c", "d", "e"]);
    expect(Math.max(...progress)).toBe(2);
  });

  it("passes speed options and stops every lane after a failure", async () => {
    const seen: unknown[] = [];
    let started = 0;
    const engine: SimulationEngine = {
      id: "forge",
      capabilities: async () => { throw new Error("unused"); },
      checkDeck: async () => [],
      runMatchup: async (req, options) => {
        started++;
        seen.push({ earlyStop: req.earlyStop, perGameTimeoutSec: req.perGameTimeoutSec });
        if (started === 1) throw new Error("engine crashed");
        await new Promise((resolve, reject) => {
          const t = setTimeout(resolve, 50);
          options?.signal?.addEventListener("abort", () => { clearTimeout(t); reject(Object.assign(new Error("x"), { name: "AbortError" })); });
        });
        return won();
      },
    };
    await expect(runGauntlet(engine, deck, opponents, { games: 2, seed: 5, aiProfile: "Default", concurrency: 3, earlyStop: false, perGameTimeoutSec: 90 }))
      .rejects.toThrow("engine crashed");
    expect(started).toBeLessThan(opponents.length);
    expect(seen[0]).toEqual({ earlyStop: false, perGameTimeoutSec: 90 });
  });
});

describe("test speed settings", () => {
  it("normalizes stored values", () => {
    expect(normalizeTestSpeed(null)).toEqual(DEFAULT_TEST_SPEED);
    expect(normalizeTestSpeed({ engines: 3, earlyStop: false, perGameTimeoutSec: 90 })).toEqual({ engines: 3, earlyStop: false, perGameTimeoutSec: 90 });
    expect(normalizeTestSpeed({ engines: 0, earlyStop: "no", perGameTimeoutSec: 5 })).toEqual(DEFAULT_TEST_SPEED);
  });

  it("round-trips through storage", () => {
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    saveTestSpeed({ engines: 2, earlyStop: true, perGameTimeoutSec: 120 }, storage);
    expect(store.has(TEST_SPEED_KEY)).toBe(true);
    expect(loadTestSpeed(storage)).toEqual({ engines: 2, earlyStop: true, perGameTimeoutSec: 120 });
  });

  it("resolves Auto from the bridge and clamps manual counts", () => {
    expect(resolveEngineCount("auto", pool)).toBe(3);
    expect(resolveEngineCount(9, pool)).toBe(4);
    expect(resolveEngineCount(1, pool)).toBe(1);
  });

  it("warns about memory and estimates diminishing returns", () => {
    expect(lowMemoryFor(2, { memoryMb: 8000, perEngineMb: 1536 })).toBe(false);
    expect(lowMemoryFor(4, { memoryMb: 8000, perEngineMb: 1536 })).toBe(true);
    expect(parallelSpeedup(1, 8, 8)).toBe(1);
    expect(parallelSpeedup(2, 2, 8)).toBeCloseTo(1.6, 6);
    expect(parallelSpeedup(4, 8, 2)).toBeCloseTo(1.6, 6);
    expect(parallelSpeedup(4, 2, 8)).toBeLessThan(parallelSpeedup(4, 4, 8));
  });
});
