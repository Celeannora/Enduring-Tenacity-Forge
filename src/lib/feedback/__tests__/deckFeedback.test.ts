import { describe, it, expect } from "vitest";
import { analyzeGames, suggestChanges, DEFAULT_TUNER_SETTINGS, type MatchupGames } from "../deckFeedback";
import type { DeckEntry } from "../../legality";
import type { CardRecord } from "../../types";
import type { GameRecord, ReviewTurn } from "../../engine/types";

const card = (name: string, cmc: number, typeLine: string) =>
  ({ id: name, oracleId: name, name, cmc, typeLine, manaCost: null, oracleText: "", legalityStandard: "legal", setCode: "TST", colorsJson: "[]" }) as unknown as CardRecord;

const deck: DeckEntry[] = [
  { card: card("Dud", 3, "Creature — Ogre"), quantity: 4, board: "main" },
  { card: card("Star", 2, "Creature — Bear"), quantity: 2, board: "main" },
  { card: card("Filler", 2, "Creature — Bear"), quantity: 4, board: "main" },
  { card: card("Forest", 0, "Basic Land — Forest"), quantity: 20, board: "main" },
];
const side = (hand: string[], lands: number) => ({ life: 20, hand: hand.length, library: 40, lands, creatures: 0, graveyard: 0, handCards: hand });

/** A game where `cast` is cast on your turn 2, and `held` sits in hand with plenty of lands. */
function game(n: number, outcome: GameRecord["outcome"], cast: string[], held: string[], landsInHand = 1, earlyLands = [0, 1, 2]): GameRecord {
  const turns: ReviewTurn[] = [];
  for (let k = 1; k <= 6; k++) {
    const lands = earlyLands[k - 1] ?? k - 1;
    const hand = [...held, ...Array(landsInHand).fill("Forest"), ...(k <= 2 ? cast : [])];
    turns.push({ turn: 2 * k - 1, active: "you", title: "", start: { you: side(hand, lands) },
      events: k === 2 ? cast.map(c => ({ type: "stack_add" as const, text: `You cast ${c}`, card: c })) : [] });
    turns.push({ turn: 2 * k, active: "opponent", title: "", events: [] });
  }
  return { game: n, outcome, turns: 12, onPlay: true, review: { pregame: [], turns, truncated: false, end: { you: side(held, 6) } } };
}

describe("analyzeGames", () => {
  // The same eight games four times over: the evidence bars need about 30 games before a card is judged.
  const eight = (o: number): GameRecord[] => [
    game(o + 1, "win", ["Star"], []), game(o + 2, "win", ["Star"], []), game(o + 3, "win", ["Star"], []),
    game(o + 4, "loss", ["Filler"], ["Dud"]), game(o + 5, "loss", [], ["Dud"]), game(o + 6, "loss", ["Dud"], []),
    game(o + 7, "win", ["Filler"], []), game(o + 8, "loss", ["Dud"], []),
  ];
  const games: GameRecord[] = [0, 8, 16, 24].flatMap(eight);
  const m: MatchupGames[] = [{ archetypeId: "a", name: "A", metaShare: 0.1, games }];
  const report = analyzeGames(m, deck, { kind: "equal" });
  const by = (n: string) => report.cards.find(c => c.name === n)!;

  it("counts drawn, cast, held-in-hand and stranded games per card", () => {
    expect(report.gamesRaw).toBe(32);
    expect(report.baseline).toBeCloseTo(0.5);
    expect(by("Star").cast).toBe(12);
    expect(by("Star").winRateCast).toBe(1);
    expect(by("Dud").samples).toBe(16);
    expect(by("Dud").heldCastable).toBe(8);
    expect(by("Dud").strandedInLoss).toBe(8);
    expect(by("Star").impact!).toBeGreaterThan(0.2);
    expect(by("Dud").impact!).toBeLessThan(0);
  });

  it("suggests cutting the dud and adding the star, keeping the deck size", () => {
    const set = suggestChanges(report, DEFAULT_TUNER_SETTINGS, () => 4, {});
    const deltas = Object.fromEntries(set.suggestions.map(s => [s.name, s.delta]));
    expect(deltas.Dud).toBe(-1);
    expect(deltas.Star).toBe(1);
    expect(set.suggestions.reduce((s, x) => s + x.delta, 0)).toBe(0);
    expect(set.openSlots).toBe(0);
  });

  it("never cuts a pinned card and reports open slots when adds are off", () => {
    expect(suggestChanges(report, DEFAULT_TUNER_SETTINGS, () => 4, { Dud: 4 }).suggestions.find(s => s.name === "Dud")).toBeUndefined();
    const noAdds = suggestChanges(report, { ...DEFAULT_TUNER_SETTINGS, allowMoreCopies: false }, () => 4, {});
    expect(noAdds.openSlots).toBe(1);
  });

  it("is quieter when cautious", () => {
    const cautious = suggestChanges(report, { ...DEFAULT_TUNER_SETTINGS, strength: "cautious" }, () => 4, {});
    expect(cautious.suggestions).toHaveLength(0);
    expect(cautious.notes[0]).toMatch(/enough evidence/);
    expect(cautious.watching.length).toBeGreaterThan(0);
    expect(cautious.watching[0].moreGames).toBeGreaterThan(0);
  });

  it("focus weighting ignores other matchups", () => {
    const two: MatchupGames[] = [...m, { archetypeId: "b", name: "B", metaShare: 0.1, games: [game(1, "loss", ["Star"], [])] }];
    expect(analyzeGames(two, deck, { kind: "focus", archetypeId: "b" }).gamesRaw).toBe(1);
  });

  it("spots land screw and suggests one more land paired with a cut", () => {
    const screwed = Array.from({ length: 18 }, (_, i) => game(i + 1, i % 3 === 0 ? "win" : "loss", ["Filler"], [], 0, [0, 0, 1, 1]));
    const r = analyzeGames([{ archetypeId: "a", name: "A", metaShare: 0.1, games: screwed }], deck, { kind: "equal" });
    expect(r.lands.screw).toBeGreaterThanOrEqual(4);
    const set = suggestChanges(r, DEFAULT_TUNER_SETTINGS, () => 99, {});
    expect(set.suggestions.find(s => s.kind === "addLand")?.name).toBe("Forest");
    expect(set.suggestions.reduce((s, x) => s + x.delta, 0)).toBe(0);
  });

  it("handles games without reviews", () => {
    const r = analyzeGames([{ archetypeId: "a", name: "A", metaShare: 0, games: [{ game: 1, outcome: "win", turns: 9, onPlay: true }] }], deck, { kind: "meta" });
    expect(r.gamesRaw).toBe(0);
    expect(r.partial).toBe(true);
    expect(suggestChanges(r, DEFAULT_TUNER_SETTINGS, () => 4, {}).suggestions).toHaveLength(0);
  });
});
