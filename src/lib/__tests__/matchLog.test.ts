import { beforeEach, describe, expect, it } from "vitest";
import { db } from "../db";
import { deleteMatch, listMatches, logMatch, migrateLegacyBo3, summarize } from "../matchLog";

const deck = { id: "d1", name: "Test", wins: 0, losses: 0, draws: 0 } as unknown as Parameters<typeof db.savedDecks.put>[0];

beforeEach(async () => {
  await db.matchResults.clear();
  await db.savedDecks.clear();
  await db.meta.delete("bo3_matches");
  await db.savedDecks.put({ ...deck });
});

describe("matchLog", () => {
  it("updates the deck record on log and on delete", async () => {
    const a = await logMatch("d1", { opponent: "Azorius Control", result: "win" });
    await logMatch("d1", { opponent: "Azorius Control", result: "loss" });
    let saved = await db.savedDecks.get("d1");
    expect([saved!.wins, saved!.losses]).toEqual([1, 1]);
    await deleteMatch(a.id!);
    saved = await db.savedDecks.get("d1");
    expect([saved!.wins, saved!.losses]).toEqual([0, 1]);
  });

  it("derives the match result from games and summarises play/draw", async () => {
    const m = await logMatch("d1", {
      opponent: "Lifegain",
      games: [
        { game: 1, result: "loss", onPlay: true },
        { game: 2, result: "win", onPlay: false },
        { game: 3, result: "win", onPlay: true },
      ],
    });
    expect(m.result).toBe("win");
    const s = summarize(await listMatches("d1"));
    expect(s.onPlay).toEqual({ games: 2, wins: 1 });
    expect(s.onDraw).toEqual({ games: 1, wins: 1 });
  });

  it("migrates old best-of-3 records once", async () => {
    await db.meta.put({ key: "bo3_matches", value: JSON.stringify([
      { id: "x", deckId: "d1", opponentArchetype: "Aggro", date: "2026-01-01T00:00:00Z", games: [{ game: 1, result: "win", onPlay: true }], matchResult: "win" },
    ]) });
    expect(await migrateLegacyBo3()).toBe(1);
    expect(await migrateLegacyBo3()).toBe(0);
    expect(await listMatches("d1")).toHaveLength(1);
    expect((await db.savedDecks.get("d1"))!.wins).toBe(1);
  });
});
