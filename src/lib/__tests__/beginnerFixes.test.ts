import { describe, expect, it } from "vitest";
import { axisLinks, buildSynergyProfile, typalRewardsOf, typalSuppliesOf } from "../generator/synergyModel";
import { detectArchetype } from "../archetype";
import { buildSideboardPlan, profileForMacro, profileFromList, scoreCardVs, MAX_SWAPS } from "../sideboardPlan";
import type { DeckEntry } from "../legality";
import type { CardRecord } from "../types";

let n = 0;
function card(name: string, cmc: number, typeLine: string, oracleText = ""): CardRecord {
  n++;
  return {
    id: `id${n}`, oracleId: `o-${name}`, name, lang: "en", layout: "normal", cardFacesJson: null, manaCost: `{${cmc}}`, cmc,
    colorsJson: "[]", colorIdentityJson: "[]", typeLine, oracleText, keywordsJson: "[]", power: "2", toughness: "2", loyalty: null,
    producedManaJson: "[]", legalityStandard: "legal", legalityFuture: null, bannedInStandard: 0, setCode: "tst", setName: "Test",
    setType: "expansion", collectorNumber: "1", rarity: "common", imageNormal: null, priceUsd: null, priceUsdFoil: null, priceEur: null,
    edhrecRank: null, gameChanger: 0, flavorText: null, artist: null, searchText: "", importedAt: "2026-01-01",
  } as unknown as CardRecord;
}
const e = (c: CardRecord, quantity: number, board: "main" | "side" = "main"): DeckEntry => ({ card: c, quantity, board });

describe("typal links need a shared creature type", () => {
  const angel = card("Angel Maker", 4, "Creature — Human Cleric", "When this creature enters, create a 4/4 white Angel creature token with flying.");
  const catLord = card("Cat Lord", 3, "Creature — Cat", "Other Cats you control get +1/+1.");
  const angelLord = card("Angel Lord", 5, "Creature — Angel", "Flying. Other Angels you control get +1/+1 and have lifelink.");
  const shifter = card("Shifter", 2, "Creature — Shapeshifter", "Changeling");
  const banner = card("Banner", 3, "Artifact", "As this enters, choose a creature type. Creatures you control of the chosen type get +1/+1.");

  it("reads supplied and rewarded types", () => {
    expect(typalSuppliesOf(angel).has("angel")).toBe(true);
    expect(typalSuppliesOf(angel).has("cat")).toBe(false);
    expect(typalSuppliesOf(shifter).has("*")).toBe(true);
    expect(typalRewardsOf(catLord).has("cat")).toBe(true);
    expect(typalRewardsOf(banner).has("*")).toBe(true);
  });

  it("an Angel does not feed a Cat lord, but feeds an Angel lord", () => {
    expect(axisLinks("typal", buildSynergyProfile(angel), buildSynergyProfile(catLord))).toBe(false);
    expect(axisLinks("typal", buildSynergyProfile(angel), buildSynergyProfile(angelLord))).toBe(true);
  });

  it("changelings and chosen-type payoffs link to anything", () => {
    expect(axisLinks("typal", buildSynergyProfile(shifter), buildSynergyProfile(catLord))).toBe(true);
    expect(axisLinks("typal", buildSynergyProfile(angel), buildSynergyProfile(banner))).toBe(true);
  });

  it("other axes are unaffected", () => {
    expect(axisLinks("lifegain", buildSynergyProfile(angel), buildSynergyProfile(catLord))).toBe(true);
  });
});

describe("partial decks are classified by shape", () => {
  it("a few big creatures read as Midrange, not Control", () => {
    const seeds = [e(card("Lyra", 5, "Legendary Creature — Angel", "Flying, first strike, lifelink"), 4), e(card("Hope", 3, "Legendary Creature — Human", "Lifelink"), 4)];
    const r = detectArchetype(seeds);
    expect(r.archetype).toBe("Midrange");
    expect(r.signals.some(s => /Partial deck/.test(s))).toBe(true);
  });
  it("a few cheap creatures read as Aggro", () => {
    expect(detectArchetype([e(card("Pup", 1, "Creature — Dog"), 4), e(card("Kit", 2, "Creature — Cat"), 4)]).archetype).toBe("Aggro");
  });
});

describe("sideboard guide fixes", () => {
  const rip = card("Grave Ward", 1, "Artifact", "Exile all cards from all graveyards.");
  const exileGy = card("Scoop", 1, "Instant", "Exile target card from a graveyard.");
  const uncounterable = card("Sure Thing", 3, "Sorcery", "This spell can't be countered. Draw two cards.");

  it("graveyard-only exile is not creature removal", () => {
    expect(scoreCardVs(exileGy, profileForMacro("Aggro")).score).toBeLessThanOrEqual(0);
    expect(scoreCardVs(rip, profileForMacro("Aggro")).score).toBeLessThanOrEqual(0);
  });

  it("can't-be-countered only matters against a deck with counterspells", () => {
    const counters = profileFromList("Blue", "Control", [e(card("No", 2, "Instant", "Counter target spell."), 8), e(card("Island", 0, "Basic Land — Island"), 24)]);
    const tapOut = profileFromList("Beats", "Control", [e(card("Bear", 2, "Creature — Bear"), 8), e(card("Forest", 0, "Basic Land — Forest"), 24)]);
    expect(counters.counterspells).toBe(8);
    expect(scoreCardVs(uncounterable, counters).score).toBeGreaterThan(scoreCardVs(uncounterable, tapOut).score);
  });

  it("caps swaps and never takes out protected cards", () => {
    const main = Array.from({ length: 15 }, (_, i) => e(card(`Spell ${i}`, 3, "Sorcery", "Draw a card."), 4));
    const side = Array.from({ length: 15 }, (_, i) => e(card(`Sweep ${i}`, 3, "Sorcery", "Destroy all creatures."), 1, "side"));
    const plan = buildSideboardPlan(profileForMacro("Aggro"), main, side, { protect: new Set(["o-Spell 0", "o-Spell 1"]) });
    const outs = plan.takeOut.reduce((s, c) => s + c.quantity, 0);
    expect(outs).toBeLessThanOrEqual(MAX_SWAPS);
    expect(plan.takeOut.some(c => c.oracleId === "o-Spell 0" || c.oracleId === "o-Spell 1")).toBe(false);
  });
});
