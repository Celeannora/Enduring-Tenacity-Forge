// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { generationFixture } from "../../../../scripts/fixtures/generation";
import { MACRO_LABELS } from "../../archetypeVocab";
import { comboCandidateCards } from "../../combos/comboContext";
import { getGauntletSnapshot } from "../../engine/gauntletField";
import { validateDeck, type DeckEntry } from "../../legality";
import { toCardRecord } from "../../scryfall";
import { discoverDecks, discoveryPlan, generationGauntlet } from "../discovery";
import * as fitness from "../fitness";
import type { GenerateOptions, GenerateResult } from "../types";

const base: GenerateOptions = { engine: "offline", archetype: "Midrange", colors: [], discovery: {} };
const cards = generationFixture().map(c => toCardRecord(c, ""));
const land = { ...cards[0], name: "Wastes", oracleId: "colorless-land", colorIdentityJson: "[]", typeLine: "Basic Land" };
const spell = { ...cards[1], name: "Fixture spell", oracleId: "colorless-spell", colorIdentityJson: "[]",
  oracleText: "A deck can have any number of cards named Fixture spell." };
const pool = [...cards, spell, land];

// Construction is injected to isolate scheduler behavior from optimizer tuning.
function fixture(options: GenerateOptions, spells = 36, deckScore = 1): GenerateResult {
  const entries: DeckEntry[] = [
    { board: "main", card: land, quantity: 60 - spells },
    { board: "main", card: spell, quantity: spells },
  ];
  return {
    entries, validation: validateDeck(entries, "standard"), archetype: options.archetype,
    diagnostics: { deckScore, reasoning: [], cardScoreSum: deckScore, curveDeviation: 0, manaBaseCoverage: 1,
      optimizerSteps: 0, primaryAxes: [] }, scoringOptions: options,
    totalCards: 60, seededCards: [], focusedCards: [], cardReasons: {},
    scoreBreakdown: { cardScores: [], totals: { cardScoreSum: deckScore, curvePenalty: 0, manaPenalty: 0,
      profilePenalty: 0, redundancyContribution: 0, comboContribution: 0, finalScore: deckScore } },
  };
}

const model = (total: number) => ({ total }) as fitness.FitnessResult;
afterEach(() => { vi.restoreAllMocks(); });

describe("discovery planning", () => {
  it("uses a matching Standard field only for eligible environments", () => {
    expect(generationGauntlet(base)).toBe(getGauntletSnapshot("bo1"));
    expect(generationGauntlet({ ...base, playEnvironment: "bo3" })).toBe(getGauntletSnapshot("bo3"));
    expect(generationGauntlet({ ...base, format: "modern" })).toBeNull();
    expect(generationGauntlet({ ...base, playEnvironment: "casual" })).toBeNull();
  });

  it("interleaves all seven strategies and ten color pairs before repeating a palette", () => {
    const plan = discoveryPlan(base);
    expect(plan).toHaveLength(15);
    expect(new Set(plan.slice(0, 7).map(p => p.archetype))).toEqual(new Set(MACRO_LABELS));
    expect(new Set(plan.filter(p => p.colors.length === 2).map(p => p.colors.join(""))).size).toBe(10);
    const full = discoveryPlan({ ...base, discovery: { maxCandidates: 105 } });
    expect(new Set(full.map(p => p.archetype + p.colors.join(""))).size).toBe(105);
    expect(full.slice(0, plan.length)).toEqual(plan);
  });

  it("respects exact palettes, colorless requests, three-color seeds and explicit strategies", () => {
    const fixed = { ...base, discovery: { fixedArchetype: true, fixedColors: true } };
    expect(discoveryPlan(fixed)).toEqual([{ archetype: "Midrange", colors: [] }]);
    expect(discoveryPlan({ ...fixed, colors: ["R", "G"] })).toEqual([{ archetype: "Midrange", colors: ["R", "G"] }]);
    const seed: DeckEntry = { card: { ...spell, colorIdentityJson: '["W","U","G"]' }, board: "main", quantity: 1 };
    const guided = discoveryPlan({ ...base, seedEntries: [seed] });
    expect(guided).toHaveLength(7);
    expect(guided.every(p => p.colors.join("") === "WUG")).toBe(true);
    expect(() => discoveryPlan({ ...fixed, focusEntries: [seed] })).toThrow(/fixed discovery colors/);
  });

  it("widens the shared combo prepass only for automatic discovery colors", () => {
    expect(comboCandidateCards({ ...base, discovery: undefined }, cards)).toEqual([]);
    expect(comboCandidateCards(base, cards).length).toBeGreaterThan(0);
    expect(comboCandidateCards({ ...base, discovery: { fixedColors: true } }, cards)).toEqual([]);
  });

  it.each([0, -1, 106, NaN, 1.1])("rejects an invalid candidate limit (%s)", maxCandidates => {
    expect(() => discoveryPlan({ ...base, discovery: { maxCandidates } })).toThrow(/maxCandidates/);
  });
});

describe("bounded common-model comparison", () => {
  it.each([undefined, false, true])("opts into the experimental evaluator only when explicitly enabled (%s)", strategyScoring => {
    const scores = vi.spyOn(fitness, "deckFitness").mockReturnValue(model(0.5));
    const opts = { ...base, strategyScoring, discovery: { maxCandidates: 2 } };
    const { variants: [winner] } = discoverDecks(opts, pool, o => fixture(o));
    expect(scores.mock.calls.every(([, ctx]) => ctx?.strategyScoring === (strategyScoring === true))).toBe(true);
    expect(winner.diagnostics.discovery?.strategyScoring).toBe(strategyScoring === true);
  });

  it("checks actual locks before scoring and rejects a worse refinement despite a high heuristic score", () => {
    const opts: GenerateOptions = { ...base, discovery: { maxCandidates: 3, seed: 32 },
      focusEntries: [{ card: spell, quantity: 35, board: "main", quantityMode: "minimum" }],
      fitnessSearch: { iterations: 12, mode: "package" } };
    const scores = vi.spyOn(fitness, "deckFitness")
      .mockReturnValueOnce(model(0.1)).mockReturnValueOnce(model(0.6)).mockReturnValueOnce(model(0.5));
    const build = vi.fn((request: GenerateOptions) => {
      if (request.fitnessSearch) {
        const refined = fixture(request, 37, 999);
        refined.diagnostics.fitnessSearch = { packageAttempts: 3 } as NonNullable<typeof refined.diagnostics.fitnessSearch>;
        return refined;
      }
      if (request.archetype === "Aggro") return fixture(request, 34, 900);
      return fixture(request, 35, request.archetype === "Midrange" ? 100 : 10);
    });
    const { variants: [winner] } = discoverDecks(opts, pool, build);
    expect(winner.archetype).toBe("Control");
    expect(winner.diagnostics.deckScore).toBe(10);
    expect(build).toHaveBeenCalledTimes(4);
    expect(build.mock.calls.slice(0, 3).every(([o]) => o.optimizationIterations === 0 && !o.fitnessSearch)).toBe(true);
    expect(scores).toHaveBeenCalledTimes(3);
    expect(scores.mock.calls.every(([, ctx]) => ctx?.seed === 32 && ctx.trials === 128)).toBe(true);
    const report = winner.diagnostics.discovery!;
    expect(report).toMatchObject({ attempted: 3, legal: 2, refinements: 1, seed: 32, timedOut: false });
    expect(report.candidates[0].error).toMatch(/requires at least/);
    expect(report.candidates[2]).toMatchObject({ chosen: true, fitness: 0.6, packageSteps: 3, refined: false });
  });

  it("returns distinct variants from one search, each with an independent winner marker", () => {
    vi.spyOn(fitness, "deckFitness").mockReturnValue(model(0.4));
    const opts = { ...base, variants: 3, discovery: { maxCandidates: 3 } };
    const { variants } = discoverDecks(opts, pool, o => fixture(o, o.archetype === "Control" ? 35 : 36));
    expect(variants).toHaveLength(2);
    for (const variant of variants) {
      const chosen = variant.diagnostics.discovery!.candidates.filter(c => c.chosen);
      expect(chosen.map(c => c.archetype)).toEqual([variant.archetype]);
    }
  });

  it("stops between builds, retains an incumbent and never returns an unvalidated fallback", () => {
    const opts = { ...base, discovery: { maxMs: 2 } };
    let tick = 0;
    const { variants: [winner] } = discoverDecks(opts, pool, o => fixture(o), () => tick++);
    expect(winner.diagnostics.discovery).toMatchObject({ timedOut: true, attempted: 1, refinements: 0 });
    expect(() => discoverDecks({ ...base, discovery: { maxCandidates: 2 } }, pool, o => fixture(o, 59)))
      .toThrow(/No legal discovery candidate.*lands/);
    expect(() => discoverDecks(base, [], o => fixture(o))).toThrow(/legal nonland/);
  });
});
