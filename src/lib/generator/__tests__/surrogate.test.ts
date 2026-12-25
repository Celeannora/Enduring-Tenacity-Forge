import { describe, expect, it } from "vitest";
import { surrogateMetrics } from "../surrogate";
import type { CardRecord } from "../../types";
import type { DeckEntry } from "../../legality";

const spell = (name: string, cmc: number, text = "", typeLine = "Creature — Test", cost?: string): CardRecord =>
  ({ id: name, oracleId: name, name, oracleText: text, cmc, typeLine, manaCost: cost ?? `{${Math.max(0, cmc - 1)}}{B}`, producedManaJson: "[]" } as unknown as CardRecord);
const land = (): CardRecord => ({ id: "L", oracleId: "L", name: "Swamp", oracleText: "", cmc: 0, typeLine: "Basic Land — Swamp", manaCost: null, producedManaJson: '["B"]' } as unknown as CardRecord);
const e = (card: CardRecord, quantity: number): DeckEntry => ({ card, quantity, board: "main" });

const kill = spell("Kill", 2, "Destroy target creature.", "Instant", "{1}{B}");
const lowCurve = [e(land(), 24), e(spell("One", 1, "", "Creature", "{B}"), 8), e(spell("Two", 2), 12), e(kill, 8), e(spell("Three", 3), 8)];
const topHeavy = [e(land(), 17), e(spell("Six", 6), 20), e(spell("Seven", 7), 20), e(spell("Five", 5), 3)];
const landLight = [e(land(), 10), e(spell("Two", 2), 30), e(kill, 20)];

describe("surrogate metrics", () => {
  it("is deterministic for a seed", () => {
    expect(surrogateMetrics(lowCurve, { seed: 7 })).toEqual(surrogateMetrics(lowCurve, { seed: 7 }));
  });
  it("separates a sound shell from top-heavy and land-light shells", () => {
    const good = surrogateMetrics(lowCurve, { seed: 3 });
    const heavy = surrogateMetrics(topHeavy, { seed: 3 });
    const light = surrogateMetrics(landLight, { seed: 3 });
    expect(good.playByTurn2).toBeGreaterThan(heavy.playByTurn2 + 0.3);
    expect(good.manaEfficiency).toBeGreaterThan(heavy.manaEfficiency);
    expect(good.stumbleRate).toBeLessThan(light.stumbleRate);
    expect(good.answerByTurn4).toBeGreaterThan(0.7);
  });
  it("sees more early answers when more answers are present", () => {
    const few = [e(land(), 24), e(spell("Two", 2), 32), e(kill, 4)];
    const many = [e(land(), 24), e(spell("Two", 2), 24), e(kill, 12)];
    expect(surrogateMetrics(many, { seed: 5 }).answerByTurn4).toBeGreaterThan(surrogateMetrics(few, { seed: 5 }).answerByTurn4 + 0.1);
  });
  it("is invariant to card names", () => {
    const renamed = lowCurve.map((x) => ({ ...x, card: { ...x.card, name: `ZZZ-${x.card.name}` } }));
    expect(surrogateMetrics(renamed, { seed: 9 })).toEqual(surrogateMetrics(lowCurve, { seed: 9 }));
  });
});
