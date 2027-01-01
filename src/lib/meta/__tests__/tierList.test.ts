import { beforeEach, describe, expect, it } from "vitest";
import type { GauntletArchetype, GauntletSnapshot } from "../../engine/gauntlet";
import { activeBo1Override, getBaseBo1Snapshot, getGauntletSnapshot, getTierField, isValidGauntletSnapshot, setTierField } from "../../engine/gauntletField";
import { buildTierField, matchTierList, normalizeDeckName, parseTierList } from "../tierList";

const deck = (id: string, name: string, metaShare = 0.1, qty = 60): GauntletArchetype =>
  ({ id, name, colors: ["W"], metaShare, sourceUrl: id.startsWith("custom-") ? "" : "https://example.com/d", main: [{ name: "Plains", qty }], side: [] });
const base: GauntletSnapshot = { schemaVersion: 1, format: "standard", updatedAt: "2027-01-01T00:00:00.000Z", source: "t",
  archetypes: [deck("bo1-a", "Alpha Control (Jace)"), deck("bo1-b", "Beta Burn", 0.2)] };

const TEXT = `Tier S\nDeck\nWin Rate\nMatches\nTotal matches: 2,000\nAlpha Control\n57.5%\n500\n31\n4-Color Gamma\n55%\n0.3k\n9\nBoros Dwarf\n54.0%\n100\n3`;

describe("tier list", () => {
  beforeEach(() => setTierField(null));

  it("reads names, win rates and matches from lines or tabs", () => {
    const t = parseTierList(TEXT);
    expect(t.totalMatches).toBe(2000);
    expect(t.rows).toEqual([
      { name: "Alpha Control", winRate: 0.575, matches: 500 },
      { name: "4-Color Gamma", winRate: 0.55, matches: 300 },
      { name: "Boros Dwarf", winRate: 0.54, matches: 100 },
    ]);
    expect(parseTierList("Alpha Control\t57.5%\t4.1%\t500\t31").rows).toEqual([{ name: "Alpha Control", winRate: 0.575, matches: 500 }]);
    expect(() => parseTierList("nothing useful")).toThrow("No decks found");
  });

  it("does not read the next deck's first letter as a K or M suffix", () => {
    expect(parseTierList("Total matches: 10,000\nMono-White Auras\n55%\n900").totalMatches).toBe(10000);
    expect(parseTierList("Total matches: 2.2M\nKona\n55%\n900").totalMatches).toBe(2200000);
  });

  it("matches common spelling differences", () => {
    expect(normalizeDeckName("Boros Dwarves")).toBe(normalizeDeckName("Boros Dwarf"));
    expect(normalizeDeckName("4c Gamma")).toBe(normalizeDeckName("4-Color Gamma"));
    expect(normalizeDeckName("Four-Color Gamma")).toBe(normalizeDeckName("4-Color Gamma"));
  });

  it("builds a field with pasted shares, counts added lists, and zeroes the rest", () => {
    const custom = deck("custom-1", "4c Gamma");
    const matches = matchTierList(parseTierList(TEXT), [[custom, deck("custom-2", "Boros Dwarf", 0, 40)], base.archetypes]);
    expect(matches.map((m) => m.deck?.id ?? null)).toEqual(["bo1-a", "custom-1", null]);
    const field = buildTierField(base, matches);
    expect(isValidGauntletSnapshot(field)).toBe(true);
    expect(field.archetypes.map((a) => [a.id, a.metaShare, a.ladderWinRate])).toEqual([
      ["bo1-a", 0.25, 0.575], ["tier-4color-gamma", 0.15, 0.55], ["bo1-b", 0, undefined],
    ]);
  });

  it("becomes the active Bo1 field and can be removed", () => {
    const table = parseTierList(TEXT);
    const snapshot = buildTierField(base, matchTierList(table, [base.archetypes]));
    expect(activeBo1Override()).toBeUndefined();
    setTierField({ table, snapshot });
    expect(getGauntletSnapshot("bo1")).toBe(snapshot);
    expect(activeBo1Override()).toBe(snapshot);
    expect(getTierField()?.table.rows).toHaveLength(3);
    setTierField(null);
    expect(getGauntletSnapshot("bo1")).toBe(getBaseBo1Snapshot());
  });
});
