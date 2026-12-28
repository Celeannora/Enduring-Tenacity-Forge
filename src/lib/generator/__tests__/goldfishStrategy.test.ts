import { describe, expect, it } from "vitest";
import type { DeckEntry } from "../../legality";
import type { CardRecord } from "../../types";
import { deckFitness } from "../fitness";
import { goldfishMetrics } from "../goldfish";
import { goldfishMetrics as frozenMetrics } from "../goldfishLegacy";
import { raceEffects, RaceEvents } from "../goldfishEvents";
import { combatLine, payment } from "../goldfishLines";

let serial = 0;
function card(text: string, typeLine = "Sorcery", over: Partial<CardRecord> = {}): CardRecord {
  const id = "fixture-" + ++serial;
  return { oracleId: id, name: id, typeLine, cmc: 1, manaCost: "{U}", oracleText: text,
    power: "0", toughness: "3", producedManaJson: "[]", colorsJson: '["U"]', colorIdentityJson: '["U"]', ...over } as CardRecord;
}
const land = card("", "Basic Land", { cmc: 0, manaCost: null, producedManaJson: '["U"]' });
const deck = (...spells: CardRecord[]): DeckEntry[] => [
  { card: land, board: "main", quantity: 24 },
  ...spells.map((c) => ({ card: c, board: "main" as const, quantity: 36 / spells.length })),
];
const opts = { trials: 60, seed: 314, strategyScoring: true };

it("preserves the frozen evaluator by default and requires explicit opt-in", () => {
  const entries = deck(card("You gain 20 life."));
  const settings = { trials: opts.trials, seed: opts.seed, archetype: "Control" };
  const expected = frozenMetrics(entries, settings);
  const baseline = deckFitness(entries, settings);
  expect(goldfishMetrics(entries, settings)).toEqual(expected);
  expect(baseline.goldfish).toEqual(expected);
  expect(deckFitness(entries, { ...settings, strategyScoring: false })).toEqual(baseline);
  expect(deckFitness(entries, opts).goldfish.raceWinRate).toBeLessThan(expected.raceWinRate);
});

describe("reference race: actual terminals and legal resources", () => {
  it("separates a nonlethal stall from a win", () => {
    const g = goldfishMetrics(deck(card("You gain 20 life.")), opts);
    expect(g.survivalRate).toBeGreaterThan(0.9);
    expect(g.raceWinRate).toBe(0);
    expect(g.meanKillTurn).toBe(11);
    expect(g.stabilizationRate).toBe(0);
  });

  it("counts only counters with the right target and available colours", () => {
    const c = card("Counter target creature spell.", "Instant");
    const off = card(c.oracleText!, "Instant", { manaCost: "{W}" });
    const dead = card("Counter target noncreature spell.", "Instant");
    const good = goldfishMetrics(deck(c), opts);
    expect(good.interactionRate).toBeGreaterThan(0.9);
    expect(good.stabilizationRate).toBeGreaterThan(0.8);
    expect(good.raceWinRate).toBe(0);
    expect(goldfishMetrics(deck(off), opts).interactionRate).toBe(0);
    expect(goldfishMetrics(deck(dead), opts).interactionRate).toBe(0);
  });

  it("does not pay twice with the same coloured land", () => {
    const source = { name: "source", isLand: true, cmc: 0, manaCost: null };
    const blue = { mv: 1, generic: 0, pips: [["U" as const]] };
    expect(payment([{ ...source, producesColors: ["U"] }, { ...source, producesColors: ["W"] }], blue, [blue])).toBeUndefined();
    expect(payment([{ ...source, producesColors: ["U"] }, { ...source, producesColors: ["U"] }], blue, [blue])?.mv).toBe(2);
  });

  it("distinguishes access from simultaneous, paid deployment", () => {
    const a = card("", "Enchantment"), b = card("", "Artifact");
    const plan = { hubIds: [a.oracleId], partnerIds: [b.oracleId], starterIds: [], requireStarter: false, events: [] };
    const paid = goldfishMetrics(deck(a, b), { ...opts, plan });
    const blocked = goldfishMetrics(deck(a, { ...b, manaCost: "{W}" }), { ...opts, plan });
    expect(paid.planByTurn6).toBeGreaterThan(0.9);
    expect(blocked.planSeenByTurn6).toBeGreaterThan(0.9);
    expect(blocked.planByTurn6).toBe(0);
    expect(goldfishMetrics(deck(a, b), { ...opts, plan: { ...plan, requireStarter: true } }).planByTurn6).toBe(0);
    expect(paid.raceWinRate).toBe(0);
  });

  it("holds a blocker against lethal unless attacking wins now", () => {
    const a = { power: 3, toughness: 3, evasive: false, vigilance: false };
    expect(combatLine([a], 0, [4], 3, 10, 0, false)).toEqual([]);
    expect(combatLine([a], 0, [4], 3, 1, 0, false)).toEqual([a]);
  });

  it("rewards ramp only if it actually deploys a payoff ahead of curve", () => {
    const mana = card("{T}: Add {U}.", "Creature", { producedManaJson: '["U"]' });
    const high = card("", "Creature", { manaCost: "{4}{U}", cmc: 5, power: "5" });
    expect(goldfishMetrics(deck(mana), opts).acceleratedRate).toBe(0);
    expect(goldfishMetrics(deck(high), opts).acceleratedRate).toBe(0);
    expect(goldfishMetrics(deck(mana, high), opts).acceleratedRate).toBeGreaterThan(0);
  });

  it("triggers spell damage from live sources, not creatures or the source itself", () => {
    const watcher = card("Whenever you cast an instant or sorcery spell, this creature deals 5 damage to each opponent.", "Creature");
    expect(goldfishMetrics(deck(watcher, card("", "Creature")), opts).raceWinRate).toBe(0);
    expect(goldfishMetrics(deck(watcher, card("You gain 1 life.")), opts).raceWinRate).toBeGreaterThan(0);
  });
});

describe("event timing and recipients", () => {
  it("checks the actual failed draw and never scores self-mill as opposing depletion", () => {
    const race = new RaceEvents();
    race.mill(52);
    expect(race.opponentDrawFailed()).toBe(false);
    expect(race.remaining).toBe(0);
    expect(race.opponentDrawFailed()).toBe(true);
    const opponent = goldfishMetrics(deck(card("Target opponent mills 53 cards.")), opts);
    const self = goldfishMetrics(deck(card("Mill 53 cards.")), opts);
    expect(opponent.deckingWinRate).toBeGreaterThan(0.9);
    expect(opponent.raceWinRate).toBe(opponent.deckingWinRate);
    expect(self.meanOpponentMilled).toBe(0);
    expect(self.raceWinRate).toBe(0);
    expect(self.survivalRate).toBe(0);
  });

  it("keeps repeated triggers, total gain this turn and current life distinct", () => {
    const board = [{ effects: raceEffects(card("Whenever you gain life, each opponent mills two cards.", "Enchantment")) }];
    const one = new RaceEvents(), four = new RaceEvents();
    one.gain(4, board);
    for (let i = 0; i < 4; i++) four.gain(1, board);
    expect(one.milled).toBe(2);
    expect(four.milled).toBe(8);
    expect(one.gainedThisTurn).toBe(four.gainedThisTurn);
    one.life -= 3;
    expect(one.gainedThisTurn).toBe(4);
    expect(one.life).toBe(21);
    const end = raceEffects(card("At the beginning of your end step, each opponent mills X cards, where X is the amount of life you gained this turn.", "Enchantment"));
    expect(end.endMill).toBe(1);
    expect(raceEffects(card("Target player mills cards equal to your life total.")).lifeMill).toBe(true);
  });

  it("only fires a controlled entry watcher for subsequent entrants", () => {
    const observer = card("Whenever another creature you control enters, you gain 1 life.", "Creature");
    const wrong = card("Whenever another creature an opponent controls enters, you gain 1 life.", "Creature");
    const own = goldfishMetrics(deck(observer), opts);
    const other = goldfishMetrics(deck(wrong), opts);
    expect(own.meanGainEvents).toBeGreaterThan(1);
    expect(other.meanGainEvents).toBe(0);
    expect(other.unsupportedOracleIds).toContain(wrong.oracleId);
  });

  it("counts separate token entries rather than treating two bodies as one", () => {
    const watch = card("Whenever another creature you control enters, you gain 1 life.", "Enchantment");
    const run = (n: string) => goldfishMetrics(deck(watch, card("Create " + n + " 0/1 blue Bird creature tokens.")), opts);
    expect(run("two").meanGainEvents).toBeGreaterThan(run("a").meanGainEvents!);
  });

  it("does not activate unpaid abilities or declare unknown alternate wins", () => {
    const costly = card("{9}, {T}: Target player mills 60 cards.", "Artifact");
    const result = goldfishMetrics(deck(costly), opts);
    expect(result.raceWinRate).toBe(0);
    expect(result.unsupportedOracleIds).toContain(costly.oracleId);
  });
});

it("ablates strategy credit without reinstating survival wins", () => {
  const entries = deck(card("Counter target spell.", "Instant"));
  const control = deckFitness(entries, { ...opts, archetype: "Control" });
  const baseline = deckFitness(entries, { ...opts, archetype: "Control", strategyTerms: false });
  expect(control.goldfish).toEqual(baseline.goldfish);
  expect(control.goldfish.raceWinRate).toBe(0);
  expect(control.total).toBeGreaterThan(baseline.total);
  expect(control.total - baseline.total).toBeCloseTo(control.strategyBonus!);
});
