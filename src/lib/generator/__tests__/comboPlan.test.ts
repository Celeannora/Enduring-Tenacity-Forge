import { describe, expect, it } from "vitest";
import {
  classCoverageProbability,
  compileComboGroups,
  planAssemblyProbability,
  prerequisiteEvents,
  producesEvent,
  triggerEvents,
  type ComboPlan,
} from "../comboPlan";
import type { VerifiedCombo } from "../comboLookup";
import type { DeckEntry } from "../../legality";
import type { CardRecord } from "../../types";

const pkg = (id: string, a: string, b: string, prerequisites?: string): VerifiedCombo => ({
  id, cardOracleIds: [a, b], cardNames: [a, b], description: "", explanation: "",
  source: "Commander Spellbook", requiredQuantities: { [a]: 1, [b]: 1 }, prerequisites,
});

const entry = (oracleId: string, quantity: number): DeckEntry => ({
  card: { oracleId, name: oracleId, typeLine: "Creature", cmc: 3 } as unknown as CardRecord,
  quantity, board: "main",
});

const filler = (n: number): DeckEntry[] => (n > 0 ? [entry("filler", n)] : []);

describe("combo plan", () => {
  it("groups packages around the most-shared card and treats its partners as one class", () => {
    const groups = compileComboGroups(
      [pkg("1", "hub", "a"), pkg("2", "hub", "b"), pkg("3", "hub", "c")],
      new Set(["a"]), () => true,
    );
    expect(groups).toHaveLength(1);
    expect(groups[0].hubId).toBe("hub");
    expect(groups[0].partnerIds).toEqual(["a", "b", "c"]);
  });

  it("treats unknown prerequisites as unknown rather than satisfied", () => {
    expect(prerequisiteEvents("Some bespoke board state.")).toBeNull();
    const groups = compileComboGroups([pkg("1", "x", "y", "Some bespoke board state.")], new Set(["x"]), () => true);
    expect(groups).toHaveLength(0);
  });

  it("compiles a recognised prerequisite into a starter requirement", () => {
    const groups = compileComboGroups([pkg("1", "x", "y", "You have a way to gain life.")], new Set(["x"]), () => true);
    expect(groups[0].requireStarter).toBe(true);
    expect(groups[0].events).toContain("lifegain");
  });

  it("derives events from oracle text", () => {
    expect(triggerEvents("Whenever you gain life, target opponent loses that much life.")).toContain("lifegain");
    expect(triggerEvents("Whenever an opponent loses life, you gain that much life.")).toContain("lifeloss");
    expect(producesEvent("Each opponent loses 2 life and you gain 2 life.", "lifegain")).toBe(true);
    expect(producesEvent("Draw a card.", "lifegain")).toBe(false);
  });

  it("never lowers assembly odds when a copy of a bottleneck class is added", () => {
    const plan: ComboPlan = { hubIds: ["hub"], partnerIds: ["a"], starterIds: [], requireStarter: false, events: [] };
    let prev = -1;
    for (let hub = 0; hub <= 4; hub++) {
      for (let a = 0; a <= 8; a++) {
        const deck = [entry("hub", hub), entry("a", a), ...filler(60 - hub - a)].filter((e) => e.quantity > 0);
        const p = planAssemblyProbability(deck, plan);
        if (a > 0) expect(p).toBeGreaterThanOrEqual(planAssemblyProbability(
          [entry("hub", hub), entry("a", a - 1), ...filler(60 - hub - a + 1)].filter((e) => e.quantity > 0), plan) - 1e-12);
        prev = p;
      }
    }
    expect(prev).toBeGreaterThan(0.4);
  });

  it("values a 4+8 split far above a 1+1 split", () => {
    const plan: ComboPlan = { hubIds: ["hub"], partnerIds: ["a"], starterIds: [], requireStarter: false, events: [] };
    const thin = planAssemblyProbability([entry("hub", 1), entry("a", 1), ...filler(58)], plan);
    const deep = planAssemblyProbability([entry("hub", 4), entry("a", 8), ...filler(48)], plan);
    expect(thin).toBeLessThan(0.06);
    expect(deep).toBeGreaterThan(0.45);
  });

  it("matches the closed form for two classes", () => {
    expect(classCoverageProbability(60, [4, 4], 12)).toBeGreaterThan(0.29);
    expect(classCoverageProbability(60, [0, 4], 12)).toBe(0);
  });
});

describe("multi-route assembly", () => {
  it("does not credit cross-route pairs", async () => {
    const { planAssemblyProbability, classCoverageProbability } = await import("../comboPlan");
    const mk = (id: string, q: number) => ({ card: { oracleId: id, cmc: 3, typeLine: "Creature", oracleText: "" } as never, quantity: q, board: "main" as const });
    const entries = [mk("A", 4), mk("B", 4), mk("C", 4), mk("D", 4), { card: { oracleId: "L", cmc: 0, typeLine: "Basic Land", oracleText: "" } as never, quantity: 44, board: "main" as const }];
    const plan = { hubIds: ["A", "C"], partnerIds: ["B", "D"], starterIds: [], requireStarter: false, events: [], groups: [{ hubIds: ["A"], partnerIds: ["B"] }, { hubIds: ["C"], partnerIds: ["D"] }] };
    const p = planAssemblyProbability(entries, plan as never, 2);
    const single = classCoverageProbability(60, [4, 4], 2);
    expect(p).toBeLessThan(2 * single + 1e-9);
    expect(p).toBeCloseTo(2 * single, 6); // two draws cannot complete both routes
  });
});
