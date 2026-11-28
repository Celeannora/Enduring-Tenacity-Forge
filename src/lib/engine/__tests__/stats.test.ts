import { describe, it, expect } from "vitest";
import { gamesForMargin, wilsonInterval, Z_95 } from "../stats";

describe("engine stats", () => {
  it("matches reference Wilson intervals", () => {
    // Reference values computed independently (Wilson 1927, z = 1.959964).
    const [lo, hi] = wilsonInterval(50, 100)!;
    expect(lo).toBeCloseTo(0.4038, 4);
    expect(hi).toBeCloseTo(0.5962, 4);
    const [lo2, hi2] = wilsonInterval(81, 263)!;
    expect(lo2).toBeCloseTo(0.2553, 3);
    expect(hi2).toBeCloseTo(0.3662, 3);
  });

  it("handles edge cases", () => {
    expect(wilsonInterval(0, 0)).toBeNull();
    expect(wilsonInterval(NaN, 10)).toBeNull();
    const [lo, hi] = wilsonInterval(10, 10)!;
    expect(hi).toBeCloseTo(1, 10);
    expect(lo).toBeCloseTo(0.7225, 4);
    const [lo0, hi0] = wilsonInterval(0, 10)!;
    expect(lo0).toBeCloseTo(0, 10);
    expect(hi0).toBeCloseTo(0.2775, 4);
    expect(() => wilsonInterval(11, 10)).toThrow(RangeError);
  });

  it("sizes runs for a target margin", () => {
    expect(Z_95).toBeCloseTo(1.96, 2);
    expect(gamesForMargin(0.05)).toBe(385);
    expect(gamesForMargin(0.1)).toBe(97);
    expect(gamesForMargin(0.05, 0.2)).toBe(246);
    expect(() => gamesForMargin(0)).toThrow(RangeError);
    expect(() => gamesForMargin(0.05, 2)).toThrow(RangeError);
  });
});
