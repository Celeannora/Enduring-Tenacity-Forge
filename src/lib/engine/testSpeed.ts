/**
 * engine/testSpeed.ts — The "Test speed" settings: how many Forge engines run
 * at once, early stopping and the per-game time limit. Stored on this
 * computer only, since the right answer depends on its cores and memory.
 */

import { DEFAULT_TEST_SPEED, type EnginePoolStatus, type TestSpeedSettings } from "./types";

export const TEST_SPEED_KEY = "etf-test-speed-v1";
export const PER_GAME_TIMEOUT_CHOICES = [30, 60, 90, 120, 180] as const;
/** Memory left for the operating system, the browser and the main engine. */
const RESERVED_MB = 4096;

export function normalizeTestSpeed(v: unknown): TestSpeedSettings {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const engines = o.engines === "auto" ? "auto"
    : Number.isInteger(o.engines) && (o.engines as number) >= 1 && (o.engines as number) <= 64 ? (o.engines as number)
    : DEFAULT_TEST_SPEED.engines;
  const earlyStop = typeof o.earlyStop === "boolean" ? o.earlyStop : DEFAULT_TEST_SPEED.earlyStop;
  const t = Number(o.perGameTimeoutSec);
  const perGameTimeoutSec = Number.isInteger(t) && t >= 10 && t <= 3600 ? t : DEFAULT_TEST_SPEED.perGameTimeoutSec;
  return { engines, earlyStop, perGameTimeoutSec };
}

export function loadTestSpeed(storage: Pick<Storage, "getItem"> | undefined = globalThis.localStorage): TestSpeedSettings {
  try {
    return normalizeTestSpeed(JSON.parse(storage?.getItem(TEST_SPEED_KEY) ?? "null"));
  } catch {
    return { ...DEFAULT_TEST_SPEED };
  }
}

export function saveTestSpeed(s: TestSpeedSettings, storage: Pick<Storage, "setItem"> | undefined = globalThis.localStorage): void {
  try {
    storage?.setItem(TEST_SPEED_KEY, JSON.stringify(normalizeTestSpeed(s)));
  } catch {
    /* private mode or full storage: keep the in-memory value */
  }
}

/** The engine count to ask the bridge for. */
export function resolveEngineCount(setting: TestSpeedSettings["engines"], pool: Pick<EnginePoolStatus, "max" | "recommended">): number {
  const n = setting === "auto" ? pool.recommended : setting;
  return Math.max(1, Math.min(pool.max, Math.floor(n)));
}

/** True when `engines` engines would likely push this computer into swapping. */
export function lowMemoryFor(engines: number, pool: Pick<EnginePoolStatus, "memoryMb" | "perEngineMb">): boolean {
  if (!pool.memoryMb || !pool.perEngineMb) return false;
  return RESERVED_MB + (engines - 1) * (pool.perEngineMb + 256) > pool.memoryMb;
}

/**
 * Wall-clock speed-up from running `engines` matchups at once. Engines share
 * cores, memory bandwidth and the browser, so each extra one adds less than a
 * full engine: two engines on a 2-core laptop measured about 1.6x.
 */
export function parallelSpeedup(engines: number, cores: number, matchups: number): number {
  const k = Math.max(1, Math.min(engines, matchups));
  const usable = Math.min(k, Math.max(1, cores));
  return 1 + 0.6 * (usable - 1) + 0.15 * (k - usable);
}
