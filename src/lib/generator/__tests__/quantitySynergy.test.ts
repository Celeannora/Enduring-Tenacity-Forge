import { describe, expect, it } from "vitest";
import { card } from "../../engine/__tests__/fixtures";
import type { DeckEntry } from "../../legality";
import type { CardRecord } from "../../types";
import { directedPackageAccess, groupAccessProbability } from "../quantitySynergy";
import type { GenerateOptions } from "../types";
import { cardScoreDetail, deckComboBonus } from "../weights";

const entry = (card: CardRecord, quantity = 4): DeckEntry => ({ card, quantity, board: "main" });
const gain = card({ name: "Starter", oracleText: "You gain 3 life." });
const amount = card({ name: "Sink", typeLine: "Enchantment", oracleText: "Whenever you gain life, each opponent mills that many cards." });
const count = card({ name: "Observer", typeLine: "Enchantment", oracleText: "Whenever you gain life, draw a card." });
const options: GenerateOptions = { engine: "offline", format: "standard", archetype: "Midrange", colors: [] };

describe("draw access without replacement", () => {
  it("matches exhaustive enumeration for shared, disjoint and missing roles", () => {
    const physical = ["a", "a", "b", "c", "d", "z"];
    const entries = physical.map(id => entry(card({ name: id, oracleId: id }), 1));
    entries.push({ ...entry(card({ name: "x", oracleId: "x" })), board: "side" });
    for (const groups of [
      [["a", "a"]], [["a"], ["b"]], [["a", "b"], ["b", "c"]],
      [["a"], ["b"], ["c"]], [["a", "b"], ["b", "c"], ["b", "d"]], [["x"]],
    ]) {
      for (let draws = 1; draws <= physical.length; draws++) {
        let hits = 0, total = 0;
        for (let mask = 0; mask < 1 << physical.length; mask++) {
          const hand = physical.filter((_, i) => mask & (1 << i));
          if (hand.length !== draws) continue;
          total++;
          if (groups.every(group => group.some(id => hand.includes(id)))) hits++;
        }
        expect(groupAccessProbability(entries, groups, draws)).toBeCloseTo(hits / total, 12);
      }
    }
  });

  it("counts copies with diminishing gains, refreshes in-place changes and excludes sideboards", () => {
    const list = [entry(gain, 1), entry(amount)];
    const odds = [1, 2, 3, 4].map(n => {
      list[0].quantity = n;
      const route = directedPackageAccess(amount, list);
      expect(route.access).toBeCloseTo(groupAccessProbability(list, [[gain.oracleId], [amount.oracleId]], 12, 60), 12);
      return route.access;
    });
    expect(odds[3]).toBeGreaterThan(odds[0]);
    expect(odds[3] - odds[2]).toBeLessThan(odds[1] - odds[0]);
    list[0].board = "side";
    expect(directedPackageAccess(amount, list).access).toBe(0);
  });

  it("distinguishes an alternative from another printing, clause, or self-link", () => {
    const four = directedPackageAccess(amount, [entry(gain)]);
    const prints = [entry(gain, 2), entry({ ...gain, id: "alt" }, 2)];
    expect(directedPackageAccess(amount, prints)).toEqual(four);
    const alternatives = directedPackageAccess(amount, [entry(gain, 2), entry({ ...gain, oracleId: "other" }, 2)]);
    expect(alternatives.access).toBe(four.access);
    expect(alternatives.partners).toBe(2);
    expect(alternatives.support).toBeGreaterThan(four.support);
    expect(directedPackageAccess(amount, [entry({ ...gain, oracleText: "You gain 3 life. You gain 3 life." })])).toEqual(four);
    expect(directedPackageAccess(amount, [entry({ ...gain, oracleId: amount.oracleId })]).access).toBe(0);
  });

  it("separates exact access from sequencing, cost and payoff basis", () => {
    const cheap = directedPackageAccess(amount, [entry(gain)]);
    const slow = directedPackageAccess({ ...amount, cmc: 7 }, [entry(gain)]);
    expect(slow.access).toBe(cheap.access);
    expect(slow.effectiveAccess).toBeLessThan(cheap.effectiveAccess);
    expect(slow.support).toBeLessThan(directedPackageAccess(amount, [entry({ ...gain, cmc: 7 })]).support);
    const small = entry({ ...gain, oracleText: "You gain 1 life." });
    expect(directedPackageAccess(amount, [small]).support).toBeLessThan(cheap.support);
    expect(directedPackageAccess(count, [small]).support).toBe(directedPackageAccess(count, [entry(gain)]).support);
  });
});

describe("directed package scoring", () => {
  it("requires a distinct live starter, not merely a matching output clause", () => {
    const trigger = card({ name: "Body", typeLine: "Creature", power: "1" });
    const relay = card({ name: "Relay", typeLine: "Enchantment", oracleText: "Whenever a creature you control enters, you gain 2 life." });
    const list = [entry(trigger), entry(relay), entry(amount)];
    expect(directedPackageAccess(amount, list.slice(1)).kind).toBe("none");
    const live = directedPackageAccess(amount, list);
    expect(live.kind).toBe("activated");
    expect(live.access).toBeCloseTo(groupAccessProbability(list, list.map(e => [e.card.oracleId]), 12, 60), 12);
    const detail = cardScoreDetail(amount, list, options, 2);
    expect(detail.compositionBonus).toBeGreaterThan(0);
    expect(detail.directionalContribution).toBe(0);
    expect(detail.synergyMultiplier).toBe(1);
  });

  it("does not bootstrap a circular dependency or award it a flat graph bonus", () => {
    const a = card({ name: "Drain", typeLine: "Enchantment", oracleText: "Whenever you gain life, each opponent loses 1 life." });
    const b = card({ name: "Return", typeLine: "Enchantment", oracleText: "Whenever an opponent loses life, you gain 1 life." });
    const list = [entry(a), entry(b), entry(amount)];
    expect(directedPackageAccess(amount, list).kind).toBe("none");
    expect(directedPackageAccess(amount, [...list, entry(card({ name: "Kick", oracleText: "Each opponent loses 2 life." }))]).kind).toBe("activated");
    const opts: GenerateOptions = { ...options, comboSynergyContext: { verifiedCombos: [], chains: [{
      axes: ["lifegain"], kind: "linear", oracleIds: list.map(e => e.card.oracleId),
      cardNames: list.map(e => e.card.name), chainScore: 7, explanation: "Unsupported path",
    }] } };
    expect(deckComboBonus(list, opts)).toBe(0);
    expect(cardScoreDetail(amount, list, opts, 2).comboContribution).toBe(0);
    expect(deckComboBonus(list, { ...opts, quantitySynergy: false })).toBeGreaterThan(0);
  });

  it("does not count an amount doubler as a source or more trigger events", () => {
    const amp = card({ name: "Scale", typeLine: "Enchantment", oracleText: "If you would gain life, you gain twice that much life instead." });
    expect(directedPackageAccess(amp, [entry(amount)]).kind).toBe("none");
    expect(directedPackageAccess(amount, [entry(amp)]).kind).toBe("none");
    expect(directedPackageAccess(amp, [entry(gain), entry(count)]).kind).toBe("none");
    expect(directedPackageAccess(amp, [entry(gain), entry(amount)]).kind).toBe("amplifier");
  });

  it("checks trigger eligibility across axes and supports self-ETB triggers", () => {
    const amp = card({ name: "Echo", typeLine: "Creature", oracleText: "If a triggered ability of a creature you control with power 2 or less triggers, that ability triggers an additional time." });
    const target = { ...amount, typeLine: "Creature", power: "2" };
    expect(directedPackageAccess(amp, [entry(target)]).kind).toBe("none");
    expect(directedPackageAccess(amp, [entry(gain), entry({ ...target, power: "3" })]).kind).toBe("none");
    expect(directedPackageAccess(amp, [entry(gain), entry(target)]).kind).toBe("amplifier");
    expect(directedPackageAccess(amp, [entry({ ...target, oracleText: "When this creature enters, draw a card." })]).kind).toBe("amplifier");
  });

  it("enables quantitative weights by default and supports an explicit ablation", () => {
    const score = (n: number, opts: GenerateOptions) => cardScoreDetail(amount, [entry(gain, n)], opts, 2).directionalContribution;
    expect(score(4, options)).toBeGreaterThan(score(1, options));
    expect(score(4, options)).toBe(score(4, { ...options, quantitySynergy: true }));
    const off = { ...options, quantitySynergy: false };
    expect(score(4, off)).toBe(score(1, off));
  });

  it("bounds repeated ranking on a dense singleton deck without expanding copy combinations", () => {
    const list = Array.from({ length: 59 }, (_, i) => entry({ ...gain, oracleId: String(i) }, 1));
    const route = directedPackageAccess(amount, list);
    expect(route.access).toBeCloseTo(12 / 60, 12);
    expect(route.partners).toBe(59);
    expect(route.support).toBeLessThanOrEqual(1);
    for (let i = 0; i < 64; i++) expect(directedPackageAccess(amount, list)).toEqual(route);
  });
});
