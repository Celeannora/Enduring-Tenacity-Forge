import { describe, expect, it } from "vitest";
import { getDeckSources } from "../deckSources";

describe("getDeckSources", () => {
  it("opens format-specific metagame and tournament pages where supported", () => {
    const sources = getDeckSources("standard");
    expect(sources[0]).toMatchObject({
      id: "goldfish",
      href: "https://www.mtggoldfish.com/metagame/standard#paper",
    });
    expect(sources[1]).toMatchObject({
      id: "top8",
      href: "https://www.mtgtop8.com/format?f=ST",
    });
  });

  it("falls back to source homepages when the source has no mapped format page", () => {
    const sources = getDeckSources("commander");
    expect(sources[0].href).toBe("https://www.mtggoldfish.com/metagame");
    expect(sources[1].href).toBe("https://www.mtgtop8.com/");
    expect(sources[2]).toMatchObject({
      id: "moxfield",
      detail: "Community-published lists",
      href: "https://www.moxfield.com/decks",
    });
    expect(sources.map(source => source.detail)).toEqual([
      "Metagame and archetypes",
      "Tournament decklists",
      "Community-published lists",
    ]);
    expect(getDeckSources("standard").map(source => source.detail)).toEqual(sources.map(source => source.detail));
  });
});
