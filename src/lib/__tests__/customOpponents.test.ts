import { beforeEach, describe, expect, it } from "vitest";
import { db } from "../db";
import type { CardRecord } from "../types";
import { decklistText, isCustomOpponent, opponentFromSavedDeck, opponentFromText, useCustomOpponents } from "../customOpponents";

const card = (name: string): CardRecord => ({
  id: name, oracleId: `o-${name}`, name, lang: "en", layout: "normal", cardFacesJson: null, manaCost: "{G}", cmc: 1,
  colorsJson: "[]", colorIdentityJson: "[]", typeLine: "Creature — Elf", oracleText: "", keywordsJson: "[]", power: "1", toughness: "1",
  loyalty: null, producedManaJson: "[]", legalityStandard: "legal", legalityFuture: null, bannedInStandard: 0, setCode: "TST", setName: "Test",
  setType: null, collectorNumber: null, rarity: null, imageNormal: null, priceUsd: null, priceUsdFoil: null, priceEur: null, edhrecRank: null,
  gameChanger: 0, flavorText: null, artist: null, searchText: name, importedAt: "",
}) as CardRecord;

describe("custom opponents", () => {
  beforeEach(async () => {
    await db.cards.clear();
    await db.cards.bulkPut([card("Llanowar Elves"), card("Forest"), card("Duress"), card("Delver of Secrets // Insectile Aberration")]);
    localStorage.clear();
    useCustomOpponents.setState({ opponents: [] });
  });

  it("reads a pasted list with a blank-line sideboard and fixes the spelling", async () => {
    const a = await opponentFromText("Elves", "24 forest\n32 Llanowar Elves\n4 Delver of Secrets\n\n3 Duress");
    expect(isCustomOpponent(a)).toBe(true);
    expect(a.metaShare).toBe(0);
    expect(a.main).toEqual([{ name: "Forest", qty: 24 }, { name: "Llanowar Elves", qty: 32 }, { name: "Delver of Secrets // Insectile Aberration", qty: 4 }]);
    expect(a.side).toEqual([{ name: "Duress", qty: 3 }]);
    expect(decklistText(a)).toContain("Sideboard\n3 Duress");
  });

  it("rejects short decks, unknown cards and unreadable lines", async () => {
    await expect(opponentFromText("X", "20 Forest")).rejects.toThrow(/at least 40/);
    await expect(opponentFromText("X", "36 Forest\n4 Not A Card")).rejects.toThrow(/Not A Card/);
    await expect(opponentFromText("X", "40 Forest\nhello there")).rejects.toThrow(/Could not read/);
    await expect(opponentFromText("", "40 Forest")).rejects.toThrow(/name/);
  });

  it("builds from a saved deck and persists added opponents", async () => {
    const a = await opponentFromSavedDeck({ id: "d", name: "Mine", updatedAt: 0, mainboard: { "o-Forest": 20, "o-Llanowar Elves": 40 }, sideboard: { "o-Duress": 2 }, wins: 0, losses: 0, draws: 0 });
    expect(a.main.reduce((n, c) => n + c.qty, 0)).toBe(60);
    useCustomOpponents.getState().add(a);
    expect(JSON.parse(localStorage.getItem("etf-custom-opponents-v1")!)).toHaveLength(1);
    useCustomOpponents.getState().remove(a.id);
    expect(useCustomOpponents.getState().opponents).toHaveLength(0);
  });
});
