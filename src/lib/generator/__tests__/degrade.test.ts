import { describe, expect, it } from "vitest";
import type { CardRecord } from "../../types";
import type { DeckEntry } from "../../legality";
import { degradations } from "../degrade";
import { deckFitness } from "../fitness";
import { goldfishMetrics } from "../goldfish";
import { hypergeometricCDF } from "../../hypergeometric";

let n = 0;
const card = (over: Partial<CardRecord>): CardRecord => {
  n++;
  return { oracleId: `d${n}`, id: `d${n}`, name: `Card ${n}`, typeLine: "Creature — Test", cmc: 2, manaCost: "{1}{W}", oracleText: "", power: "2", toughness: "2", producedManaJson: "[]", colorsJson: '["W"]', colorIdentityJson: '["W"]', ...over } as unknown as CardRecord;
};
const plains = card({ name: "Plains", typeLine: "Basic Land", cmc: 0, manaCost: null, power: null, toughness: null, producedManaJson: '["W"]', colorsJson: "[]" });
const bears = Array.from({ length: 7 }, (_, i) => card({ name: `Bear ${i}`, power: "3", toughness: "3", cmc: 2 + (i % 3), oracleText: "Vigilance" }));
const fillers = [1, 2].map((i) => card({ name: `Vanilla ${i}`, power: "1", toughness: "1" }));
const bolt = card({ name: "Bolt", typeLine: "Instant", power: null, toughness: null, cmc: 1, manaCost: "{W}", oracleText: "Destroy target creature." });
const bolt2 = card({ name: "Bolt2", typeLine: "Instant", power: null, toughness: null, cmc: 1, manaCost: "{W}", oracleText: "Destroy target creature." });
const deck = (): DeckEntry[] => [
  { card: plains, quantity: 24, board: "main" },
  ...bears.map((b) => ({ card: b, quantity: 4, board: "main" as const })),
  { card: bolt, quantity: 4, board: "main" },
  { card: bolt2, quantity: 4, board: "main" },
];
const size = (es: DeckEntry[]) => es.reduce((s, e) => s + e.quantity, 0);

describe("degradation ladder", () => {
  it("builds legal 60-card variants in several families", () => {
    const variants = degradations(deck(), [...fillers, ...bears]);
    expect(new Set(variants.map((v) => v.family)).size).toBeGreaterThanOrEqual(3);
    for (const v of variants) {
      expect(size(v.entries)).toBe(60);
      for (const e of v.entries) if (!e.card.typeLine.includes("Basic")) expect(e.quantity).toBeLessThanOrEqual(4);
    }
  });

  it("ranks the healthy deck above its land-count defects", () => {
    const base = deckFitness(deck(), { trials: 300, seed: 3 }).total;
    for (const v of degradations(deck(), fillers).filter((d) => d.family.includes("lands"))) {
      expect(deckFitness(v.entries, { trials: 300, seed: 3 }).total).toBeLessThan(base);
    }
  });
});

describe("goldfish land model against exact odds", () => {
  it("screw rate is no worse than the no-mulligan hypergeometric miss chance", () => {
    const three = card({ name: "Three", cmc: 3, manaCost: "{2}{W}" });
    const es: DeckEntry[] = [{ card: plains, quantity: 24, board: "main" }, { card: three, quantity: 36, board: "main" }];
    // 10 cards seen by turn 4 on the play; fewer than 3 lands is a stumble.
    const exact = 1 - hypergeometricCDF(60, 24, 10, 3);
    const sim = goldfishMetrics(es, { trials: 1500, seed: 5 }).screwRate;
    expect(sim).toBeLessThanOrEqual(exact + 0.03);
    expect(sim).toBeGreaterThan(exact * 0.3);
  });
});

describe("vanilla penalty", () => {
  it("counts spells with no rules text", async () => {
    const { vanillaCopies } = await import("../fitness");
    expect(vanillaCopies(deck())).toBe(0);
    expect(vanillaCopies([{ card: fillers[0], quantity: 3, board: "main" }])).toBe(3);
    expect(vanillaCopies([{ card: bolt, quantity: 4, board: "main" }])).toBe(0);
  });
});

describe("control donors waive self-loss penalty", () => {
  it("does not price a lose-the-game card as a flaw when the deck can donate it", async () => {
    const { cardScore } = await import("../weights");
    const pact = card({ name: "Pact", typeLine: "Enchantment", cmc: 4, manaCost: "{2}{B}{B}", oracleText: "At the beginning of your upkeep, you lose the game.", power: null, toughness: null });
    const donor = card({ name: "Donor", oracleText: "When this is turned face up, target opponent gains control of any number of target permanents you control." });
    const opts = { engine: "offline", format: "standard", archetype: "Control" } as never;
    const without = cardScore(pact, [{ card: pact, quantity: 1, board: "main" }], opts, 3);
    const withDonor = cardScore(pact, [{ card: pact, quantity: 1, board: "main" }, { card: donor, quantity: 4, board: "main" }], opts, 3);
    expect(withDonor).toBeGreaterThan(without + 30);
  });

  const pactText = "At the beginning of your upkeep, choose one that hasn't been chosen —\n• This enchantment deals 4 damage to any target and you gain 4 life.\n• Target opponent discards two cards.\n• Draw two cards.\n• You lose the game.";

  it.each([
    ["Iroh", "At the beginning of combat on your turn, you may have target opponent gain control of target permanent you control.", true],
    ["Harmless Offering", "Target opponent gains control of target permanent you control.", true],
    ["Stiltzkin", "{2}, {T}: Target opponent gains control of another target permanent you control. If they do, you draw a card.", true],
    ["Wishclaw Talisman", "Search your library for a card, put it into your hand, then shuffle. An opponent gains control of this artifact.", false],
  ])("waives the modal pact penalty only for real donors: %s", async (name, oracleText, donates) => {
    const { cardScore } = await import("../weights");
    const pact = card({ name: "Demonic Pact", typeLine: "Enchantment", cmc: 4, manaCost: "{2}{B}{B}", oracleText: pactText, power: null, toughness: null });
    const other = card({ name, oracleText });
    const inert = card({ name, oracleText: "" });
    const opts = { engine: "offline", format: "standard", archetype: "Control" } as never;
    const score = (c: typeof other) => cardScore(pact, [{ card: pact, quantity: 1, board: "main" }, { card: c, quantity: 4, board: "main" }], opts, 3);
    if (donates) expect(score(other)).toBeGreaterThan(score(inert) + 30);
    else expect(score(other)).toBeLessThan(score(inert) + 30);
  });

  it("tags a modal pact as something to donate, but not a modal card without the loss", async () => {
    const { buildSynergyProfile } = await import("../synergyModel");
    const pact = card({ name: "Demonic Pact", typeLine: "Enchantment", oracleText: pactText });
    const safe = card({ name: "Safe Pact", typeLine: "Enchantment", oracleText: pactText.replace("\n• You lose the game.", "") });
    expect(buildSynergyProfile(pact).payoffTags.has("donate")).toBe(true);
    expect(buildSynergyProfile(safe).payoffTags.has("donate")).toBe(false);
    const labeled = card({ name: "Labeled Pact", typeLine: "Enchantment", oracleText: pactText.replace("You lose the game.", "Abandon Ship — You lose the game.") });
    expect(buildSynergyProfile(labeled).payoffTags.has("donate")).toBe(true);
  });
});
