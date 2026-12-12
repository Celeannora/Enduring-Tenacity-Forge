import { describe, expect, it } from "vitest";
import type { CardRecord } from "../../types";
import type { DeckEntry } from "../../legality";
import {
  batchEntries,
  parseSpellbookVariants,
  searchCombos,
  searchCombosForCards,
  toComboPackages,
  toVerifiedCombos,
} from "../comboSearch";

function makeCard(name: string, oracleText: string, oracleId = `${name}-oracle`): CardRecord {
  return {
    id: name, oracleId, name,
    lang: "en", layout: "normal", cardFacesJson: null,
    manaCost: "{1}", cmc: 1, colorsJson: "[]", colorIdentityJson: "[]",
    typeLine: "Creature — Test", oracleText, keywordsJson: "[]",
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

function variantResponse(variants: object[], shape: "jsonapi" | "plain" = "jsonapi"): unknown {
  return shape === "jsonapi"
    ? { count: null, next: null, previous: null, results: { included: variants } }
    : { count: variants.length, next: null, previous: null, results: variants };
}

function fullVariant(overrides: Record<string, unknown> = {}): object {
  return {
    id: "5755-6191",
    description: "Gain life. Repeat.",
    uses: [
      { card: { name: "Test Lifedrain Engine", oracleId: "tenacity-oracle" }, quantity: 1 },
      { card: { name: "Test Lifegain Engine", oracleId: "conqueror-oracle" }, quantity: 1 },
    ],
    produces: [{ feature: { name: "Infinite lifeloss" } }],
    legalities: { standard: true, commander: true, modern: true },
    ...overrides,
  };
}

function mockFetch(payload: unknown, ok = true): typeof fetch {
  return (async () => ({
    ok,
    status: ok ? 200 : 500,
    json: async () => payload,
  }) as Response) as unknown as typeof fetch;
}

const offlineFetch = (async () => {
  throw new Error("offline");
}) as unknown as typeof fetch;

function deckEntries(cards: CardRecord[], quantity = 1): DeckEntry[] {
  return cards.map((card) => ({ card, quantity, board: "main" as const }));
}

describe("parseSpellbookVariants", () => {
  it("reads both the JSON:API and plain result shapes", () => {
    expect(parseSpellbookVariants(variantResponse([fullVariant()]))).toHaveLength(1);
    expect(parseSpellbookVariants(variantResponse([fullVariant()], "plain"))).toHaveLength(1);
  });

  it("drops single-card entries and malformed records instead of throwing", () => {
    const single = fullVariant({
      uses: [{ card: { name: "Solo Card", oracleId: "solo" }, quantity: 1 }],
    });
    const payload = variantResponse([single, { id: 42 }, { uses: "nope" }, fullVariant()]);
    const parsed = parseSpellbookVariants(payload);
    expect(parsed.map((variant) => variant.id)).toEqual(["5755-6191"]);
  });

  it("returns an empty list for unusable payloads", () => {
    expect(parseSpellbookVariants(null)).toEqual([]);
    expect(parseSpellbookVariants({ results: 7 })).toEqual([]);
    expect(parseSpellbookVariants("string")).toEqual([]);
  });
});

describe("searchCombos verified path", () => {
  it("reports a complete two-card combo with per-piece counts", async () => {
    const tenacity = makeCard("Test Lifedrain Engine", GAIN_THEN_DRAIN, "tenacity-oracle");
    const conqueror = makeCard("Test Lifegain Engine", DRAIN_THEN_GAIN, "conqueror-oracle");
    const report = await searchCombos(deckEntries([tenacity, conqueror], 4), {
      allowNetwork: true,
      fetchImpl: mockFetch(variantResponse([fullVariant()])),
    });

    expect(report.status).toBe("verified");
    const [combo] = report.combos;
    expect(combo.confidence).toBe("verified");
    expect(combo.source).toBe("commander-spellbook");
    expect(combo.cardCount).toBe(2);
    expect(combo.complete).toBe(true);
    expect(combo.pieces.map((piece) => [piece.name, piece.required, piece.present])).toEqual([
      ["Test Lifedrain Engine", 1, 4],
      ["Test Lifegain Engine", 1, 4],
    ]);
    expect(combo.produces).toEqual(["Infinite lifeloss"]);
  });

  it("marks combos the deck cannot assemble as incomplete", async () => {
    const tenacity = makeCard("Test Lifedrain Engine", GAIN_THEN_DRAIN, "tenacity-oracle");
    const report = await searchCombos(deckEntries([tenacity], 4), {
      allowNetwork: true,
      fetchImpl: mockFetch(variantResponse([fullVariant()])),
    });
    const [combo] = report.combos;
    expect(combo.complete).toBe(false);
    expect(combo.missing).toEqual(["Test Lifegain Engine"]);
    expect(combo.pieces.find((piece) => piece.name === "Test Lifegain Engine")?.present).toBe(0);
  });

  it("filters out variants that are not legal in the requested format", async () => {
    const tenacity = makeCard("Test Lifedrain Engine", GAIN_THEN_DRAIN, "tenacity-oracle");
    const conqueror = makeCard("Test Lifegain Engine", DRAIN_THEN_GAIN, "conqueror-oracle");
    const report = await searchCombos(deckEntries([tenacity, conqueror]), {
      allowNetwork: true,
      fetchImpl: mockFetch(variantResponse([fullVariant({ legalities: { standard: false } })])),
      includeHeuristic: false,
    });
    expect(report.combos).toEqual([]);
  });
});

describe("searchCombos fallback behaviour", () => {
  it("falls back to heuristic detection when the network fails, without throwing", async () => {
    const tenacity = makeCard("Test Lifedrain Engine", GAIN_THEN_DRAIN);
    const conqueror = makeCard("Test Lifegain Engine", DRAIN_THEN_GAIN);
    const report = await searchCombos(deckEntries([tenacity, conqueror]), {
      allowNetwork: true,
      fetchImpl: offlineFetch,
    });

    expect(report.status).toBe("network-failed");
    expect(report.warnings).toHaveLength(1);
    expect(report.combos).toHaveLength(1);
    expect(report.combos[0].confidence).toBe("heuristic");
    expect(report.combos[0].cardCount).toBe(2);
  });

  it("does not duplicate a pair that the verified source already reported", async () => {
    const tenacity = makeCard("Test Lifedrain Engine", GAIN_THEN_DRAIN, "tenacity-oracle");
    const conqueror = makeCard("Test Lifegain Engine", DRAIN_THEN_GAIN, "conqueror-oracle");
    const report = await searchCombos(deckEntries([tenacity, conqueror]), {
      allowNetwork: true,
      fetchImpl: mockFetch(variantResponse([fullVariant()])),
    });
    expect(report.combos).toHaveLength(1);
    expect(report.combos[0].confidence).toBe("verified");
  });

  it("skips the network entirely when asked", async () => {
    const tenacity = makeCard("Test Lifedrain Engine", GAIN_THEN_DRAIN);
    const conqueror = makeCard("Test Lifegain Engine", DRAIN_THEN_GAIN);
    const report = await searchCombosForCards([tenacity, conqueror], { allowNetwork: false });
    expect(report.status).toBe("heuristic-only");
    expect(report.combos[0].source).toBe("heuristic");
  });
});

describe("heuristic loop detection", () => {
  it("requires both halves of the loop", async () => {
    const onlyDrain = makeCard("Drain Only", GAIN_THEN_DRAIN);
    const noTrigger = makeCard("Burn Only", "Target opponent loses 3 life.");
    const noDrain = makeCard("Gain Only", "Whenever you gain life, draw a card.");
    const report = await searchCombosForCards([onlyDrain, noTrigger, noDrain], { allowNetwork: false });
    expect(report.combos).toEqual([]);
  });

  it("does not treat a life-loss trigger as a life-loss effect", async () => {
    const conqueror = makeCard("Test Lifegain Engine", DRAIN_THEN_GAIN);
    const report = await searchCombosForCards([conqueror], { allowNetwork: false });
    expect(report.combos).toEqual([]);
  });

  it("detects the loop regardless of which card was indexed first", async () => {
    const tenacity = makeCard("Test Lifedrain Engine", GAIN_THEN_DRAIN);
    const conqueror = makeCard("Test Lifegain Engine", DRAIN_THEN_GAIN);
    const forward = await searchCombosForCards([tenacity, conqueror], { allowNetwork: false });
    const reverse = await searchCombosForCards([conqueror, tenacity], { allowNetwork: false });
    expect(forward.combos).toHaveLength(1);
    expect(reverse.combos).toHaveLength(1);
    expect(forward.combos[0].cardOracleIds.slice().sort()).toEqual(
      reverse.combos[0].cardOracleIds.slice().sort(),
    );
  });
});

describe("ranking and conversion", () => {
  it("ranks fewer-card combos ahead of larger ones", async () => {
    const a = makeCard("Test Lifedrain Engine", GAIN_THEN_DRAIN, "a");
    const b = makeCard("Test Lifegain Engine", DRAIN_THEN_GAIN, "b");
    const c = makeCard("Third Piece", "Whenever you gain life, draw a card.", "c");
    const threeCard = fullVariant({
      id: "three-card",
      uses: [
        { card: { name: "Test Lifedrain Engine", oracleId: "a" }, quantity: 1 },
        { card: { name: "Test Lifegain Engine", oracleId: "b" }, quantity: 1 },
        { card: { name: "Third Piece", oracleId: "c" }, quantity: 1 },
      ],
    });
    const report = await searchCombos(deckEntries([a, b, c]), {
      allowNetwork: true,
      fetchImpl: mockFetch(variantResponse([threeCard, fullVariant()])),
      includeHeuristic: false,
    });
    expect(report.combos.map((combo) => combo.cardCount)).toEqual([2, 3]);
  });

  it("converts verified results into the generator's combo context shape", async () => {
    const tenacity = makeCard("Test Lifedrain Engine", GAIN_THEN_DRAIN, "tenacity-oracle");
    const conqueror = makeCard("Test Lifegain Engine", DRAIN_THEN_GAIN, "conqueror-oracle");
    const report = await searchCombos(deckEntries([tenacity, conqueror]), {
      allowNetwork: true,
      fetchImpl: mockFetch(variantResponse([fullVariant()])),
    });
    const verified = toVerifiedCombos(report.combos);
    expect(verified).toHaveLength(1);
    expect(verified[0].source).toBe("Commander Spellbook");
    expect(verified[0].requiredQuantities).toEqual({ "tenacity-oracle": 1, "conqueror-oracle": 1 });
    expect(verified[0].cardNames).toEqual(["Test Lifedrain Engine", "Test Lifegain Engine"]);
  });

  it("never promotes heuristic matches into the verified context", async () => {
    const tenacity = makeCard("Test Lifedrain Engine", GAIN_THEN_DRAIN);
    const conqueror = makeCard("Test Lifegain Engine", DRAIN_THEN_GAIN);
    const report = await searchCombosForCards([tenacity, conqueror], { allowNetwork: false });
    expect(report.combos).toHaveLength(1);
    expect(toVerifiedCombos(report.combos)).toEqual([]);
  });
});

describe("offline-first behaviour", () => {
  it("does not touch the network unless explicitly asked", async () => {
    let calls = 0;
    const tenacity = makeCard("Test Lifedrain Engine", GAIN_THEN_DRAIN);
    const conqueror = makeCard("Test Lifegain Engine", DRAIN_THEN_GAIN);
    const report = await searchCombosForCards([tenacity, conqueror], {
      fetchImpl: (async () => {
        calls += 1;
        throw new Error("should not be called");
      }) as unknown as typeof fetch,
    });
    expect(calls).toBe(0);
    expect(report.status).toBe("heuristic-only");
    expect(report.combos).toHaveLength(1);
    expect(report.combos[0].confidence).toBe("heuristic");
  });

  it("labels locally detected packages by provenance without claiming curation", async () => {
    const tenacity = makeCard("Test Lifedrain Engine", GAIN_THEN_DRAIN);
    const conqueror = makeCard("Test Lifegain Engine", DRAIN_THEN_GAIN);
    const report = await searchCombosForCards([tenacity, conqueror], { allowNetwork: false });
    const packages = toComboPackages(report.combos);
    expect(packages).toHaveLength(1);
    expect(packages[0].source).toBe("Oracle text");
    // The curated-only helper must not promote a detected loop.
    expect(toVerifiedCombos(report.combos)).toEqual([]);
  });

  it("drops packages whose pieces never resolved to an Oracle identity", async () => {
    const report = await searchCombosForCards([], { allowNetwork: false });
    expect(toComboPackages(report.combos)).toEqual([]);
  });
});

describe("request batching", () => {
  it("keeps every request within the server limit and repeats anchors", () => {
    const cards = Array.from({ length: 1300 }, (_, i) => makeCard(`Card ${i}`, "", `id-${i}`));
    const entries = deckEntries(cards);
    const anchor = entries[0];
    const batches = batchEntries(entries, new Set([anchor.card.oracleId]));

    expect(batches.length).toBeGreaterThan(1);
    for (const batch of batches) {
      expect(batch.length).toBeLessThanOrEqual(600);
      expect(batch[0].card.oracleId).toBe(anchor.card.oracleId);
    }
    const covered = new Set(batches.flat().map((entry) => entry.card.oracleId));
    expect(covered.size).toBe(cards.length);
  });

  it("sends a single request when the set already fits", () => {
    const entries = deckEntries([makeCard("A", ""), makeCard("B", "")]);
    expect(batchEntries(entries, new Set())).toHaveLength(1);
  });
});
