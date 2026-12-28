import { afterEach, describe, expect, it, vi } from "vitest";
import type { CardRecord } from "../../types";
import type { DeckEntry } from "../../legality";
import * as fitness from "../fitness";
import * as weights from "../weights";
import { fitnessSearch } from "../fitnessSearch";
import { discoverDirectionalPackages } from "../packageSearch";
import { validateGenerationResult } from "../validation";

afterEach(() => { vi.restoreAllMocks(); });

function spell(id: string, oracleText = ""): CardRecord {
  return {
    id, oracleId: id, name: id, oracleText, manaCost: "{2}", cmc: 2, typeLine: "Enchantment",
    priceUsd: 1, rarity: "common", keywordsJson: "[]", producedManaJson: "[]", colorIdentityJson: "[]",
    legalitiesJson: '{"standard":"legal","brawl":"legal"}',
  } as CardRecord;
}
const gain = spell("gain", "At the beginning of your upkeep, you gain 2 life.");
const payoff = spell("drain", "Whenever you gain life, each opponent loses 1 life.");
const amplifier = spell("double", "If you would gain life, you gain twice that much life instead.");
const land = { ...spell("Wastes"), typeLine: "Basic Land", cmc: 0 };
const main = (card: CardRecord, quantity = 1): DeckEntry => ({ board: "main", card, quantity });
const start = [main(land, 24), ...Array.from({ length: 9 }, (_, i) => main(spell("donor" + i), 4))];
const context: Parameters<typeof fitnessSearch>[1] = {
  options: { engine: "offline", format: "standard", archetype: "Midrange", colors: [] },
  pool: [gain, payoff], basics: [], locked: new Set(), landFloor: 24,
  iterations: 4, seed: 42, targetAvgCmc: 2, fitness: { seed: 7, trials: 12 },
};

// Isolate the search policy from future changes to model weights. One piece
// alone is worse than the incumbent; only the complete package improves it.
function valley(required = [gain, payoff], held = 0.6) {
  vi.spyOn(weights, "deckScore").mockReturnValue({ total: 100 } as ReturnType<typeof weights.deckScore>);
  vi.spyOn(weights, "cardScore").mockImplementation(card => required.includes(card) ? 1 : 10);
  return vi.spyOn(fitness, "deckFitness").mockImplementation((entries, ctx) => {
    const n = required.filter(card => entries.some(e => e.board === "main" && e.card.oracleId === card.oracleId)).length;
    const total = n === required.length ? (ctx?.seed === 1007 ? held : 0.6) : n ? 0.45 : 0.5;
    return { total, playability: { unrestrictedAnswerCopies: 0, nonlandCopies: 36 } } as fitness.FitnessResult;
  });
}

describe("directional package discovery", () => {
  it("requires real directed edges and distinct identities, not two receivers or a random third", () => {
    expect(discoverDirectionalPackages([payoff, amplifier], [], 4)).toEqual([]);
    const pool = [spell("other"), gain, { ...gain }, payoff, amplifier];
    const found = discoverDirectionalPackages(pool, [], 3);
    expect(found.map(p => p.cards.length)).toEqual([2, 3, 2]);
    expect(new Set(found[1].cards)).toEqual(new Set([gain, payoff, amplifier]));
    expect(discoverDirectionalPackages(pool, [], 1)).toEqual(found.slice(0, 1));
    expect(discoverDirectionalPackages(pool, [], 0)).toEqual([]);
  });

  it("checks trigger eligibility even outside the first ETB source bucket", () => {
    const twice = spell("twice", "If a triggered ability of a creature you control with power 2 or less triggers, it triggers an additional time.");
    const creature = { ...gain, typeLine: "Creature", power: "2" };
    const large = Array.from({ length: 12 }, (_, i) => ({ ...creature, oracleId: String(i), power: "4" }));
    expect(discoverDirectionalPackages([...large, creature, twice], [], 5).map(p => p.cards)).toEqual([[creature, twice]]);
  });
});

describe("bounded coordinated fitness search", () => {
  it("keeps the single-card path as default and as fallback without a linked package", () => {
    valley([gain]);
    const one = { ...context, pool: [gain] };
    const single = fitnessSearch(start, one);
    expect(single.diagnostics).toMatchObject({ mode: "single", accepted: 1, packageAttempts: 0 });
    const fallback = fitnessSearch(start, { ...one, mode: "package" });
    expect(fallback.entries).toEqual(single.entries);
    expect(fallback.diagnostics.singleEvaluated).toBe(single.evaluated);
  });

  it("crosses a valley neither single crosses, with the same number of actual fitness evaluations", () => {
    const measured = valley();
    for (const piece of [gain, payoff]) {
      const single = fitnessSearch(start, { ...context, pool: [piece] });
      expect(single.entries).toEqual(start);
      expect(single.diagnostics).toMatchObject({ singleEvaluated: 4, packageEvaluated: 0, heldOutPassed: null });
      expect(measured.mock.results.slice(1, 5).map(x => x.type === "return" && x.value.total)).toEqual([0.45, 0.45, 0.45, 0.45]);
      measured.mockClear();
    }
    const joint = fitnessSearch(start, { ...context, mode: "package" });
    expect(joint.diagnostics).toMatchObject({ evaluated: 4, packageAccepted: 1, accepted: 1, heldOutPassed: true });
    expect(joint.diagnostics.singleEvaluated + joint.diagnostics.packageEvaluated).toBe(4);
    expect(measured).toHaveBeenCalledTimes(7); // baseline, four trials, two fresh checks
    expect(measured.mock.calls.map(([, ctx]) => ctx?.seed)).toEqual([7, 7, 7, 7, 7, 1007, 1007]);
    expect(joint.log[0]).toContain("lifegain");
    expect(validateGenerationResult(joint.entries, context.options).legal).toBe(true);
    expect(fitnessSearch(start, { ...context, mode: "package" })).toEqual(joint);
    expect(start.every(e => e.quantity === 4 || e.quantity === 24)).toBe(true);
  });

  it("can add a connected triple buried below the 90-card single shortlist", () => {
    valley([gain, payoff, amplifier]);
    const pool = [...Array.from({ length: 95 }, (_, i) => spell("decoy" + i)), gain, payoff, amplifier];
    expect(fitnessSearch(start, { ...context, pool }).accepted).toBe(0);
    const result = fitnessSearch(start, { ...context, pool, mode: "package" });
    expect(result.diagnostics.packageAccepted).toBe(1);
    expect(result.diagnostics.packageOutsideShortlist).toBeGreaterThan(0);
    expect(result.entries.slice(-3).map(e => e.card.name).sort()).toEqual(["double", "drain", "gain"]);
  });

  it("reverts the entire move when fresh shuffles do not improve it", () => {
    valley([gain, payoff], 0.49);
    const result = fitnessSearch(start, { ...context, mode: "package" });
    expect(result.diagnostics).toMatchObject({ packageAccepted: 1, heldBefore: 0.5, heldAfter: 0.49, heldOutPassed: false, accepted: 0 });
    expect(result.entries).toEqual(start);
    expect(result.after).toEqual(result.before);
  });

  it("retains the deck-score guard for joint moves even when training fitness increases", () => {
    valley();
    const result = fitnessSearch(start, { ...context, mode: "package", scoreGuard: 1.1 });
    expect(result.diagnostics.packageEvaluated).toBeGreaterThan(0);
    expect(result.diagnostics.packageAccepted).toBe(0);
    expect(result.entries).toEqual(start);
  });

  it("cannot sacrifice seeds, pins, preferred cards, exact focus, locks, lands or sideboard", () => {
    valley();
    const entries = [main(land, 40), ...start.slice(1, 6), { ...main(spell("side")), board: "side" as const }];
    entries[2] = { ...entries[2], quantityLocked: true };
    const options = { ...context.options, seedEntries: [entries[1]], preferEntries: [entries[3]], focusEntries: [entries[4]] };
    const locked = new Set([entries[5].card.oracleId]);
    const result = fitnessSearch(entries, { ...context, options, locked, mode: "package", landFloor: 40 });
    expect(result.entries).toEqual(entries);
    expect(result.evaluated).toBe(0);
    expect(result.diagnostics.attempts).toBeLessThanOrEqual(32);
  });

  it("rejects over-cap, over-price, banned and off-color incoming packages before fitness", () => {
    valley();
    const options = { ...context.options, maxCardPriceUsd: 2 };
    for (const card of [{ ...gain, priceUsd: 3 }, { ...gain, legalitiesJson: '{"standard":"banned"}' },
      { ...gain, colorIdentityJson: '["W"]' }]) {
      const result = fitnessSearch(start, { ...context, options, mode: "package", pool: [card, payoff] });
      expect(result.diagnostics.packageEvaluated).toBe(0);
    }
    const side = { ...main(gain, 4), board: "side" as const };
    const result = fitnessSearch([...start, side], { ...context, mode: "package" });
    expect(result.diagnostics.packageEvaluated).toBe(0);
    expect(result.entries).toEqual([...start, side]);
  });

  it("never exceeds singleton limits or spends a zero budget", () => {
    valley();
    const entries = [main(land, 51), main(gain), ...start.slice(1, 9).map(e => main(e.card))];
    const options = { ...context.options, format: "brawl" as const };
    expect(validateGenerationResult(entries, options).legal).toBe(true);
    const result = fitnessSearch(entries, { ...context, options, mode: "package" });
    expect(result.diagnostics.packageEvaluated).toBe(0);
    const zero = fitnessSearch(start, { ...context, mode: "package", iterations: 0 });
    expect(zero.diagnostics).toMatchObject({ attempts: 0, packageAttempts: 0, evaluated: 0 });
  });

  it("never enables strategy scoring implicitly and keeps the same policy on fresh shuffles", () => {
    const measured = valley();
    const run = (enabled?: boolean, override?: boolean) => {
      measured.mockClear();
      fitnessSearch(start, {
        ...context, mode: "package", iterations: 1,
        options: { ...context.options, strategyScoring: enabled },
        fitness: { ...context.fitness, strategyScoring: override, strategyTerms: false },
      });
      expect(measured).toHaveBeenCalledTimes(4);
      for (const [, settings] of measured.mock.calls) expect(settings?.strategyTerms).toBe(false);
      return measured.mock.calls.map(([, settings]) => settings?.strategyScoring);
    };
    expect(run()).toEqual([false, false, false, false]);
    expect(run(true)).toEqual([true, true, true, true]);
    expect(run(true, false)).toEqual([false, false, false, false]);
  });
});
