import { BASIC_LAND_NAMES } from "./legality";
import type { CardRecord } from "./types";

export type CardPlatform = "arena" | "any";
export type PrintingSupport = "verified" | "name-only" | "unavailable";

/** Caller must check format legality separately, including for basic lands. */
export function printingSupport(card: CardRecord, asOf: string): PrintingSupport {
  const basic = BASIC_LAND_NAMES.has(card.name) && /^Basic Land\b/.test(card.typeLine);
  let games: unknown;
  try {
    games = JSON.parse(card.gamesJson ?? "[]");
  } catch {
    games = [];
  }
  // An Oracle snapshot can represent Plains with a forthcoming or paper-only
  // printing. Never emit its set/number, and never invent legality or an ID.
  if (!card.releasedAt || card.releasedAt > asOf || !Array.isArray(games) || !games.includes("arena")) {
    return basic ? "name-only" : "unavailable";
  }
  return Number.isSafeInteger(card.arenaId) && (card.arenaId ?? 0) > 0 &&
    /^[a-z0-9]{2,6}$/i.test(card.setCode) && /^\d+$/.test(card.collectorNumber ?? "")
    ? "verified" : "name-only";
}

/** Prefer a released Arena printing, then a released name, with stable ties. */
export function preferPrinting(candidate: CardRecord, previous: CardRecord, asOf: string): boolean {
  const quality = (card: CardRecord) => {
    if (!card.releasedAt || card.releasedAt > asOf) return 0;
    const support = printingSupport(card, asOf);
    return support === "verified" ? 3 : support === "name-only" ? 2 : 1;
  };
  const delta = quality(candidate) - quality(previous);
  if (delta) return delta > 0;
  if (candidate.releasedAt !== previous.releasedAt) return (candidate.releasedAt ?? "") > (previous.releasedAt ?? "");
  return candidate.id < previous.id;
}

/** Keep name-only records out of the exporter's set/collector-number path. */
export function forDeckExport(card: CardRecord, platform: CardPlatform, asOf: string): CardRecord {
  if (platform === "any") return { ...card, arenaId: null };
  const support = printingSupport(card, asOf);
  if (support === "unavailable") throw new Error(`No released Arena printing for ${card.name}`);
  return support === "verified" ? card : { ...card, arenaId: null };
}
