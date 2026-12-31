import { describe, expect, it } from "vitest";
import { cardNameCandidates, parseDecklistText } from "../deckParser";

describe("parseDecklistText", () => {
  it("strips inline // comments from card lines", () => {
    const parsed = parseDecklistText("4 Duress // hand disruption\n2 Go for the Throat # removal");

    expect(parsed.mainboard).toEqual([
      { quantity: 4, cardName: "Duress", board: "main" },
      { quantity: 2, cardName: "Go for the Throat", board: "main" },
    ]);
    expect(parsed.unmatched).toEqual([]);
  });

  it("uses // section headers to switch boards", () => {
    const parsed = parseDecklistText("// Deck\n4 Cut Down\n// Sideboard\n3 Duress");

    expect(parsed.mainboard).toEqual([
      { quantity: 4, cardName: "Cut Down", board: "main" },
    ]);
    expect(parsed.sideboard).toEqual([
      { quantity: 3, cardName: "Duress", board: "side" },
    ]);
  });

  it("infers a blank-line sideboard separator for a constructed decklist", () => {
    const parsed = parseDecklistText("60 Main Card\n\n15 Side Card");

    expect(parsed.mainboard).toEqual([
      { quantity: 60, cardName: "Main Card", board: "main" },
    ]);
    expect(parsed.sideboard).toEqual([
      { quantity: 15, cardName: "Side Card", board: "side" },
    ]);
  });

  it("does not infer a sideboard from a small blank-separated list", () => {
    const parsed = parseDecklistText("4 Cut Down\n\n3 Duress");

    expect(parsed.mainboard).toHaveLength(2);
    expect(parsed.sideboard).toHaveLength(0);
  });

  it("preserves split-card names when // is part of the card name", () => {
    const parsed = parseDecklistText("1 Fire // Ice");

    expect(parsed.mainboard).toEqual([
      { quantity: 1, cardName: "Fire // Ice", board: "main" },
    ]);
  });

  it("keeps double-faced // output parseable and exposes front-face fallback candidates", () => {
    const parsed = parseDecklistText("1 Throne of the Grim Captain // The Grim Captain");

    expect(parsed.mainboard).toEqual([
      { quantity: 1, cardName: "Throne of the Grim Captain // The Grim Captain", board: "main" },
    ]);
    expect(cardNameCandidates(parsed.mainboard[0].cardName)).toEqual([
      "Throne of the Grim Captain // The Grim Captain",
      "Throne of the Grim Captain",
      "The Grim Captain",
    ]);
  });
});