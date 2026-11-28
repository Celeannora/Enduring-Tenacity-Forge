/**
 * engine/identity.ts — Scryfall → Forge / XMage card identity crosswalk.
 *
 * This app keys cards by Scryfall ids. Engines key them differently:
 *  - Forge: exact card-db name (split cards "A // B"; DFC, MDFC, flip,
 *    adventure and omen cards by front face), optionally qualified by a Forge
 *    edition code. Scripts live at cardsfolder/<first char>/<slug>.txt where
 *    the slug joins every face name.
 *  - XMage: set code + collector number ("[SET:NUM]" in .dck files).
 *
 * Set-code data (verified against source, 2026-11-28):
 *  - Forge edition files carry both `Code=` and `ScryfallCode=`; 17 of 688
 *    differ. When one Forge edition's Code equals the Scryfall code it wins
 *    (e.g. plst → PLST, not MB1), leaving 9 overrides here;
 *    FORGE_AMBIGUOUS_SCRYFALL_CODES lists Scryfall codes that map to several
 *    Forge editions (we emit "" and let the bridge pick a printing by name).
 *    Regenerate with `npm run engine:forge-editions -- <forge checkout>`.
 *  - XMage ExpansionSet codes matched Scryfall set codes for every set whose
 *    name also matched (595 sets scanned), so XMage uses the upper-cased
 *    Scryfall code with no override table.
 *
 * Everything here is a best-effort *hint*. The bridge's /v1/decks/check is
 * authoritative about whether an engine knows a card.
 */

import type { CardRecord } from "../types";
import type { EngineCardRef, EngineDeck, EngineDeckEntry } from "./types";

/** Scryfall set code (lower case) → Forge edition code, where they differ. */
export const FORGE_EDITION_OVERRIDES: Readonly<Record<string, string>> = Object.freeze({
  con: "CFX",
  h09: "PDS",
  mps: "MPS_KLD",
  nem: "NMS",
  p02: "PO2",
  pdrc: "DRC94",
  pvan: "VAN",
  ugin: "UGF",
  v09: "FVE",
});

/** Scryfall codes that correspond to more than one Forge edition. */
export const FORGE_AMBIGUOUS_SCRYFALL_CODES: ReadonlySet<string> = new Set(["med"]);

/** Layouts whose Forge card-db name is the full "A // B" name. */
const FORGE_FULL_NAME_LAYOUTS = new Set(["split", "aftermath"]);

/**
 * Layouts whose Forge card-db name is the front face only. Other multi-face
 * layouts not listed here fall back to the front face too; this set documents
 * the ones we have checked.
 */
const FORGE_FRONT_FACE_LAYOUTS = new Set([
  "transform", "modal_dfc", "flip", "adventure", "meld", "reversible_card",
]);

/** Strip diacritics: "Lim-Dûl" → "Lim-Dul". */
function stripDiacritics(s: string): string {
  return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

/** Scryfall face names, falling back to splitting the full name. */
export function faceNames(card: Pick<CardRecord, "name" | "cardFacesJson">): string[] {
  if (card.cardFacesJson) {
    try {
      const faces = JSON.parse(card.cardFacesJson) as unknown;
      if (Array.isArray(faces)) {
        const names = faces
          .map((f) => (f && typeof f === "object" ? (f as { name?: unknown }).name : undefined))
          .filter((n): n is string => typeof n === "string" && n.trim().length > 0);
        if (names.length > 0) return names;
      }
    } catch {
      // fall through to name splitting
    }
  }
  return card.name.split(" // ").map((n) => n.trim()).filter(Boolean);
}

/** Forge card-db name for a Scryfall card. */
export function forgeCardName(card: Pick<CardRecord, "name" | "layout" | "cardFacesJson">): string {
  const faces = faceNames(card);
  if (faces.length <= 1) return card.name.trim();
  if (FORGE_FULL_NAME_LAYOUTS.has(card.layout)) return faces.join(" // ");
  if (FORGE_FRONT_FACE_LAYOUTS.has(card.layout)) return faces[0];
  // Unknown multi-face layout: front face is Forge's general convention.
  return faces[0];
}

/**
 * Forge script slug: diacritics stripped, lower case, apostrophes dropped,
 * every other run of non-alphanumerics → "_", faces joined with "_".
 *   "Urza's Saga" → "urzas_saga"; "Fire // Ice" → "fire_ice";
 *   "Lim-Dûl the Necromancer" → "lim_dul_the_necromancer".
 */
export function forgeScriptSlug(fullName: string): string {
  return stripDiacritics(fullName)
    .toLowerCase()
    .replace(/['\u2019]/g, "")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

/** Scryfall marks digital Alchemy rebalances with an "A-" name prefix. */
const ALCHEMY_PREFIX = /^A-(?=\S)/;

/**
 * Predicted cardsfolder path, e.g. "f/fire_ice.txt". Alchemy rebalanced cards
 * ("A-Acererak the Archlich") live in "rebalanced/a-acererak_the_archlich.txt".
 */
export function forgeScriptPath(card: Pick<CardRecord, "name" | "cardFacesJson">): string {
  const names = faceNames(card);
  const alchemy = ALCHEMY_PREFIX.test(names[0] ?? "");
  const slug = forgeScriptSlug(names.map((n) => n.replace(ALCHEMY_PREFIX, "")).join(" "));
  if (!slug) return "";
  return alchemy ? `rebalanced/a-${slug}.txt` : `${slug[0]}/${slug}.txt`;
}

/** Forge edition code for a Scryfall set code ("" when ambiguous/unknown). */
export function forgeEditionCode(scryfallSetCode: string | null | undefined): string {
  const code = (scryfallSetCode ?? "").trim().toLowerCase();
  if (!code || FORGE_AMBIGUOUS_SCRYFALL_CODES.has(code)) return "";
  return FORGE_EDITION_OVERRIDES[code] ?? code.toUpperCase();
}

/** XMage set code for a Scryfall set code ("" when unknown). */
export function xmageSetCode(scryfallSetCode: string | null | undefined): string {
  return (scryfallSetCode ?? "").trim().toUpperCase();
}

export function toEngineCardRef(card: CardRecord): EngineCardRef {
  return {
    oracleId: card.oracleId,
    name: card.name,
    forgeName: forgeCardName(card),
    forgeScript: forgeScriptPath(card),
    forgeEdition: forgeEditionCode(card.setCode),
    xmageSet: xmageSetCode(card.setCode),
    xmageNumber: (card.collectorNumber ?? "").trim(),
  };
}

export interface DeckCardLike {
  quantity: number;
  card: CardRecord;
}

/** Merge duplicate oracle ids (different printings) into one entry, preserving first-seen order. */
function toEntries(cards: readonly DeckCardLike[]): EngineDeckEntry[] {
  const byOracle = new Map<string, EngineDeckEntry>();
  for (const { quantity, card } of cards) {
    if (!Number.isInteger(quantity) || quantity <= 0) continue;
    const existing = byOracle.get(card.oracleId);
    if (existing) existing.quantity += quantity;
    else byOracle.set(card.oracleId, { quantity, card: toEngineCardRef(card) });
  }
  return [...byOracle.values()];
}

export function toEngineDeck(deck: {
  name: string;
  mainboard: readonly DeckCardLike[];
  sideboard: readonly DeckCardLike[];
}): EngineDeck {
  return { name: deck.name, main: toEntries(deck.mainboard), side: toEntries(deck.sideboard) };
}
