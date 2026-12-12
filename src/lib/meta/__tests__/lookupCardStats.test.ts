import { describe, expect, it } from "vitest";
import { lookupCardStats } from "../metaScoring";

describe("lookupCardStats", () => {
  const stat = { oracleId: "x", inclusionRate: 0.7, winRateDelta: 0.02, archetypeCount: 1 };
  it("finds stats keyed by oracleId or by card name", () => {
    expect(lookupCardStats({ cardStats: new Map([["id-1", stat]]) }, { oracleId: "id-1", name: "A" })).toBe(stat);
    expect(lookupCardStats({ cardStats: new Map([["A", stat]]) }, { oracleId: "id-1", name: "A" })).toBe(stat);
    expect(lookupCardStats({ cardStats: new Map() }, { oracleId: "id-1", name: "A" })).toBeUndefined();
  });
});
