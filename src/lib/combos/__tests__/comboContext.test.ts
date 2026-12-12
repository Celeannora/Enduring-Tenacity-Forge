import { describe, expect, it } from "vitest";
import type { CardRecord } from "../../types";
import type { GenerateOptions } from "../../generator/types";
import { buildComboSynergyContext, comboCandidateCards } from "../comboContext";

function makeCard(name: string, oracleText: string, oracleId = `${name}-oracle`, typeLine = "Creature — Test"): CardRecord {
  return {
    id: name, oracleId, name,
    lang: "en", layout: "normal", cardFacesJson: null,
    manaCost: "{1}", cmc: 1, colorsJson: "[\"B\"]", colorIdentityJson: "[\"B\"]",
    typeLine, oracleText, keywordsJson: "[]",
    power: "1", toughness: "1", loyalty: null, producedManaJson: "[]",
    legalityStandard: "legal", legalityFuture: null, bannedInStandard: 0,
    legalitiesJson: JSON.stringify({ standard: "legal" }),
    setCode: "TST", setName: "Test", setType: null, collectorNumber: null, rarity: "common",
    imageNormal: null, priceUsd: null, priceUsdFoil: null, priceEur: null, edhrecRank: null,
    gameChanger: 0, flavorText: null, artist: null, searchText: name, importedAt: "",
  };
}

const GAIN_THEN_DRAIN = "Whenever you gain life, target opponent loses that much life.";
const DRAIN_THEN_GAIN = "Whenever an opponent loses life, you gain that much life.";

function baseOptions(overrides: Partial<GenerateOptions> = {}): GenerateOptions {
  return {
    engine: "offline",
    format: "standard",
    archetype: "Midrange",
    colors: ["B"],
    ...overrides,
  } as GenerateOptions;
}

const throwingFetch = (async () => {
  throw new Error("network disabled");
}) as unknown as typeof fetch;

describe("comboCandidateCards", () => {
  it("includes pinned cards and excludes lands", () => {
    const seed = makeCard("Seed Card", GAIN_THEN_DRAIN);
    const land = makeCard("Some Land", "", "land-oracle", "Land — Swamp");
    const options = baseOptions({ seedEntries: [{ card: seed, quantity: 1, board: "main" }] });
    const candidates = comboCandidateCards(options, [seed, land]);
    const names = candidates.map((card) => card.name);
    expect(names).toContain("Seed Card");
    expect(names).not.toContain("Some Land");
  });

  it("deduplicates by Oracle identity", () => {
    const card = makeCard("Twin", GAIN_THEN_DRAIN);
    const options = baseOptions({ focusEntries: [{ card, quantity: 4, board: "main" }] });
    const candidates = comboCandidateCards(options, [card, { ...card }]);
    expect(candidates.filter((entry) => entry.oracleId === card.oracleId)).toHaveLength(1);
  });
});

describe("buildComboSynergyContext", () => {
  it("discovers packages offline without calling the network", async () => {
    const tenacity = makeCard("Test Lifedrain Engine", GAIN_THEN_DRAIN);
    const conqueror = makeCard("Test Lifegain Engine", DRAIN_THEN_GAIN);
    const options = baseOptions({ seedEntries: [{ card: tenacity, quantity: 1, board: "main" }] });

    const context = await buildComboSynergyContext(options, [tenacity, conqueror], {
      fetchImpl: throwingFetch,
    });

    expect(context.report?.status).toBe("heuristic-only");
    expect(context.verifiedCombos).toHaveLength(1);
    expect(context.verifiedCombos[0].source).toBe("Oracle text");
    expect(context.verifiedCombos[0].cardOracleIds.slice().sort()).toEqual(
      [tenacity.oracleId, conqueror.oracleId].sort(),
    );
  });

  it("respects a caller-supplied context and does not search", async () => {
    const tenacity = makeCard("Test Lifedrain Engine", GAIN_THEN_DRAIN);
    const supplied = [{
      id: "supplied",
      cardOracleIds: [tenacity.oracleId],
      cardNames: [tenacity.name],
      description: "supplied",
      explanation: "supplied",
      source: "Commander Spellbook" as const,
    }];
    const options = baseOptions({ comboSynergyContext: { chains: [], verifiedCombos: supplied } });
    let calls = 0;
    const context = await buildComboSynergyContext(options, [tenacity], {
      fetchImpl: (async () => {
        calls += 1;
        throw new Error("should not be called");
      }) as unknown as typeof fetch,
    });

    expect(calls).toBe(0);
    expect(context.report).toBeNull();
    expect(context.verifiedCombos).toBe(supplied);
  });

  it("returns an empty context when there is nothing to search", async () => {
    const context = await buildComboSynergyContext(baseOptions(), []);
    expect(context.verifiedCombos).toEqual([]);
    expect(context.candidateCount).toBe(0);
  });
});
