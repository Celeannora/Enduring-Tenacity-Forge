import type { CardRecord } from "./types";

export type ConstructedFormat =
  | "standard"
  | "alchemy"
  | "explorer"
  | "pioneer"
  | "modern"
  | "historic"
  | "timeless"
  | "legacy"
  | "vintage"
  | "commander"
  | "brawl"
  | "historicbrawl"
  | "pauper";

export type PlayEnvironment = "bo1" | "bo3" | "casual";

export interface FormatRules {
  id: ConstructedFormat;
  label: string;
  /** One-sentence definition shown under the format selector. */
  description: string;
  scryfallLegalityKey: string;
  defaultMainboardSize: number;
  minMainboardSize: number;
  maxMainboardSize: number;
  sideboardSize: number | null;
  maxCopies: number;
  singleton: boolean;
  usesCommander: boolean;
}

export const FORMAT_RULES: Record<ConstructedFormat, FormatRules> = {
  standard:      { id: "standard",      label: "Standard",        description: "Only the most recently released sets are legal; the format rotates regularly.", scryfallLegalityKey: "standard",      defaultMainboardSize: 60, minMainboardSize: 60, maxMainboardSize: 80,  sideboardSize: 15, maxCopies: 4, singleton: false, usesCommander: false },
  alchemy:       { id: "alchemy",       label: "Alchemy",         description: "Standard plus digital-only cards and rebalancings, played on Arena.", scryfallLegalityKey: "alchemy",       defaultMainboardSize: 60, minMainboardSize: 60, maxMainboardSize: 80,  sideboardSize: 15, maxCopies: 4, singleton: false, usesCommander: false },
  explorer:      { id: "explorer",      label: "Explorer",        description: "Digital-only format using sets from Shards of Aladia onward, plus digital-exclusive cards.", scryfallLegalityKey: "explorer",      defaultMainboardSize: 60, minMainboardSize: 60, maxMainboardSize: 80,  sideboardSize: 15, maxCopies: 4, singleton: false, usesCommander: false },
  pioneer:       { id: "pioneer",       label: "Pioneer",         description: "Sets from Return to Ravnica onward, with a smaller ban list than Modern.", scryfallLegalityKey: "pioneer",       defaultMainboardSize: 60, minMainboardSize: 60, maxMainboardSize: 80,  sideboardSize: 15, maxCopies: 4, singleton: false, usesCommander: false },
  modern:        { id: "modern",        label: "Modern",          description: "Every set since Eighth Edition (2003), except banned cards.", scryfallLegalityKey: "modern",        defaultMainboardSize: 60, minMainboardSize: 60, maxMainboardSize: 80,  sideboardSize: 15, maxCopies: 4, singleton: false, usesCommander: false },
  historic:      { id: "historic",      label: "Historic",        description: "Arena's format: all Arena sets plus selected older cards, with a ban list.", scryfallLegalityKey: "historic",      defaultMainboardSize: 60, minMainboardSize: 60, maxMainboardSize: 80,  sideboardSize: 15, maxCopies: 4, singleton: false, usesCommander: false },
  timeless:      { id: "timeless",      label: "Timeless",        description: "Historic with the ban list lifted, making free spellcasting possible.", scryfallLegalityKey: "timeless",      defaultMainboardSize: 60, minMainboardSize: 60, maxMainboardSize: 80,  sideboardSize: 15, maxCopies: 4, singleton: false, usesCommander: false },
  legacy:        { id: "legacy",        label: "Legacy",          description: "Every printed set, except banned cards.", scryfallLegalityKey: "legacy",        defaultMainboardSize: 60, minMainboardSize: 60, maxMainboardSize: 80,  sideboardSize: 15, maxCopies: 4, singleton: false, usesCommander: false },
  vintage:       { id: "vintage",       label: "Vintage",         description: "Every printed set, with a small number of cards restricted to one copy.", scryfallLegalityKey: "vintage",       defaultMainboardSize: 60, minMainboardSize: 60, maxMainboardSize: 80,  sideboardSize: 15, maxCopies: 4, singleton: false, usesCommander: false },
  commander:     { id: "commander",     label: "Commander",       description: "A 100-card singleton deck built around a legendary commander, played in multiplayer.", scryfallLegalityKey: "commander",     defaultMainboardSize: 100, minMainboardSize: 100, maxMainboardSize: 100, sideboardSize: null, maxCopies: 1, singleton: true,  usesCommander: true },
  brawl:         { id: "brawl",         label: "Brawl",           description: "A 60-card singleton deck built around a commander, played one-on-one on Arena.", scryfallLegalityKey: "brawl",         defaultMainboardSize: 60, minMainboardSize: 60, maxMainboardSize: 60,  sideboardSize: null, maxCopies: 1, singleton: true,  usesCommander: true },
  historicbrawl: { id: "historicbrawl", label: "Historic Brawl",  description: "A 100-card singleton Historic deck built around a commander.", scryfallLegalityKey: "historicbrawl", defaultMainboardSize: 100, minMainboardSize: 100, maxMainboardSize: 100, sideboardSize: null, maxCopies: 1, singleton: true,  usesCommander: true },
  pauper:        { id: "pauper",        label: "Pauper",          description: "Only common-rarity cards are legal, with a small ban list.", scryfallLegalityKey: "pauper",        defaultMainboardSize: 60, minMainboardSize: 60, maxMainboardSize: 80,  sideboardSize: 15, maxCopies: 4, singleton: false, usesCommander: false },
};

export const CONSTRUCTED_FORMATS = Object.values(FORMAT_RULES);

export function getFormatRules(format: ConstructedFormat | undefined): FormatRules {
  return FORMAT_RULES[format ?? "standard"];
}

export function parseLegalities(card: CardRecord): Record<string, string | undefined> {
  if (card.legalitiesJson) {
    try {
      const parsed = JSON.parse(card.legalitiesJson) as Record<string, string | undefined>;
      return parsed;
    } catch {
      /* fall through to legacy fields */
    }
  }
  return {
    standard: card.legalityStandard ?? undefined,
    future: card.legalityFuture ?? undefined,
  };
}

export function getCardLegality(card: CardRecord, format: ConstructedFormat | undefined): string | undefined {
  const rules = getFormatRules(format);
  return parseLegalities(card)[rules.scryfallLegalityKey];
}

export function isCardLegalInFormat(card: CardRecord, format: ConstructedFormat | undefined): boolean {
  return getCardLegality(card, format) === "legal";
}