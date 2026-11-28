import { describe, expect, it } from "vitest";
import { buildSideboardPlan, profileForMacro, profileFromList, rateSideboardCard, scoreCardVs } from "../sideboardPlan";
import type { DeckEntry } from "../legality";
import type { CardRecord } from "../types";

let n = 0;
function card(name: string, cmc: number, typeLine: string, oracleText = ""): CardRecord {
  n++;
  return {
    id: `id${n}`, oracleId: `o-${name}`, name, lang: "en", layout: "normal", cardFacesJson: null, manaCost: `{${cmc}}`,
    colorsJson: "[]", colorIdentityJson: "[]", typeLine, oracleText, keywordsJson: "[]", power: "2", toughness: "2", loyalty: null,
    producedManaJson: "[]", legalityStandard: "legal", legalityFuture: null, bannedInStandard: 0, setCode: "tst", setName: "Test",
    setType: "expansion", collectorNumber: "1", rarity: "common", imageNormal: null, priceUsd: null, priceUsdFoil: null, priceEur: null,
    edhrecRank: null, gameChanger: 0, flavorText: null, artist: null, searchText: "", importedAt: "2026-01-01",
  } as CardRecord;
}
const e = (c: CardRecord, quantity: number, board: "main" | "side" = "main"): DeckEntry => ({ card: c, quantity, board });

const wipe = card("Sweep", 4, "Sorcery", "Destroy all creatures.");
const shock = card("Zap", 1, "Instant", "Zap deals 2 damage to target creature.");
const counter = card("Negate It", 2, "Instant", "Counter target spell.");
const rip = card("Grave Ward", 1, "Artifact", "Exile all cards from all graveyards.");
const big = card("Big Dragon", 6, "Creature — Dragon", "Flying");
const bear = card("Bear", 2, "Creature — Bear");

describe("scoreCardVs", () => {
  it("rates sweepers high vs aggro and low vs control", () => {
    expect(scoreCardVs(wipe, profileForMacro("Aggro")).score).toBeGreaterThan(0);
    expect(scoreCardVs(wipe, profileForMacro("Control")).score).toBeLessThan(0);
  });
  it("rates counterspells up vs control and down vs aggro", () => {
    expect(scoreCardVs(counter, profileForMacro("Control")).score).toBeGreaterThan(0);
    expect(scoreCardVs(counter, profileForMacro("Aggro")).score).toBeLessThan(0);
  });
  it("only wants graveyard hate when the opponent uses the graveyard", () => {
    const reanimator = profileFromList("Reanimator", "Combo", [
      e(card("Raise", 2, "Sorcery", "Return target creature card from your graveyard to the battlefield."), 8),
      e(bear, 20),
    ]);
    expect(reanimator.graveyard).toBe(8);
    expect(scoreCardVs(rip, reanimator).score).toBeGreaterThan(0);
    expect(scoreCardVs(rip, profileForMacro("Aggro")).score).toBeLessThan(0);
  });
  it("explains every score", () => {
    expect(scoreCardVs(shock, profileForMacro("Aggro")).reasons.join(" ")).toMatch(/removal/);
  });
});

describe("buildSideboardPlan", () => {
  const main = [e(bear, 20), e(big, 4), e(counter, 4), e(card("Forest", 0, "Basic Land — Forest"), 24)];
  const side = [e(wipe, 2), e(shock, 3), e(rip, 2)];

  it("swaps 1-for-1 and only when the incoming card is clearly better", () => {
    const plan = buildSideboardPlan(profileForMacro("Aggro"), main, side);
    const ins = plan.bringIn.reduce((s, c) => s + c.quantity, 0);
    const outs = plan.takeOut.reduce((s, c) => s + c.quantity, 0);
    expect(ins).toBe(outs);
    expect(ins).toBeGreaterThan(0);
    expect(plan.bringIn.map((c) => c.name)).toContain("Sweep");
    expect(plan.bringIn.map((c) => c.name)).not.toContain("Grave Ward");
    expect(plan.takeOut.map((c) => c.name)).not.toContain("Forest");
    expect(plan.takeOut.map((c) => c.name)).toEqual(expect.arrayContaining(["Negate It"]));
  });

  it("never brings in more copies than the sideboard has", () => {
    const plan = buildSideboardPlan(profileForMacro("Aggro"), main, side);
    for (const c of plan.bringIn) expect(c.quantity).toBeLessThanOrEqual(side.find((s) => s.card.name === c.name)!.quantity);
  });

  it("says so when the deck has no sideboard", () => {
    const plan = buildSideboardPlan(profileForMacro("Control"), main, []);
    expect(plan.bringIn).toHaveLength(0);
    expect(plan.notes).toMatch(/no sideboard/i);
  });
});

describe("rateSideboardCard", () => {
  it("is non-negative and ranks the right answers per archetype", () => {
    expect(rateSideboardCard(wipe, "Aggro")).toBeGreaterThan(rateSideboardCard(counter, "Aggro"));
    expect(rateSideboardCard(counter, "Control")).toBeGreaterThan(rateSideboardCard(wipe, "Control"));
    expect(rateSideboardCard(wipe, "Control")).toBe(0);
  });
});
