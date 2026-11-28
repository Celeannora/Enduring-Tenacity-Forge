import { describe, it, expect } from "vitest";
import { MAX_REVIEW_EVENTS, parseGameReview, parseRunWire } from "../protocol";
import { tidyReviewText } from "../reviewText";

const side = { life: 20, hand: 7, library: 53, lands: 0, creatures: 0, graveyard: 0 };
const review = {
  pregame: [{ type: "mulligan", text: "You has kept a hand of 7 cards" }],
  turns: [
    { turn: 1, active: "you", title: "Turn 1 (You)", start: { you: side, opponent: side }, events: [{ type: "land", text: "You played Forest", card: "Forest" }] },
    { turn: 2, active: "opponent", title: "Turn 2 (Opponent)", events: [{ type: "brand_new_kind", text: "Something new" }] },
  ],
  end: { you: { ...side, life: -1 }, opponent: side },
  truncated: false,
};
const run = {
  engine: "forge", engineVersion: "2.0.16", aiProfile: "Default", seed: 1,
  games: 2, wins: 0, losses: 2, draws: 0, timeouts: 0,
  unsupportedCards: [], aiPoorCards: [], durationMs: 10,
};

describe("parseGameReview", () => {
  it("parses a bridge review and maps unknown event types to other", () => {
    const r = parseGameReview(review);
    expect(r.turns).toHaveLength(2);
    expect(r.turns[0].start?.you?.life).toBe(20);
    expect(r.turns[0].events[0]).toEqual({ type: "land", text: "You played Forest", card: "Forest" });
    expect(r.turns[1].events[0].type).toBe("other");
    expect(r.end?.you?.life).toBe(-1);
    expect(r.truncated).toBe(false);
  });

  it("reads the names of the cards in your hand", () => {
    const withHand = { ...review, turns: [{ ...review.turns[0], start: { you: { ...side, handCards: ["Forest", "Llanowar Elves"] } } }] };
    expect(parseGameReview(withHand).turns[0].start?.you?.handCards).toEqual(["Forest", "Llanowar Elves"]);
    expect(parseGameReview(review).turns[0].start?.you?.handCards).toBeUndefined();
    expect(() => parseGameReview({ ...review, turns: [{ ...review.turns[0], start: { you: { ...side, handCards: Array(31).fill("Forest") } } }] })).toThrow();
    expect(() => parseGameReview({ ...review, turns: [{ ...review.turns[0], start: { you: { ...side, handCards: [""] } } }] })).toThrow();
  });

  it("rejects oversized or malformed reviews", () => {
    const many = Array.from({ length: MAX_REVIEW_EVENTS + 1 }, () => ({ type: "land", text: "x" }));
    expect(() => parseGameReview({ ...review, pregame: many })).toThrow();
    expect(() => parseGameReview({ ...review, turns: [{ ...review.turns[0], active: "both" }] })).toThrow();
    expect(() => parseGameReview({ ...review, turns: [{ ...review.turns[0], turn: 0 }] })).toThrow();
    expect(() => parseGameReview({ ...review, pregame: [{ type: "land", text: "x".repeat(401) }] })).toThrow();
  });

  it("drops a bad review but keeps the game counts", () => {
    const parsed = parseRunWire({
      ...run,
      gameRecords: [
        { game: 1, outcome: "loss", turns: 22, onPlay: true, review },
        { game: 2, outcome: "loss", turns: 16, onPlay: false, review: { pregame: "nope" } },
      ],
    });
    expect(parsed.gameRecords?.[0].review?.turns).toHaveLength(2);
    expect(parsed.gameRecords?.[1].review).toBeUndefined();
    expect(parsed.gameRecords?.[1].turns).toBe(16);
    expect(parsed.losses).toBe(2);
  });
});

describe("tidyReviewText", () => {
  it("fixes the engine's third-person grammar for You", () => {
    expect(tidyReviewText("You has kept a hand of 7 cards")).toBe("You have kept a hand of 7 cards");
    expect(tidyReviewText("You has restored control over themself")).toBe("You have restored control over yourself");
    expect(tidyReviewText("Opponent has won")).toBe("Opponent has won");
    expect(tidyReviewText("Life: You 20 > 17")).toBe("Your life: 20 → 17");
    expect(tidyReviewText("Life: Opponent 3 > -2")).toBe("Opponent's life: 3 → -2");
  });
});
