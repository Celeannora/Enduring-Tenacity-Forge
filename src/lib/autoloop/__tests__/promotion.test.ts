import { describe, expect, it } from "vitest";
import { evaluatePromotion, measurementFromMatchups, type MatchupTally } from "../promotion";

const pooled = (wins: number, n = 600) => ({ wins, losses: n - wins, rate: wins / n });
const row = (archetypeId: string, wins: number, metaShare: number): MatchupTally =>
  ({ archetypeId, wins, losses: 300 - wins, metaShare });
const field = (...rows: MatchupTally[]) => measurementFromMatchups(rows);

describe("fixed-budget promotion", () => {
  it("needs at least 29 additional wins in the 600-game uniform challenge", () => {
    expect(evaluatePromotion(pooled(330), pooled(358), 600, 1).status).toBe("rejected");
    const result = evaluatePromotion(pooled(330), pooled(359), 600, 1);
    expect(result.status).toBe("promoted");
    expect(result.low).toBeGreaterThan(0);
    expect(result.ci95?.[0]).toBeLessThan(0);
    expect(result.ci95?.[1]).toBeCloseTo(29 / 600 + 1.96 * Math.sqrt(0.5 / 600));
  });

  it("requires practical gain as well as statistical separation even with huge samples", () => {
    const n = 100000;
    const result = evaluatePromotion(pooled(0, n), pooled(1000, n), n, 1);
    expect(result.low).toBeGreaterThan(0);
    expect(result.status).toBe("rejected");
  });

  it("compares by opponent ID, not row position or pooled win rate", () => {
    const original = field(row("a", 210, 90), row("b", 90, 10));
    const selected = field(row("b", 210, 10), row("a", 180, 90));
    expect(selected.wins).toBeGreaterThan(original.wins);
    const result = evaluatePromotion(original, selected, 300, 2);
    expect(result.diff).toBeCloseTo(-0.05);
    expect(result.status).toBe("rejected");
  });

  it("widens the bound when most weight is on one opponent", () => {
    const compare = (w: number) => evaluatePromotion(
      field(row("a", 150, w), row("b", 150, 1 - w)),
      field(row("a", 166, w), row("b", 166, 1 - w)), 300, 2);
    expect(compare(0.5).status).toBe("promoted");
    expect(compare(0.9).status).toBe("rejected");
  });

  it("treats a field with all zero shares equally and counts draws only toward attempts", () => {
    const inc = field(row("a", 150, 0), { ...row("b", 50, 0), losses: 50, draws: 200 });
    const next = field(row("a", 240, 0), row("b", 180, 0));
    expect(inc.rate).toBe(0.5);
    expect(evaluatePromotion(inc, next, 300, 2).status).toBe("promoted");
  });

  it("does not promote on tiny budgets or very few decided games", () => {
    expect(evaluatePromotion(pooled(0, 4), pooled(4, 4), 4, 1).status).toBe("inconclusive");
    const empty = { archetypeId: "a", metaShare: 1, draws: 599 };
    const a = field({ ...empty, wins: 0, losses: 1 });
    const b = field({ ...empty, wins: 1, losses: 0 });
    expect(evaluatePromotion(a, b, 600, 1).status).toBe("inconclusive");
  });

  const a = row("a", 210, 0.7), b = row("b", 210, 0.3);
  const base = field(row("a", 120, 0.7), row("b", 120, 0.3));
  it.each([
    ["missing", field(a)],
    ["withheld", field(a, { ...b, withheld: true })],
    ["partial", field(a, { ...b, losses: b.losses - 1 })],
    ["duplicate", field(a, a)],
    ["replaced", field(a, { ...b, archetypeId: "c" })],
    ["reweighted", field(a, { ...b, metaShare: 0.1 })],
    ["missing breakdown", pooled(420)],
    ["malformed share", field(a, { ...b, metaShare: NaN })],
    ["inconsistent rate", { ...field(a, b), rate: 0.99 }],
    ["inconsistent counts", { ...field(a, b), wins: 599 }],
    ["undecided", field(a, { ...b, draws: 300, wins: 0, losses: 0 })],
  ] as const)("returns no decision for %s data", (_, variant) => {
    expect(evaluatePromotion(base, variant, 300, 2)).toMatchObject({
      status: "inconclusive", diff: null, ci95: null, low: null,
    });
  });
});
