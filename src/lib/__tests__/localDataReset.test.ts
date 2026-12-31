import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { db } from "../db";
import { clearLocalAppData } from "../localDataReset";
import type { CardRecord } from "../types";

describe("clearLocalAppData", () => {
  beforeEach(async () => {
    await db.delete();
    await db.open();
    localStorage.clear();
    sessionStorage.clear();
  });

  afterEach(async () => {
    await db.delete();
  });

  it("removes the app database and browser storage for a clean first run", async () => {
    await db.cards.put({ id: "card-1" } as CardRecord);
    await db.meta.put({ key: "cardCount", value: "1" });
    await db.savedDecks.put({
      id: "deck-1",
      name: "Keep Me?",
      format: "standard",
      updatedAt: 1,
      mainboard: {},
      sideboard: {},
      wins: 0,
      losses: 0,
      draws: 0,
    });
    await db.matchResults.add({
      deckId: "deck-1",
      opponent: "Test",
      result: "win",
      notes: "",
      playedAt: 1,
    });
    localStorage.setItem("etf-test-pref", "saved");
    sessionStorage.setItem("etf-session-pref", "saved");

    await clearLocalAppData();
    await db.open();

    expect(await db.cards.count()).toBe(0);
    expect(await db.meta.count()).toBe(0);
    expect(await db.savedDecks.count()).toBe(0);
    expect(await db.matchResults.count()).toBe(0);
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });
});
