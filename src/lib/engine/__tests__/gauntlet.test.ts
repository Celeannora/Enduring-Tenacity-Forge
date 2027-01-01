import { afterEach, describe, it, expect } from "vitest";
import gauntletJson from "../../../data/meta/standard-gauntlet.json";
import bo1GauntletJson from "../../../data/meta/standard-bo1-gauntlet.json";
import { finalizeRun } from "../evidence";
import {
  defaultOpponents, nameOnlyCardRef, resolveGauntletDecks, runGauntlet, summarizeGauntlet,
  type GauntletArchetype, type GauntletSnapshot, type MatchupOutcome,
} from "../gauntlet";
import {
  allKnownMetaArchetypeNames, getGauntletSnapshot, hasUpdatedGauntletSnapshots,
  isValidGauntletSnapshot, restoreBundledGauntletSnapshots, resolveGauntletMode,
  updateGauntletSnapshots,
} from "../gauntletField";
import type { SimulationEngine, SimulationRun } from "../types";
import { card, faces } from "./fixtures";

afterEach(() => {
  restoreBundledGauntletSnapshots();
});

const arch = (id: string, metaShare: number, main: [string, number][]): GauntletArchetype => ({
  id, name: id.toUpperCase(), colors: [], metaShare, sourceUrl: "https://example.test",
  main: main.map(([name, qty]) => ({ name, qty })), side: [],
});

const run = (wins: number, losses: number, extra: Partial<SimulationRun> = {}): SimulationRun => ({
  ...finalizeRun({
    engine: "forge", engineVersion: "2.0.16", aiProfile: "Default", seed: 1, games: wins + losses,
    wins, losses, draws: 0, timeouts: 0, unsupportedCards: [], aiPoorCards: [], durationMs: 1,
  }),
  ...extra,
});

describe("committed gauntlet", () => {
  it("has full 60-card lists with meta shares", () => {
    const g = gauntletJson as GauntletSnapshot;
    expect(g.schemaVersion).toBe(1);
    expect(g.archetypes.length).toBeGreaterThanOrEqual(8);
    for (const a of g.archetypes) {
      expect(a.main.reduce((n, c) => n + c.qty, 0)).toBeGreaterThanOrEqual(60);
      expect(a.side.reduce((n, c) => n + c.qty, 0)).toBeLessThanOrEqual(15);
      expect(a.metaShare).toBeGreaterThan(0);
    }
    expect(new Set(g.archetypes.map((a) => a.id)).size).toBe(g.archetypes.length);
  });

  it("ships a valid 60-card Best-of-One gauntlet snapshot and auto-routes by sideboard count", () => {
    const bo1 = bo1GauntletJson as GauntletSnapshot;
    expect(bo1.schemaVersion).toBe(1);
    expect(bo1.archetypes.length).toBeGreaterThanOrEqual(8);
    for (const a of bo1.archetypes) {
      expect(a.main.reduce((n, c) => n + c.qty, 0)).toBe(60);
      expect(a.side).toHaveLength(0);
      expect(a.metaShare).toBeGreaterThanOrEqual(0);
    }
    expect(bo1.archetypes.filter((a) => a.metaShare > 0).length).toBeGreaterThanOrEqual(8);
    expect(new Set(bo1.archetypes.map((a) => a.id)).size).toBe(bo1.archetypes.length);

    expect(resolveGauntletMode("auto", false)).toBe("bo1");
    expect(resolveGauntletMode("auto", true)).toBe("bo3");
    expect(resolveGauntletMode("bo1", true)).toBe("bo1");
    expect(resolveGauntletMode("bo3", false)).toBe("bo3");

    expect(getGauntletSnapshot("bo1").archetypes[0].id).toBe(bo1.archetypes[0].id);
    expect(getGauntletSnapshot("bo3").archetypes[0].id).toBe((gauntletJson as GauntletSnapshot).archetypes[0].id);

    const names = allKnownMetaArchetypeNames();
    expect(names).toContain(bo1.archetypes[0].name);
    expect(names).toContain((gauntletJson as GauntletSnapshot).archetypes[0].name);
    expect(new Set(names).size).toBe(names.length);
  });
});

describe("opponent snapshot updates", () => {
  it("validates and activates both refreshed snapshots together", async () => {
    const bo1 = { ...(bo1GauntletJson as GauntletSnapshot), updatedAt: "2027-01-01T00:00:00.000Z" };
    const bo3 = { ...(gauntletJson as GauntletSnapshot), updatedAt: "2027-01-02T00:00:00.000Z" };
    const fetcher: typeof fetch = async (input) => ({
      ok: true,
      status: 200,
      json: async () => String(input).includes("bo1") ? bo1 : bo3,
    } as Response);

    expect(isValidGauntletSnapshot(bo1)).toBe(true);
    const pair = await updateGauntletSnapshots(fetcher);
    expect(pair.bo1.updatedAt).toBe(bo1.updatedAt);
    expect(pair.bo3.updatedAt).toBe(bo3.updatedAt);
    expect(getGauntletSnapshot("bo1").updatedAt).toBe(bo1.updatedAt);
    expect(getGauntletSnapshot("bo3").updatedAt).toBe(bo3.updatedAt);
    expect(hasUpdatedGauntletSnapshots()).toBe(true);
  });

  it("rejects invalid snapshots without replacing the current lists", async () => {
    const before = getGauntletSnapshot("bo1");
    const fetcher: typeof fetch = async (input) => ({
      ok: true,
      status: 200,
      json: async () => String(input).includes("bo1") ? { schemaVersion: 99 } : gauntletJson,
    } as Response);

    await expect(updateGauntletSnapshots(fetcher)).rejects.toThrow("invalid snapshot format");
    expect(getGauntletSnapshot("bo1")).toBe(before);
    expect(hasUpdatedGauntletSnapshots()).toBe(false);
  });
});

describe("resolveGauntletDecks", () => {
  it("uses the card DB, matches front faces, and falls back to name-only refs", async () => {
    const db = [
      card({ name: "Lightning Bolt", oracleId: "bolt", setCode: "m10" }),
      card({ name: "Sink into Stupor // Soporific Springs", oracleId: "sink", layout: "modal_dfc", cardFacesJson: faces("Sink into Stupor", "Soporific Springs"), setCode: "mh3" }),
    ];
    const seen: string[][] = [];
    const decks = await resolveGauntletDecks(
      [arch("a", 0.1, [["Lightning Bolt", 4], ["Sink into Stupor", 2], ["Mystery Card", 3], ["Lightning Bolt", 1]])],
      async (names) => { seen.push(names); return db.filter((c) => names.includes(c.name) || names.includes(c.name.split(" // ")[0])); },
    );
    const d = decks.get("a")!;
    expect(seen).toHaveLength(1);
    expect(d.main.map((e) => [e.card.oracleId, e.quantity])).toEqual([["bolt", 5], ["sink", 2], ["name:Mystery Card", 3]]);
    expect(d.main[0].card.forgeEdition).toBe("M10");
    expect(d.main[1].card.forgeName).toBe("Sink into Stupor");
    expect(nameOnlyCardRef("Fire // Ice").forgeName).toBe("Fire");
  });
});

describe("defaultOpponents", () => {
  it("picks the highest meta shares", () => {
    expect(defaultOpponents([arch("x", 0.01, []), arch("y", 0.2, []), arch("z", 0.1, [])], 2)).toEqual(["y", "z"]);
  });
});

describe("summarizeGauntlet", () => {
  const o = (id: string, share: number, r: SimulationRun, status: MatchupOutcome["assessment"]["status"] = "ok"): MatchupOutcome =>
    ({ archetypeId: id, name: id, metaShare: share, run: r, assessment: { status, reasons: [] } });

  it("weights by meta share and excludes withheld matchups", () => {
    const s = summarizeGauntlet([o("a", 0.3, run(30, 10)), o("b", 0.1, run(10, 30)), o("c", 0.6, run(0, 0), "withheld")]);
    expect(s.weightedWinRate).toBeCloseTo(0.75 * 0.75 + 0.25 * 0.25, 10);
    expect(s.ci95![0]).toBeLessThan(s.weightedWinRate!);
    expect(s.ci95![1]).toBeGreaterThan(s.weightedWinRate!);
    expect(s.coveredShare).toBeCloseTo(0.4, 10);
    expect(s.withheld).toBe(1);
  });
  it("returns nulls when nothing is usable", () => {
    expect(summarizeGauntlet([]).weightedWinRate).toBeNull();
  });
});

describe("runGauntlet", () => {
  it("runs matchups in order with distinct seeds and reports progress", async () => {
    const seeds: number[] = [];
    const engine: SimulationEngine = {
      id: "forge",
      capabilities: async () => { throw new Error("unused"); },
      checkDeck: async () => [],
      runMatchup: async (req, options) => {
        seeds.push(req.seed);
        options?.onProgress?.({ gamesCompleted: 1, gamesTotal: req.games, status: "running" });
        return run(1, 1);
      },
    };
    const a = arch("a", 0.2, [["X", 60]]);
    const b = arch("b", 0.1, [["Y", 60]]);
    const deck = { name: "me", main: [{ quantity: 60, card: nameOnlyCardRef("Z") }], side: [] };
    const progress: string[] = [];
    const out = await runGauntlet(engine, deck, [{ archetype: a, deck }, { archetype: b, deck }], {
      games: 2, seed: 5, aiProfile: "Default", onProgress: (p) => progress.push(`${p.archetypeId}:${p.gamesCompleted}`),
    });
    expect(out.map((x) => x.archetypeId)).toEqual(["a", "b"]);
    expect(new Set(seeds).size).toBe(2);
    expect(progress).toEqual(["a:0", "a:1", "b:0", "b:1"]);
    expect(out[0].assessment.status).toBe("low_confidence");
  });
});
