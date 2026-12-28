import { expect, it } from "vitest";
import { proposals, runPromotionBenchmark } from "../../../../scripts/benchmark-promotion";
import { mulberry32 } from "../../handSimulator";

it("hides the gain and varies its position without changing the optimizer's inputs", () => {
  const position = mulberry32(765432);
  const slots = new Set<number>();
  for (let round = 1; round <= 8; round++) {
    const positive = proposals("positive", round, 6, position);
    const neutral = proposals("null", round, 6, position);
    expect(positive.candidates).toEqual(neutral.candidates);
    expect(neutral.planted).toBeUndefined();
    const slot = positive.candidates.findIndex(c => c.label === positive.planted);
    expect(slot).toBeGreaterThanOrEqual(0);
    slots.add(slot);
  }
  expect(slots.size).toBeGreaterThan(1);
});

it("filters neutral searches but still releases the planted +10pt gain", async () => {
  const { nullControl, positiveControl, passed } = await runPromotionBenchmark(true);
  for (const cell of [nullControl, positiveControl]) {
    expect(cell.runs).toBe(256);
    expect(cell.cost.challengeGames).toBe(cell.challenged * 2 * 600);
    expect(cell.cost.auditGames).toBe(cell.runs * 8000);
    expect(cell.promotions.count).toBeLessThanOrEqual(cell.challenged);
    expect(cell.promotions.count).toBe(cell.falsePromotions.count + cell.recoveries.count);
  }
  // Denominators include runs that never found a candidate.
  expect(nullControl.challenged).toBeGreaterThan(nullControl.runs / 4);
  expect(nullControl.promotions.count).toBeLessThanOrEqual(0.05 * nullControl.runs);
  expect(positiveControl.recoveries.count).toBeGreaterThanOrEqual(0.80 * positiveControl.runs);
  expect(nullControl.releasedAuditRate).toBeCloseTo(0.55, 2);
  expect(positiveControl.releasedAuditRate).toBeCloseTo(0.55 + 0.10 * positiveControl.recoveries.rate, 2);
  expect(passed).toBe(true);
});
