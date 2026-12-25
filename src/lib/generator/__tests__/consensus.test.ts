import { describe, expect, it } from "vitest";
import { buildConsensusDeck, consensusCards, type ReferenceCard } from "../consensus";

const spell = (name: string, quantity: number): ReferenceCard => ({ name, quantity, isLand: false });
const land = (name: string, quantity: number, unlimited = false): ReferenceCard => ({ name, quantity, isLand: true, unlimited });

const refA = [spell("Core", 4), spell("Payoff", 4), spell("Answer", 4), spell("Flex A", 4), ...Array.from({ length: 5 }, (_, i) => spell(`A${i}`, 4)), land("Basic", 20, true), land("Utility", 4)];
const refB = [spell("Core", 4), spell("Payoff", 3), spell("Answer", 4), spell("Flex B", 4), ...Array.from({ length: 5 }, (_, i) => spell(`A${i}`, 4)), spell("B5", 1), land("Basic", 22, true), land("Utility", 2)];

describe("reference consensus", () => {
  it("ranks shared cards above one-list cards", () => {
    const cards = consensusCards([refA, refB]);
    const core = cards.find((c) => c.name === "Core")!;
    const flex = cards.find((c) => c.name === "Flex A")!;
    expect(core.presence).toBe(1);
    expect(flex.presence).toBe(0.5);
    expect(core.weight).toBeGreaterThan(flex.weight);
  });

  it("builds a legal-size deck with the references' land count", () => {
    const deck = buildConsensusDeck([refA, refB]);
    const total = deck.reduce((s, c) => s + c.quantity, 0);
    const lands = deck.filter((c) => c.isLand).reduce((s, c) => s + c.quantity, 0);
    expect(total).toBe(60);
    expect(lands).toBe(24);
    expect(deck.find((c) => c.name === "Core")?.quantity).toBe(4);
    expect(deck.every((c) => c.isLand || c.quantity <= 4)).toBe(true);
    expect(deck.find((c) => c.name === "Utility")!.quantity).toBeLessThanOrEqual(4);
  });

  it("honours locked cards and the availability filter", () => {
    const deck = buildConsensusDeck([refA, refB], {
      locked: [{ name: "Build-around", quantity: 4 }],
      isAllowed: (n) => n !== "Answer",
    });
    expect(deck.find((c) => c.name === "Build-around")?.quantity).toBe(4);
    expect(deck.find((c) => c.name === "Answer")).toBeUndefined();
    expect(deck.reduce((s, c) => s + c.quantity, 0)).toBe(60);
  });
});
