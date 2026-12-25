import { describe, expect, it } from "vitest";
import { calibratedWinRate, calibrate, engineFieldRates, rank, spearman } from "../calibration";

describe("evaluator calibration", () => {
  it("ranks with ties averaged and computes Spearman", () => {
    expect(rank([3, 1, 1, 2])).toEqual([4, 1.5, 1.5, 3]);
    expect(spearman([1, 2, 3, 4], [10, 20, 30, 40])).toBeCloseTo(1);
    expect(spearman([1, 2, 3, 4], [40, 30, 20, 10])).toBeCloseTo(-1);
  });

  it("excludes the mirror when computing field rates", () => {
    const rates = engineFieldRates(
      [{ deckId: "a", matchups: [{ archetypeId: "a", wins: 0, losses: 10 }, { archetypeId: "b", wins: 6, losses: 4 }] }],
      { a: 0.5, b: 0.5 },
    );
    expect(rates.a).toBeCloseTo(0.6);
  });

  it("discounts opponents the engine rates far from reality in either direction", () => {
    const report = calibrate({ a: 0.7, b: 0.5, c: 0.1 }, { a: 0.55, b: 0.55, c: 0.56 });
    const by = Object.fromEntries(report.rows.map((r) => [r.archetypeId, r.reliability]));
    expect(by.c).toBeLessThan(by.b);
    expect(by.a).toBeLessThan(by.b);
  });

  it("quarantines an opponent the engine misses by 45 points even when both sit at the bottom of the field", () => {
    const report = calibrate({ a: 0.55, b: 0.5, c: 0.09 }, { a: 0.58, b: 0.56, c: 0.54 });
    const by = Object.fromEntries(report.rows.map((r) => [r.archetypeId, r.reliability]));
    expect(by.c).toBeLessThanOrEqual(0.1 + 1e-9);
    expect(by.a).toBeGreaterThan(0.8);
  });

  it("re-weights matchups by reliability", () => {
    const wr = calibratedWinRate(
      [{ archetypeId: "a", metaShare: 0.5, winRate: 1 }, { archetypeId: "b", metaShare: 0.5, winRate: 0 }],
      { a: 0.25, b: 1 },
    );
    expect(wr).toBeCloseTo(0.2);
  });
});
