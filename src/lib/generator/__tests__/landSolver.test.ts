import { describe, expect, it } from "vitest";
import { landFacts, manaBaseScore, solveLands } from "../landSolver";
import type { CardRecord, ManaColor } from "../../types";
import type { DeckEntry } from "../../legality";

const card = (name: string, typeLine: string, extra: Partial<CardRecord> = {}): CardRecord =>
  ({ id: name, oracleId: `${name}-o`, name, typeLine, cmc: 0, oracleText: "", manaCost: "", colorIdentityJson: "[]",
    legalitiesJson: JSON.stringify({ standard: "legal" }), ...extra } as unknown as CardRecord);
const land = (name: string, colors: string, oracleText: string, typeLine = "Land") =>
  card(name, typeLine, { oracleText, colorIdentityJson: JSON.stringify([...colors]), producedManaJson: JSON.stringify([...colors]) });
const spell = (name: string, manaCost: string, cmc: number, quantity: number): DeckEntry =>
  ({ card: card(name, "Instant", { manaCost, cmc }), quantity, board: "main" });

const plains = land("Plains", "W", "({T}: Add {W}.)", "Basic Land — Plains");
const swamp = land("Swamp", "B", "({T}: Add {B}.)", "Basic Land — Swamp");
const mountain = land("Mountain", "R", "({T}: Add {R}.)", "Basic Land — Mountain");
const tapland = land("Slow Gate", "WB", "This land enters tapped.\n{T}: Add {W} or {B}.");
const shock = land("Shock", "WB", "({T}: Add {W} or {B}.)\nAs this land enters, you may pay 2 life. If you don't, it enters tapped.", "Land — Plains Swamp");
const fast = land("Fast", "WB", "This land enters tapped unless you control two or fewer other lands.\n{T}: Add {W} or {B}.");
const verge = land("Verge", "WB", "{T}: Add {B}.\n{T}: Add {W}. Activate only if you control a Plains or a Swamp.");
const basics = { W: plains, B: swamp, R: mountain } as Partial<Record<ManaColor, CardRecord>>;
const pool = [plains, swamp, tapland, shock, fast, verge];
const qty = (out: DeckEntry[], name: string) => out.find((e) => e.card.name === name)?.quantity ?? 0;
const total = (out: DeckEntry[]) => out.reduce((n, e) => n + e.quantity, 0);

describe("land solver", () => {
  it("reads entry timing and conditional colours from text", () => {
    expect(landFacts(tapland).entry.kind).toBe("tapped");
    expect(landFacts(shock).entry.kind).toBe("life");
    expect(landFacts(fast).entry).toMatchObject({ kind: "early", until: 3 });
    expect(landFacts(verge).sources.W?.needsTypes).toEqual(["plains", "swamp"]);
    const indirect = land("Indirect", "WB", "{T}: Add {C}.\nWhen this land is turned face up, add two mana of any one color.\nOther Caves you control have \"{T}, Pay 1 life: Add one mana of any color.\"");
    expect(landFacts(indirect).sources.W?.weight).toBeLessThan(0.5);
    expect(landFacts(verge).sources.B?.needsTypes).toBeUndefined();
  });

  it("plays full sets of good duals and no taplands in an even two-colour deck", () => {
    const out = solveLands({ spells: [spell("a", "{W}", 1, 12), spell("b", "{B}{B}", 2, 12), spell("c", "{1}{W}{B}", 3, 12)], fixed: [], allCards: pool, colors: ["W", "B"], basics, count: 24, format: "standard" });
    expect(total(out)).toBe(24);
    expect(qty(out, "Shock")).toBe(4);
    expect(qty(out, "Fast")).toBe(4);
    expect(qty(out, "Slow Gate")).toBe(0);
  });

  it("weights basics toward the colour the early spells need", () => {
    const out = solveLands({ spells: [spell("a", "{W}{W}", 2, 30), spell("b", "{3}{B}", 4, 4)], fixed: [], allCards: pool, colors: ["W", "B"], basics, count: 24, format: "standard" });
    expect(qty(out, "Plains")).toBeGreaterThan(qty(out, "Swamp"));
  });

  it("keeps fixed lands, respects copy limits and never goes off-colour", () => {
    const fixed: DeckEntry[] = [{ card: shock, quantity: 3, board: "main" }];
    const out = solveLands({ spells: [spell("a", "{W}{B}", 2, 36)], fixed, allCards: [...pool, land("Off", "WR", "{T}: Add {W} or {R}.")], colors: ["W", "B"], basics, count: 21, format: "standard" });
    expect(qty(out, "Shock")).toBeLessThanOrEqual(1);
    expect(qty(out, "Off")).toBe(0);
    expect(total(out)).toBe(21);
  });

  it("scores an on-colour untapped base above a tapped one", () => {
    const spells = [spell("a", "{W}{B}", 2, 36)];
    const withLand = (c: CardRecord) => manaBaseScore([...spells, { card: c, quantity: 24, board: "main" }]);
    expect(withLand(shock)).toBeGreaterThan(withLand(tapland));
  });

  it("is deterministic regardless of card order", () => {
    const run = (allCards: CardRecord[]) => solveLands({ spells: [spell("a", "{W}{B}", 2, 36)], fixed: [], allCards, colors: ["W", "B"], basics, count: 24, format: "standard" }).map((e) => [e.card.name, e.quantity]);
    expect(run(pool)).toEqual(run([...pool].reverse()));
  });
});
