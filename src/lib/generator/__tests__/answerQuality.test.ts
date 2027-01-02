import { describe, expect, it } from "vitest";
import type { MetaProfile } from "../interaction";
import { answerCost, answerQuality } from "../answerQuality";
import { upgradeInteraction } from "../generator";
import type { GenerateOptions } from "../types";
import type { CardRecord } from "../../types";

const card = (name: string, oracleText: string, cmc: number, typeLine = "Instant", extra: Partial<CardRecord> = {}): CardRecord =>
  ({ id: name, oracleId: `${name}-o`, name, oracleText, cmc, typeLine, ...extra } as unknown as CardRecord);

const profile: MetaProfile = { pressure: 0.8, protectedShare: 0.2, lowToughnessShare: 0.6, resolvedShare: 1 };

describe("true answer cost and reach", () => {
  const value = (text: string, cmc: number, type = "Instant", extra: Partial<CardRecord> = {}) =>
    answerQuality(card(`${text}|${cmc}`, text, cmc, type, extra));
  it("prefers one-mana removal to the same effect at two mana", () => {
    expect(value("Destroy target creature.", 1)).toBeGreaterThan(value("Destroy target creature.", 2));
  });
  it("counts activation, Spree and alternative costs as mana", () => {
    expect(answerCost(card("act", "Flash\n{7}, {T}, Sacrifice this artifact: Destroy target permanent.", 1, "Artifact")).cmc).toBe(8);
    expect(answerCost(card("spree", "Spree (Choose one or more additional costs.)\n+ {3}{W}{W} — Destroy all creatures.", 1)).cmc).toBe(6);
    expect(answerCost(card("alt", "As an additional cost to cast this spell, sacrifice a creature or pay {3}.\nDestroy target creature.", 2)).cmc).toBe(5);
  });
  it("discounts answers that cost a card, miss colours, or deal little damage", () => {
    const clean = value("Destroy target creature or planeswalker.", 1);
    expect(value("As an additional cost to cast this spell, sacrifice a creature.\nDestroy target creature or planeswalker.", 1)).toBeLessThan(clean * 0.7);
    expect(value("As an additional cost to cast this spell, discard a card or pay 3 life.\nDestroy target creature or planeswalker.", 1)).toBeLessThan(clean);
    expect(value("This deals 3 damage to any target and you gain 3 life.", 2)).toBeGreaterThan(value("This deals 3 damage to target creature or planeswalker.", 2));
    expect(value("Destroy target green or white creature.", 1)).toBeLessThan(clean * 0.5);
    expect(value("This deals 2 damage to any target.", 1)).toBeLessThan(value("This deals 4 damage to any target.", 1));
    expect(value("Destroy target creature with power 4 or greater.", 1)).toBeLessThan(clean * 0.6);
  });
});

describe("removal upgrade", () => {
  const options = { format: "standard", archetype: "Midrange", colors: ["W"], metaProfile: profile } as unknown as GenerateOptions;
  const white = (name: string, text: string, cmc: number, type = "Instant") => card(name, text, cmc, type,
    { manaCost: cmc > 1 ? `{${cmc - 1}}{W}` : "{W}", colorIdentityJson: '["W"]', colorsJson: '["W"]', legalitiesJson: '{"standard":"legal"}' } as Partial<CardRecord>);
  const slow = white("Slow", "Destroy target creature.", 4, "Sorcery");
  const quick = white("Quick", "Destroy target creature.", 1);
  it("swaps clunky removal for cheap removal without changing the count", () => {
    const entries = [{ card: slow, quantity: 3, board: "main" as const }];
    upgradeInteraction(entries, [quick], new Set(), options, 2.8);
    expect(entries.map((e) => [e.card.name, e.quantity])).toEqual([["Quick", 3]]);
  });
  it("does not churn between sound answers of the same cost", () => {
    const entries = [{ card: white("Helix", "This deals 3 damage to any target and you gain 3 life.", 2), quantity: 4, board: "main" as const }];
    upgradeInteraction(entries, [white("Kill", "Destroy target creature or planeswalker.", 2)], new Set(), options, 2.8);
    expect(entries.map((e) => [e.card.name, e.quantity])).toEqual([["Helix", 4]]);
  });
  it("keeps removal that can go at the player even when a cheaper kill spell exists", () => {
    const entries = [{ card: white("Helix", "This deals 3 damage to any target and you gain 3 life.", 2), quantity: 4, board: "main" as const }];
    upgradeInteraction(entries, [quick], new Set(), options, 2.8);
    expect(entries.map((e) => [e.card.name, e.quantity])).toEqual([["Helix", 4]]);
  });
  it("charges an answer for the land or body it hands the opponent", () => {
    const gift = white("Gift", "Destroy target creature. Its controller may search their library for a basic land card, put it onto the battlefield tapped, then shuffle.", 1);
    expect(answerQuality(gift)).toBeLessThan(answerQuality(quick));
    expect(answerQuality(gift)).toBeGreaterThan(answerQuality(slow));
  });
  it("leaves pinned removal alone", () => {
    const entries = [{ card: slow, quantity: 3, board: "main" as const }];
    upgradeInteraction(entries, [quick], new Set([slow.oracleId]), options, 2.8);
    expect(entries.map((e) => [e.card.name, e.quantity])).toEqual([["Slow", 3]]);
  });
});
