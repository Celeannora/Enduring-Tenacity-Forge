import { describe, it, expect } from "vitest";
import { assessRun, deckHash, finalizeRun, runCacheKey } from "../evidence";
import type { SimulationRunWire } from "../types";
import { deck, matchup } from "./fixtures";

function wire(overrides: Partial<SimulationRunWire> = {}): SimulationRunWire {
  return {
    engine: "forge", engineVersion: "2.0.07", aiProfile: "Default", seed: 42,
    games: 100, wins: 55, losses: 40, draws: 3, timeouts: 2,
    unsupportedCards: [], aiPoorCards: [], durationMs: 1000,
    ...overrides,
  };
}

describe("engine evidence", () => {
  it("recomputes win rate over decided games only", () => {
    const run = finalizeRun(wire());
    expect(run.winRate).toBeCloseTo(55 / 95, 12);
    expect(run.ci95![0]).toBeLessThan(run.winRate!);
    expect(run.ci95![1]).toBeGreaterThan(run.winRate!);
    const none = finalizeRun(wire({ games: 4, wins: 0, losses: 0, draws: 2, timeouts: 2 }));
    expect(none.winRate).toBeNull();
    expect(none.ci95).toBeNull();
  });

  it("hashes deck contents independent of order and name", () => {
    const a = deck("A", ["x", "y", "z"], ["s"]);
    const b = { ...deck("other name", ["z", "x", "y"], ["s"]) };
    expect(deckHash(a)).toBe(deckHash(b));
    expect(deckHash(a)).toMatch(/^[0-9a-f]{16}$/);
    expect(deckHash(a)).not.toBe(deckHash(deck("A", ["x", "y"], ["s", "z"])));
    const split = { ...a, main: [...a.main, { ...a.main[0], quantity: 1 }] };
    const merged = { ...a, main: [{ ...a.main[0], quantity: 5 }, ...a.main.slice(1)] };
    expect(deckHash(split)).toBe(deckHash(merged));
  });

  it("keys the run cache on every input that changes results", () => {
    const base = runCacheKey("forge", "2.0.07", matchup());
    expect(runCacheKey("forge", "2.0.07", matchup())).toBe(base);
    for (const changed of [
      runCacheKey("xmage", "2.0.07", matchup()),
      runCacheKey("forge", "2.0.08", matchup()),
      runCacheKey("forge", "2.0.07", matchup({ seed: 43 })),
      runCacheKey("forge", "2.0.07", matchup({ games: 11 })),
      runCacheKey("forge", "2.0.07", matchup({ aiProfile: "Reckless" })),
      runCacheKey("forge", "2.0.07", matchup({ perGameTimeoutSec: 60 })),
      runCacheKey("forge", "2.0.07", matchup({ opponent: deck("B", ["b2"]) })),
    ]) expect(changed).not.toBe(base);
  });

  it("withholds runs that used unsupported cards or decided nothing", () => {
    const req = matchup();
    expect(assessRun(finalizeRun(wire({ unsupportedCards: ["a1"] })), req).status).toBe("withheld");
    expect(assessRun(finalizeRun(wire({ games: 2, wins: 0, losses: 0, draws: 2, timeouts: 0 })), req).status).toBe("withheld");
  });

  it("flags low confidence for misplayed cards, timeouts and small samples", () => {
    const req = matchup(); // 3 distinct cards
    expect(assessRun(finalizeRun(wire()), req)).toEqual({ status: "ok", reasons: [] });
    expect(assessRun(finalizeRun(wire({ aiPoorCards: ["a1"] })), req).status).toBe("low_confidence");
    const timeouts = assessRun(finalizeRun(wire({ wins: 45, losses: 40, draws: 0, timeouts: 15 })), req);
    expect(timeouts.status).toBe("low_confidence");
    expect(timeouts.reasons.join(" ")).toContain("15 of 100");
    expect(assessRun(finalizeRun(wire({ games: 20, wins: 10, losses: 10, draws: 0, timeouts: 0 })), req).status).toBe("low_confidence");
    expect(assessRun(finalizeRun(wire({ games: 20, wins: 10, losses: 10, draws: 0, timeouts: 0 })), req, { minDecidedGames: 20 }).status).toBe("ok");
  });
});
