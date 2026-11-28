import type { CardRecord } from "../../types";
import { toEngineCardRef } from "../identity";
import type { EngineCapabilities, EngineDeck, MatchupRequest } from "../types";

export function card(overrides: Partial<CardRecord> & Pick<CardRecord, "name">): CardRecord {
  return {
    id: overrides.id ?? `id-${overrides.name}`,
    oracleId: overrides.oracleId ?? `oid-${overrides.name}`,
    lang: "en", layout: "normal", cardFacesJson: null,
    manaCost: "{1}", cmc: 1, colorsJson: "[]", colorIdentityJson: "[]",
    typeLine: "Instant", oracleText: "",
    keywordsJson: "[]", power: null, toughness: null, loyalty: null, producedManaJson: "[]",
    legalityStandard: "legal", legalityFuture: null, bannedInStandard: 0, legalitiesJson: "{}",
    setCode: "m10", setName: "Magic 2010", setType: null, collectorNumber: "146", rarity: "common",
    imageNormal: null, priceUsd: null, priceUsdFoil: null, priceEur: null, edhrecRank: null,
    gameChanger: 0, flavorText: null, artist: null, searchText: overrides.name, importedAt: "",
    ...overrides,
  };
}

export function faces(...names: string[]): string {
  return JSON.stringify(names.map((name) => ({ name })));
}

export function deck(name: string, ids: string[], side: string[] = []): EngineDeck {
  const entry = (id: string) => ({ quantity: 4, card: toEngineCardRef(card({ name: `Card ${id}`, oracleId: id })) });
  return { name, main: ids.map(entry), side: side.map(entry) };
}

export function matchup(overrides: Partial<MatchupRequest> = {}): MatchupRequest {
  return { deck: deck("A", ["a1", "a2"]), opponent: deck("B", ["b1"]), games: 10, seed: 42, aiProfile: "Default", ...overrides };
}

export function capabilities(overrides: Partial<EngineCapabilities> = {}): EngineCapabilities {
  return {
    protocol: 1, engine: "forge", engineVersion: "2.0.07", engineCommit: "4f2d737", bridgeVersion: "0.1.0",
    aiProfiles: ["Default", "Reckless"], formats: ["Standard"],
    features: { deckCheck: true, matchups: true, lineVerify: false },
    limits: { maxGamesPerJob: 1000, maxConcurrentJobs: 1 },
    ...overrides,
  };
}
