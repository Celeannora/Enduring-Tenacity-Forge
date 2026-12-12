import { describe, expect, it } from "vitest";
import type { CardRecord } from "../../types";
import type { DeckEntry } from "../../legality";
import type { GenerateOptions } from "../types";
import type { VerifiedCombo } from "../comboLookup";
import { completeAnchoredComboPackages } from "../generator";

function makeCard(name: string, oracleId = `${name}-oracle`): CardRecord {
  return {
    id: name, oracleId, name,
    lang: "en", layout: "normal", cardFacesJson: null,
    manaCost: "{1}{B}", cmc: 2, colorsJson: "[\"B\"]", colorIdentityJson: "[\"B\"]",
    typeLine: "Creature — Test", oracleText: "Whenever you gain life, target opponent loses that much life.",
    keywordsJson: "[]", power: "2", toughness: "2", loyalty: null, producedManaJson: "[]",
    legalityStandard: "legal", legalityFuture: null, bannedInStandard: 0,
    legalitiesJson: JSON.stringify({ standard: "legal" }),
    setCode: "TST", setName: "Test", setType: null, collectorNumber: null, rarity: "common",
    imageNormal: null, priceUsd: null, priceUsdFoil: null, priceEur: null, edhrecRank: null,
    gameChanger: 0, flavorText: null, artist: null, searchText: name, importedAt: "",
  };
}

function pkg(id: string, cards: CardRecord[], source: VerifiedCombo["source"] = "Oracle text"): VerifiedCombo {
  return {
    id,
    cardOracleIds: cards.map((card) => card.oracleId),
    cardNames: cards.map((card) => card.name),
    description: "test package",
    explanation: "test package",
    source,
    requiredQuantities: Object.fromEntries(cards.map((card) => [card.oracleId, 1])),
  };
}

function options(packages: VerifiedCombo[], pinned: CardRecord[]): GenerateOptions {
  return {
    engine: "offline",
    format: "standard",
    archetype: "Midrange",
    colors: ["B"],
    focusEntries: pinned.map((card) => ({ card, quantity: 1, board: "main" as const })),
    comboSynergyContext: { chains: [], verifiedCombos: packages },
  } as GenerateOptions;
}

describe("completeAnchoredComboPackages", () => {
  it("adds the missing partner for a package anchored to a pinned card", () => {
    const seed = makeCard("Seed Piece");
    const partner = makeCard("Partner Piece");
    const entries: DeckEntry[] = [{ card: seed, quantity: 1, board: "main" }];
    const used = new Set([seed.oracleId]);
    const reasoning: string[] = [];

    const added = completeAnchoredComboPackages(
      entries,
      [seed, partner],
      used,
      options([pkg("p1", [seed, partner])], [seed]),
      3.0,
      reasoning,
    );

    expect(added).toEqual([partner.oracleId]);
    expect(entries.map((entry) => entry.card.name)).toContain("Partner Piece");
    expect(used.has(partner.oracleId)).toBe(true);
    expect(reasoning.join(" ")).toContain("Partner Piece");
    expect(reasoning.join(" ")).toContain("Oracle text");
  });

  it("skips packages whose missing piece is not available in the pool", () => {
    const seed = makeCard("Seed Piece");
    const unavailable = makeCard("Unavailable Piece");
    const entries: DeckEntry[] = [{ card: seed, quantity: 1, board: "main" }];
    const reasoning: string[] = [];

    const added = completeAnchoredComboPackages(
      entries,
      [seed],
      new Set([seed.oracleId]),
      options([pkg("p1", [seed, unavailable])], [seed]),
      3.0,
      reasoning,
    );

    expect(added).toEqual([]);
    expect(entries).toHaveLength(1);
  });

  it("ignores packages that contain no pinned card", () => {
    const seed = makeCard("Seed Piece");
    const a = makeCard("A");
    const b = makeCard("B");
    const entries: DeckEntry[] = [{ card: seed, quantity: 1, board: "main" }];
    const reasoning: string[] = [];

    const added = completeAnchoredComboPackages(
      entries,
      [seed, a, b],
      new Set([seed.oracleId]),
      options([pkg("p1", [a, b])], [seed]),
      3.0,
      reasoning,
    );

    expect(added).toEqual([]);
    expect(entries).toHaveLength(1);
  });

  it("never duplicates a piece already in the deck", () => {
    const seed = makeCard("Seed Piece");
    const partner = makeCard("Partner Piece");
    const entries: DeckEntry[] = [
      { card: seed, quantity: 1, board: "main" },
      { card: partner, quantity: 1, board: "main" },
    ];
    const reasoning: string[] = [];

    const added = completeAnchoredComboPackages(
      entries,
      [seed, partner],
      new Set([seed.oracleId, partner.oracleId]),
      options([pkg("p1", [seed, partner])], [seed]),
      3.0,
      reasoning,
    );

    expect(added).toEqual([]);
    expect(entries).toHaveLength(2);
  });

  it("bounds how many cards a single seed can pull in", () => {
    const seed = makeCard("Seed Piece");
    const partners = Array.from({ length: 6 }, (_, i) => makeCard(`Partner ${i}`));
    const entries: DeckEntry[] = [{ card: seed, quantity: 1, board: "main" }];
    const packages = partners.map((partner, i) => pkg(`p${i}`, [seed, partner]));
    const reasoning: string[] = [];

    const added = completeAnchoredComboPackages(
      entries,
      [seed, ...partners],
      new Set([seed.oracleId]),
      options(packages, [seed]),
      3.0,
      reasoning,
    );

    expect(added).toHaveLength(4);
  });

  it("does nothing without a combo context", () => {
    const seed = makeCard("Seed Piece");
    const entries: DeckEntry[] = [{ card: seed, quantity: 1, board: "main" }];
    const base = { engine: "offline", format: "standard", archetype: "Midrange", colors: ["B"] } as GenerateOptions;
    const added = completeAnchoredComboPackages(entries, [seed], new Set([seed.oracleId]), base, 3.0, []);
    expect(added).toEqual([]);
  });
});
