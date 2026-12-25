import { describe, expect, it } from "vitest";
import type { CardRecord } from "../../types";
import { answerCoverage, isCardFlow, isConditional, isManaSink, isNarrowAnswer, standaloneValue } from "../playability";

function card(over: Partial<CardRecord>): CardRecord {
  return { oracleId: over.name ?? "x", name: "x", typeLine: "Instant", cmc: 2, oracleText: "", power: null, toughness: null, ...over } as CardRecord;
}

describe("playability model", () => {
  it("treats a mana value cap as a narrow answer and unrestricted removal as broad", () => {
    const narrow = card({ oracleText: "Destroy target creature with mana value 2 or less." });
    const broad = card({ oracleText: "Destroy target creature, enchantment, or planeswalker." });
    expect(isNarrowAnswer(narrow)).toBe(true);
    expect(isNarrowAnswer(broad)).toBe(false);
    expect(answerCoverage(broad)).toBeGreaterThan(answerCoverage(narrow));
    expect(isNarrowAnswer(card({ oracleText: "Destroy target creature with mana value 4 or less." }))).toBe(false);
  });

  it("separates gated text from unconditional value", () => {
    const gated = card({ typeLine: "Creature", cmc: 2, power: "2", toughness: "2", oracleText: "If you gained 2 or more life this turn, draw a card." });
    const plain = card({ typeLine: "Creature", cmc: 2, power: "2", toughness: "2", oracleText: "Flying" });
    expect(isConditional(gated)).toBe(true);
    expect(isConditional(plain)).toBe(false);
    expect(standaloneValue(plain)).toBeGreaterThan(standaloneValue(gated));
  });

  it("detects card flow and mana sinks from text", () => {
    expect(isCardFlow(card({ oracleText: "When this enters, draw a card." }))).toBe(true);
    expect(isCardFlow(card({ oracleText: "Whenever you draw your second card each turn, gain 1 life." }))).toBe(false);
    expect(isManaSink(card({ typeLine: "Land", oracleText: "{T}: Add {B}.\n{3}{B}, {T}: Draw a card." }))).toBe(true);
    expect(isManaSink(card({ typeLine: "Land", oracleText: "{T}: Add {B}." }))).toBe(false);
  });
});
