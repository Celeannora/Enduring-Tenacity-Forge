import { describe, expect, it } from "vitest";
import { compareToAnchor, pairOutcome, sprt, unpairedGamesNeeded, wilsonInterval, type PairOutcome } from "../sequential";
import { MemoryRunStore, withRunCache } from "../cachedEngine";
import type { MatchupRequest, SimulationEngine, SimulationRun } from "../types";

describe("sequential statistics", () => {
  it("scores seed-matched pairs", () => {
    expect(pairOutcome(true, false)).toBe(1);
    expect(pairOutcome(false, true)).toBe(-1);
    expect(pairOutcome(true, true)).toBe(0);
  });

  it("accepts a real lift quickly and rejects a null effect more slowly or never", () => {
    const better: PairOutcome[] = Array.from({ length: 80 }, (_, i) => (i % 5 === 0 ? -1 : 1));
    expect(sprt(better).decision).toBe("accept");
    const worse: PairOutcome[] = Array.from({ length: 80 }, (_, i) => (i % 5 === 0 ? 1 : -1));
    expect(sprt(worse).decision).toBe("reject");
    const even: PairOutcome[] = Array.from({ length: 20 }, (_, i) => (i % 2 === 0 ? 1 : -1));
    expect(sprt(even).decision).toBe("continue");
  });

  it("matches known sample sizes and intervals", () => {
    expect(unpairedGamesNeeded(0.03)).toBeGreaterThan(4000);
    const [lo, hi] = wilsonInterval(50, 100);
    expect(lo).toBeCloseTo(0.404, 2);
    expect(hi).toBeCloseTo(0.596, 2);
  });
});

describe("run cache", () => {
  const card = (id: string) => ({ oracleId: id, name: id, cmc: 1, typeLine: "Land" }) as never;
  const req = (seed: number): MatchupRequest => ({
    deck: { name: "a", main: [{ quantity: 60, card: card("x") }], side: [] },
    opponent: { name: "b", main: [{ quantity: 60, card: card("y") }], side: [] },
    games: 4, seed, aiProfile: "Default",
  });
  const run = (timeouts: number): SimulationRun => ({ engine: "forge", engineVersion: "1", aiProfile: "Default", seed: 1, games: 4, wins: 2, losses: 2, draws: 0, timeouts, unsupportedCards: [], aiPoorCards: [], durationMs: 1, winRate: 0.5, ci95: [0.1, 0.9] });

  it("replays identical matchups from the cache but not timed-out runs", async () => {
    let calls = 0, timeouts = 0;
    const base = {
      id: "forge",
      capabilities: async () => ({ engineVersion: "1" }),
      checkDeck: async () => [],
      runMatchup: async () => { calls++; return run(timeouts); },
    } as unknown as SimulationEngine;
    const cached = withRunCache(base, new MemoryRunStore());
    await cached.runMatchup(req(1));
    await cached.runMatchup(req(1));
    expect(calls).toBe(1);
    await cached.runMatchup(req(2));
    expect(calls).toBe(2);
    timeouts = 1;
    await cached.runMatchup(req(3));
    await cached.runMatchup(req(3));
    expect(calls).toBe(4);
    expect(cached.hits).toBe(1);
  });
});

describe("reference-anchored comparison", () => {
  it("flags a deck far behind its reference list", () => {
    const r = compareToAnchor({ wins: 10, games: 64 }, { wins: 30, games: 64 });
    expect(r.verdict).toBe("behind");
    expect(r.ci95[1]).toBeLessThan(0);
  });
  it("flags a deck clearly ahead", () => {
    expect(compareToAnchor({ wins: 45, games: 64 }, { wins: 20, games: 64 }).verdict).toBe("ahead");
  });
  it("stays inconclusive on small samples and level on large equal ones", () => {
    expect(compareToAnchor({ wins: 9, games: 16 }, { wins: 8, games: 16 }).verdict).toBe("inconclusive");
    expect(compareToAnchor({ wins: 500, games: 1000 }, { wins: 505, games: 1000 }).verdict).toBe("level");
    expect(compareToAnchor({ wins: 0, games: 0 }, { wins: 5, games: 10 }).verdict).toBe("inconclusive");
  });
});
