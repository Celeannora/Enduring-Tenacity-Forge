import type { ConstructedFormat } from "./formats";

type DeckSource = { id: "goldfish" | "top8" | "moxfield"; label: string; detail: string; href: string };

const goldfishPages: Partial<Record<ConstructedFormat, { slug: string; play: "paper" | "arena" }>> = {
  standard: { slug: "standard", play: "paper" },
  alchemy: { slug: "alchemy", play: "arena" },
  explorer: { slug: "explorer", play: "arena" },
  pioneer: { slug: "pioneer", play: "paper" },
  modern: { slug: "modern", play: "paper" },
  historic: { slug: "historic", play: "arena" },
  timeless: { slug: "timeless", play: "arena" },
  legacy: { slug: "legacy", play: "paper" },
  vintage: { slug: "vintage", play: "paper" },
  pauper: { slug: "pauper", play: "paper" },
};

const top8Codes: Partial<Record<ConstructedFormat, string>> = {
  standard: "ST",
  pioneer: "PI",
  modern: "MO",
  legacy: "LE",
  vintage: "VI",
  pauper: "PA",
};

export function getDeckSources(format: ConstructedFormat): DeckSource[] {
  const goldfishPage = goldfishPages[format];
  const top8Code = top8Codes[format];

  return [
    {
      id: "goldfish",
      label: "MTGGoldfish",
      detail: "Metagame and archetypes",
      href: goldfishPage
        ? `https://www.mtggoldfish.com/metagame/${goldfishPage.slug}#${goldfishPage.play}`
        : "https://www.mtggoldfish.com/metagame",
    },
    {
      id: "top8",
      label: "MTGTop8",
      detail: "Tournament decklists",
      href: top8Code ? `https://www.mtgtop8.com/format?f=${top8Code}` : "https://www.mtgtop8.com/",
    },
    {
      id: "moxfield",
      label: "Moxfield",
      detail: "Community-published lists",
      href: "https://www.moxfield.com/decks",
    },
  ];
}
