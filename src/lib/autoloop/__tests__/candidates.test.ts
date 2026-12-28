import { describe, expect, it, vi } from "vitest";
import { buildCandidates, pickCuts } from "../candidates";
import { db } from "../../db";
import { card } from "../../engine/__tests__/fixtures";
import { DEFAULT_TUNER_SETTINGS, reportFromRuns } from "../../feedback/deckFeedback";
import type { FeedbackReport, CardPerf } from "../../feedback/deckFeedback";
import type { DeckEntry } from "../../legality";

const perf = (id: string, impact: number | null, isLand = false): CardPerf => ({
  oracleId: id, name: id, copies: 4, isLand, cmc: 2, drawn: 10, samples: 10, cast: 8, castSamples: 8, inDeckGames: 20,
  winsWhenCast: 4, winRateCast: 0.5, impact, heldCastable: 0, tooExpensive: 0, strandedInLoss: 0, avgCastTurn: 3,
});
const report = (cards: CardPerf[]): FeedbackReport => ({ games: 20, gamesRaw: 20, runs: 1, baseline: 0.5, cards, lands: { games: 20, screw: 0, flood: 0, landCount: 24 }, partial: false });
const main = (ids: Record<string, number>): DeckEntry[] => Object.entries(ids).map(([id, quantity]) => ({ card: { oracleId: id, name: id } as never, quantity, board: "main" }));

describe("pickCuts", () => {
  const r = report([perf("a", 0.1), perf("b", -0.2), perf("c", null), perf("land", -0.5, true), perf("d", -0.05)]);
  const m = main({ a: 4, b: 4, c: 4, d: 4, land: 20 });
  it("orders by impact, skips lands, puts unmeasured last", () => {
    expect(pickCuts(r, m, {}, new Set(), [], 10)).toEqual(["b", "d", "a", "c"]);
  });
  it("puts suggested cuts first", () => {
    expect(pickCuts(r, m, {}, new Set(), ["a"], 3)).toEqual(["a", "b", "d"]);
  });
  it("never cuts seeds or fully pinned cards", () => {
    expect(pickCuts(r, m, { d: 4 }, new Set(["b"]), [], 10)).toEqual(["a", "c"]);
  });
});

it("uses only the supplied legal pool for recommendations, synergy picks and controls without Dexie", async () => {
  const creature = (name: string, oracleText = "") => card({
    name, oracleText, typeLine: "Creature", legalitiesJson: '{"standard":"legal"}',
  });
  const seed = creature("Engine", "Whenever you gain life, draw a card.");
  const cut = creature("Filler");
  const keep = creature("Legal", "Lifelink");
  const excluded = creature("Excluded", "Lifelink");
  const banned = { ...creature("Banned", "Lifelink"), legalitiesJson: '{"standard":"banned"}' };
  const costly = { ...creature("Too costly", "Lifelink"), cmc: 8 };
  const main: DeckEntry[] = [seed, cut].map((card) => ({ card, board: "main", quantity: 4 }));
  const args = {
    report: reportFromRuns([], main, { kind: "meta" }), main, format: "standard",
    pins: {}, protect: new Set([seed.oracleId]), exclude: new Set([excluded.oracleId]),
    tried: new Set<string>(), count: 10, settings: DEFAULT_TUNER_SETTINGS, includeUntagged: true,
  };
  const fail = (): never => { throw new Error("Unexpected browser database access"); };
  const where = vi.spyOn(db.cards, "where").mockImplementation(fail);
  const collection = vi.spyOn(db.cards, "toCollection").mockImplementation(fail);
  try {
    const candidates = await buildCandidates({ ...args, cardPool: [keep, banned, excluded, costly] });
    const additions = candidates.flatMap((c) => c.changes.filter((x) => x.delta > 0).map((x) => x.oracleId));
    expect(additions).toEqual([keep.oracleId]);
    expect(await buildCandidates({ ...args, cardPool: [] })).toEqual([]);
  } finally {
    where.mockRestore();
    collection.mockRestore();
  }
});
