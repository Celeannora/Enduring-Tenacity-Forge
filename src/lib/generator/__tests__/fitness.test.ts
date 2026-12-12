import { describe, expect, it } from "vitest";
import type { CardRecord } from "../../types";
import type { DeckEntry } from "../../legality";
import { goldfishMetrics } from "../goldfish";
import { deckFitness } from "../fitness";
import { deckProfile } from "../deckProfile";
import { pairing } from "../matchupModel";
import { resolveFieldDecks } from "../../meta/fieldDecks";

let n = 0;
function card(over: Partial<CardRecord>): CardRecord {
  n++;
  return { oracleId: `c${n}`, name: `Card ${n}`, typeLine: "Creature — Test", cmc: 2, manaCost: "{1}{W}", oracleText: "", power: "2", toughness: "2", producedManaJson: "[]", colorsJson: "[]", colorIdentityJson: "[]", ...over } as CardRecord;
}
const land = (color: string, over: Partial<CardRecord> = {}) => card({ typeLine: "Basic Land", cmc: 0, manaCost: null, power: null, toughness: null, producedManaJson: `["${color}"]`, name: `Land ${color}`, ...over });
const deck = (cards: Array<[CardRecord, number]>): DeckEntry[] => cards.map(([c, q]) => ({ card: c, quantity: q, board: "main" as const }));

describe("goldfish simulator", () => {
  const plains = land("W");
  const swamp = land("B");
  const bear = card({ name: "Bear", power: "3", toughness: "3", cmc: 2, manaCost: "{1}{W}" });
  const dud = card({ name: "Dud", power: "0", toughness: "1", cmc: 2, manaCost: "{1}{W}" });

  it("kills faster with more power", () => {
    const fast = goldfishMetrics(deck([[plains, 24], [bear, 36]]), { trials: 200 });
    const slow = goldfishMetrics(deck([[plains, 24], [dud, 36]]), { trials: 200 });
    expect(fast.meanKillTurn).toBeLessThan(slow.meanKillTurn);
    expect(fast.killByTurn7).toBeGreaterThan(slow.killByTurn7);
  });

  it("detects colour screw when lands cannot pay the colours", () => {
    const wrong = goldfishMetrics(deck([[swamp, 24], [bear, 36]]), { trials: 200 });
    const right = goldfishMetrics(deck([[plains, 24], [bear, 36]]), { trials: 200 });
    expect(wrong.colourScrewRate).toBeGreaterThan(right.colourScrewRate);
    expect(wrong.doNothingRate).toBeGreaterThan(right.doNothingRate);
  });

  it("is deterministic for a seed", () => {
    const a = goldfishMetrics(deck([[plains, 24], [bear, 36]]), { trials: 100, seed: 4 });
    const b = goldfishMetrics(deck([[plains, 24], [bear, 36]]), { trials: 100, seed: 4 });
    expect(a).toEqual(b);
  });
});

describe("fitness", () => {
  const plains = land("W");
  const bear = card({ name: "Bear", power: "3", toughness: "3" });
  it("falls when a deck is hopelessly short of lands", () => {
    const good = deckFitness(deck([[plains, 24], [bear, 36]]), { trials: 300 });
    const bad = deckFitness(deck([[plains, 8], [bear, 52]]), { trials: 300 });
    expect(bad.total).toBeLessThan(good.total);
  });
});

describe("matchup model", () => {
  const creature = card({ power: "3", toughness: "3" });
  const removal = card({ typeLine: "Instant", power: null, toughness: null, oracleText: "Destroy target creature." });
  const land1 = land("W");
  it("lets removal-heavy decks beat creature decks and is antisymmetric", () => {
    const creatures = deckProfile(deck([[land1, 22], [creature, 38]]));
    const answers = deckProfile(deck([[land1, 24], [removal, 20], [creature, 16]]));
    expect(pairing(answers, creatures)).toBeGreaterThan(0);
    expect(pairing(answers, creatures)).toBeCloseTo(-pairing(creatures, answers), 1);
  });
});

describe("field deck resolution", () => {
  it("drops archetypes that do not resolve", () => {
    const bear = card({ name: "Bear" });
    const out = resolveFieldDecks(
      [
        { id: "a", name: "A", metaShare: 0.5, main: [{ name: "Bear", qty: 4 }] },
        { id: "b", name: "B", metaShare: 0.5, main: [{ name: "Missing", qty: 4 }] },
      ],
      [bear],
    );
    expect(out.map((d) => d.id)).toEqual(["a"]);
  });
});
