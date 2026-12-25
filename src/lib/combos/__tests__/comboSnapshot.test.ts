import { describe, expect, it } from "vitest";
import type { CardRecord } from "../../types";
import type { DeckEntry } from "../../legality";
import { comboSnapshotMeta, snapshotVariantsForFormat } from "../comboSnapshot";
import { searchCombos } from "../comboSearch";

function makeCard(name: string, oracleText: string, oracleId: string): CardRecord {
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

// Real Oracle identities, so the bundled snapshot can match them.
const TENACITY_ID = "98e698ae-1a69-469c-9cfb-0e3fedeb71d4";
const CONQUEROR_ID = "fd505c02-c59e-476d-8e88-35da862ddc23";

const tenacity = makeCard("Enduring Tenacity", GAIN_THEN_DRAIN, TENACITY_ID);
const conqueror = makeCard("Bloodthirsty Conqueror", DRAIN_THEN_GAIN, CONQUEROR_ID);

const entries: DeckEntry[] = [tenacity, conqueror].map((card) => ({
  card,
  quantity: 1,
  board: "main" as const,
}));

const throwingFetch = (async () => {
  throw new Error("network disabled");
}) as unknown as typeof fetch;

describe("bundled combo snapshot", () => {
  it("ships provenance for the formats it covers", () => {
    const meta = comboSnapshotMeta("standard");
    expect(meta).not.toBeNull();
    expect(meta?.variantCount).toBeGreaterThan(100);
    expect(Number.isNaN(Date.parse(meta?.harvestedAt ?? ""))).toBe(false);
    expect(meta?.format).toBe("standard");
  });

  it("returns nothing for a format with no bundled data", () => {
    expect(comboSnapshotMeta("modern")).toBeNull();
    expect(snapshotVariantsForFormat("modern")).toEqual([]);
  });

  it("expands into the same shape the live API parser produces", () => {
    const variants = snapshotVariantsForFormat("standard");
    expect(variants.length).toBeGreaterThan(100);
    for (const variant of variants.slice(0, 50)) {
      expect(typeof variant.id).toBe("string");
      expect(variant.uses.length).toBeGreaterThanOrEqual(2);
      expect(variant.legalities.standard).toBe(true);
    }
  });

  it("stamps the snapshot's own format as the legal one", () => {
    const [first] = snapshotVariantsForFormat("standard");
    expect(first.legalities.standard).toBe(true);
    expect(first.legalities.modern).toBeUndefined();
  });

  it("caches expansion so repeated lookups hand back the same objects", () => {
    expect(snapshotVariantsForFormat("standard")).toBe(snapshotVariantsForFormat("standard"));
  });
});

describe("searchCombos over the bundled snapshot", () => {
  it("finds the curated pair with no network access at all", async () => {
    const report = await searchCombos(entries, { fetchImpl: throwingFetch });

    expect(report.status).toBe("verified");
    expect(report.warnings).toEqual([]);
    const pair = report.combos.find((combo) =>
      combo.cardOracleIds.includes(TENACITY_ID) && combo.cardOracleIds.includes(CONQUEROR_ID),
    );
    expect(pair).toBeDefined();
    expect(pair?.confidence).toBe("verified");
    expect(pair?.source).toBe("commander-spellbook");
    expect(pair?.cardCount).toBe(2);
    expect(pair?.complete).toBe(true);
    expect(pair?.description.length).toBeGreaterThan(0);
  });

  it("reports combos that pair a supplied card with one the deck lacks", async () => {
    const report = await searchCombos(
      [{ card: tenacity, quantity: 1, board: "main" }],
      { fetchImpl: throwingFetch },
    );
    const incomplete = report.combos.filter((combo) => !combo.complete);
    expect(incomplete.length).toBeGreaterThan(0);
    for (const combo of incomplete) {
      expect(combo.complete).toBe(false);
      expect(combo.missing.length).toBeGreaterThan(0);
      expect(combo.cardOracleIds).toContain(TENACITY_ID);
    }
  });

  it("ignores combos that share no card with the supplied set", async () => {
    const unrelated = makeCard("Unrelated Test Card", "Flying.", "unrelated-oracle");
    const report = await searchCombos([{ card: unrelated, quantity: 1, board: "main" }], {
      fetchImpl: throwingFetch,
    });
    for (const combo of report.combos) {
      expect(combo.pieces.some((piece) => piece.present > 0)).toBe(true);
    }
  });

  it("never reaches for the network when the snapshot can answer", async () => {
    let calls = 0;
    await searchCombos(entries, {
      fetchImpl: (async () => {
        calls += 1;
        throw new Error("should not be called");
      }) as unknown as typeof fetch,
    });
    expect(calls).toBe(0);
  });
});
