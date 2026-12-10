import type { CardRecord } from "./types";
import { assertShareableDecoded, MAX_DECK_INPUT_LENGTH, MAX_DECK_ROWS, type ShareableDecoded } from "./deckInput";

export interface DeckCard { quantity: number; card: CardRecord; }
export interface ExportDeck { mainboard: DeckCard[]; sideboard: DeckCard[]; name: string; notes?: string; }

// ── Deck name generation ─────────────────────────────────────────────────────

const COLOR_ORDER = ["W", "U", "B", "R", "G"];
const GUILD: Record<string, string> = {
  WU: "Azorius", WB: "Orzhov", WR: "Boros", WG: "Selesnya",
  UB: "Dimir",   UR: "Izzet",  UG: "Simic",
  BR: "Rakdos",  BG: "Golgari", RG: "Gruul",
};
const SHARD: Record<string, string> = {
  WUB: "Esper",  WUR: "Jeskai", WUG: "Bant",
  WBR: "Mardu",  WBG: "Abzan",  WRG: "Naya",
  UBR: "Grixis", UBG: "Sultai", URG: "Temur", BRG: "Jund",
};

function colorIdentityName(colors: string[]): string {
  const sorted = COLOR_ORDER.filter((c) => colors.includes(c));
  const n = sorted.length;
  if (n === 0) return "Colorless";
  if (n === 1) {
    const mono: Record<string, string> = { W: "Mono-White", U: "Mono-Blue", B: "Mono-Black", R: "Mono-Red", G: "Mono-Green" };
    return mono[sorted[0]] ?? "Mono";
  }
  if (n === 5) return "5-Color";
  if (n === 4) return "4c";
  const key = sorted.join("");
  return GUILD[key] ?? SHARD[key] ?? `${n}c`;
}

const NON_CREATURE_TRIBE_HINTS = [
  "human", "vampire", "zombie", "elf", "goblin", "knight", "wizard", "angel",
  "dragon", "spirit", "cat", "rat", "bird", "cleric", "warrior", "soldier",
  "rogue", "dinosaur", "merfolk", "faerie", "phyrexian", "demon", "elemental", "beast",
];

function dominantTribeFromCards(mainboard: DeckCard[]): string | null {
  const counts = new Map<string, number>();
  let wildcardCount = 0;
  let tribeParticipants = 0;
  for (const { card, quantity } of mainboard) {
    if (card.typeLine?.includes("Land")) continue;
    const text = (card.oracleText ?? "").toLowerCase();
    const isWildcard = /\bchangeling\b|all creature types/.test(text);
    if (card.typeLine?.includes("Creature")) {
      tribeParticipants += quantity;
      const parts = card.typeLine.split(/[—-]/);
      if (parts.length >= 2) {
        for (const t of parts[1].trim().split(/\s+/).filter(Boolean)) {
          if (t.length >= 2) {
            const norm = t[0].toUpperCase() + t.slice(1).toLowerCase();
            counts.set(norm, (counts.get(norm) ?? 0) + quantity);
          }
        }
      }
      if (isWildcard) wildcardCount += quantity;
      continue;
    }
    if (isWildcard) {
      wildcardCount += quantity;
      tribeParticipants += quantity;
      continue;
    }
    for (const tribe of NON_CREATURE_TRIBE_HINTS) {
      const rx = new RegExp(`(?:if you control (?:a |an )?${tribe}s?\\b|create[^.]*?\\b${tribe}\\b[^.]*?creature token)`, "i");
      if (rx.test(text)) {
        const norm = tribe[0].toUpperCase() + tribe.slice(1);
        counts.set(norm, (counts.get(norm) ?? 0) + quantity);
        tribeParticipants += quantity;
      }
    }
  }
  const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  const effectiveBest = best ? best[1] + wildcardCount : 0;
  if (!best || effectiveBest < 4 || effectiveBest / Math.max(1, tribeParticipants) < 0.28) return null;
  return best[0];
}

function archetypeHintFromCards(mainboard: DeckCard[]): string {
  const total = mainboard.reduce((s, e) => s + e.quantity, 0);
  if (total === 0) return "Deck";
  const creatures = mainboard
    .filter((e) => e.card.typeLine?.includes("Creature"))
    .reduce((s, e) => s + e.quantity, 0);
  // Weighted avg CMC (nonlands)
  const avgCmc = mainboard
    .filter((e) => !e.card.typeLine?.includes("Land"))
    .reduce((s, e) => s + (e.card.cmc ?? 0) * e.quantity, 0) /
    Math.max(1, mainboard.filter((e) => !e.card.typeLine?.includes("Land")).reduce((s, e) => s + e.quantity, 0));
  const creatureShare = creatures / total;
  if (creatureShare >= 0.62 && avgCmc <= 2.5) return "Aggro";
  if (creatureShare <= 0.25) return "Control";
  if (avgCmc >= 4.0) return "Ramp";
  if (creatureShare >= 0.45 && avgCmc <= 3.5) return "Midrange";
  return "Midrange";
}

/** Short format code used in deck name prefix, e.g. "[S]" for Standard. */
const FORMAT_ABBREV: Record<string, string> = {
  "Standard": "S",
  "Pioneer": "P",
  "Modern": "M",
  "Legacy": "L",
  "Vintage": "V",
  "Commander": "C",
  "Brawl": "B",
  "Explorer": "E",
  "Historic": "H",
  "Pauper": "PAU",
  "Alchemy": "A",
  "Future": "F",
};

/**
 * Parse the required colors from a mana cost string using a two-pass hybrid-aware
 * algorithm. Hybrid symbols like {W/U} only introduce a new color if NEITHER side
 * of the hybrid is already established by a hard (non-hybrid) color pip — this
 * prevents a single {W/U} card in a mono-white deck from expanding detection to blue.
 * All-hybrid decks (e.g. pure {U/B}) correctly resolve to both colors.
 */
function extractManaCostColors(manaCost: string | null): string[] {
  const ALL: string[] = ["W", "U", "B", "R", "G"];
  const hard = new Set<string>();
  const hybridPairs: [string, string][] = [];
  const symbols = (manaCost ?? "").match(/\{[^}]+\}/g) ?? [];
  for (const sym of symbols) {
    const inner = sym.slice(1, -1);
    if (ALL.includes(inner)) {
      hard.add(inner);
    } else if (inner.includes("/")) {
      const parts = inner.split("/").filter((p) => ALL.includes(p));
      if (parts.length === 2) hybridPairs.push([parts[0], parts[1]]);
      else if (parts.length === 1) hard.add(parts[0]); // phyrexian {W/P}
    }
  }
  for (const [a, b] of hybridPairs) {
    if (!hard.has(a) && !hard.has(b)) {
      hard.add(a);
      hard.add(b);
    }
  }
  return [...hard];
}

export function generateDeckName(
  deck: ExportDeck,
  overrides?: { archetype?: string; theme?: string; format?: string },
): string {
  const main = deck.mainboard;
  // Resolve colors from nonland mana costs only. Use hybrid-aware parsing so a
  // single {W/U} card in a mono-white deck does NOT expand detection to Azorius.
  const colorSet = new Set<string>();
  for (const { card } of main) {
    if (card.typeLine?.includes("Land")) continue;
    for (const c of extractManaCostColors(card.manaCost ?? null)) colorSet.add(c);
  }
  const colorName = colorIdentityName([...colorSet]);

  const tribe = dominantTribeFromCards(main);
  const arch = overrides?.archetype ?? archetypeHintFromCards(main);
  const theme = overrides?.theme;
  const format = overrides?.format;

  // Key focus: tribe first, then theme
  const keyFocus = tribe ? `${tribe}s` : (theme ?? null);

  // Format prefix: "[S]", "[M]", etc. — omit when format is unknown/empty
  const abbrev = format ? (FORMAT_ABBREV[format] ?? format) : null;
  const prefix = abbrev ? `[${abbrev}] ` : "";

  const core = `${prefix}${colorName} ${arch}`;
  return keyFocus ? `${core} - ${keyFocus}` : core;
}

/** Layouts that require full "Left // Right" names in MTG Arena and MTGO (Split spells and Duskmourn Rooms). */
const FULL_NAME_EXPORT_LAYOUTS = new Set(["split", "aftermath"]);

/**
 * Return the display name for a card as used by Arena and MTGO.
 * Split and Room cards (`layout === "split"` or `"aftermath"`, e.g.
 * "Unholy Annex // Ritual Chamber", "Fire // Ice") require the full
 * "Left // Right" name, whereas Adventure, Transform/Modal DFC, Omen,
 * and Prepare cards only accept the front-face name.
 */
export function displayName(card: Pick<CardRecord, "name" | "layout">): string {
  if (card.layout && FULL_NAME_EXPORT_LAYOUTS.has(card.layout)) {
    return card.name.trim();
  }
  return card.name.split(" // ")[0].trim();
}

function hasVerifiedArenaPrinting(card: CardRecord): boolean {
  if (!card.gamesJson || !card.setCode || !card.collectorNumber) return false;
  if (card.arenaId === null) return false;
  if (card.releasedAt) {
    const todayIso = new Date().toISOString().slice(0, 10);
    if (card.releasedAt > todayIso) return false;
  }
  if (!/^[A-Za-z0-9]{2,6}$/.test(card.setCode)) return false;
  if (!/^\d+$/.test(card.collectorNumber.trim())) return false;
  try {
    const games = JSON.parse(card.gamesJson) as unknown;
    return Array.isArray(games) && games.includes("arena");
  } catch {
    return false;
  }
}

function formatArenaLine(quantity: number, card: CardRecord): string {
  const name = displayName(card);
  if (hasVerifiedArenaPrinting(card)) {
    return `${quantity} ${name} (${card.setCode.trim().toUpperCase()}) ${card.collectorNumber!.trim()}`;
  }
  return `${quantity} ${name}`;
}

export function exportMTGO(deck: ExportDeck): string {
  const lines: string[] = [];
  for (const { quantity, card } of deck.mainboard) lines.push(`${quantity} ${displayName(card)}`);
  if (deck.sideboard.length) {
    lines.push("");
    lines.push("Sideboard");
    for (const { quantity, card } of deck.sideboard) lines.push(`${quantity} ${displayName(card)}`);
  }
  return lines.join("\n");
}

export function exportArena(deck: ExportDeck): string {
  const lines: string[] = [];
  // Always include Arena's official "About" / "Name" block, falling back to
  // generateDeckName when the deck still carries the placeholder title.
  const trimmed = deck.name?.trim();
  const resolvedName = trimmed && trimmed !== "New Deck" ? trimmed : generateDeckName(deck);
  if (resolvedName) {
    lines.push("About");
    lines.push(`Name ${resolvedName}`);
    lines.push("");
  }
  lines.push("Deck");
  // Emit verified Arena "(SET) collectorNumber" printings when available in the
  // card record, falling back to bare names when the stored row is paper-only.
  for (const { quantity, card } of deck.mainboard) {
    lines.push(formatArenaLine(quantity, card));
  }
  if (deck.sideboard.length) {
    lines.push("");
    lines.push("Sideboard");
    for (const { quantity, card } of deck.sideboard) {
      lines.push(formatArenaLine(quantity, card));
    }
  }
  return lines.join("\n");
}

export function exportJSON(deck: ExportDeck): string {
  return JSON.stringify({
    name: deck.name,
    notes: deck.notes ?? "",
    mainboard: deck.mainboard.map(({ quantity, card }) => ({ quantity, oracleId: card.oracleId, name: card.name, setCode: card.setCode, collectorNumber: card.collectorNumber })),
    sideboard: deck.sideboard.map(({ quantity, card }) => ({ quantity, oracleId: card.oracleId, name: card.name, setCode: card.setCode, collectorNumber: card.collectorNumber })),
    exportedAt: new Date().toISOString(),
  }, null, 2);
}

function csvCell(value: string | number | null | undefined): string {
  let text = String(value ?? "");
  // CSV quoting alone does not stop spreadsheets from interpreting formulas.
  let start = 0;
  while (start < text.length && (text.charCodeAt(start) <= 32 || /\s/u.test(text[start]))) start++;
  const formula = typeof value === "string" && (/^[=+@-]/.test(text.slice(start)) || /^[\t\r\n]/.test(text));
  if (formula) text = `'${text}`;
  return formula || /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function exportCSV(deck: ExportDeck): string {
  const rows = ["name,quantity,board,setCode,collectorNumber,priceUsd"];
  for (const board of ["main", "side"] as const) {
    for (const { quantity, card } of board === "main" ? deck.mainboard : deck.sideboard) {
      rows.push([card.name, quantity, board, card.setCode, card.collectorNumber, card.priceUsd].map(csvCell).join(","));
    }
  }
  return rows.join("\n");
}

export function encodeShareableLink(deck: ExportDeck): string {
  const payload = { n: deck.name, m: deck.mainboard.map(({ quantity, card }) => `${quantity}:${card.oracleId}`), s: deck.sideboard.map(({ quantity, card }) => `${quantity}:${card.oracleId}`) };
  const b64 = btoa(JSON.stringify(payload));
  return `${window.location.origin}${window.location.pathname}#deck=${b64}`;
}

export function decodeShareableLink(hash: string): ShareableDecoded | null {
  try {
    if (hash.length > MAX_DECK_INPUT_LENGTH) return null;
    const match = hash.match(/^#deck=([A-Za-z0-9+/=]+)$/);
    if (!match) return null;
    const parsed = JSON.parse(atob(match[1]));
    if (!parsed || typeof parsed !== "object") return null;
    const decodeBoard = (board: unknown): [number, string][] => {
      if (!Array.isArray(board) || board.length > MAX_DECK_ROWS) throw new Error("Invalid shared board.");
      return board.map((row: unknown) => {
        if (typeof row !== "string") throw new Error("Invalid shared card.");
        const fields = row.match(/^([1-9]\d?):([^:]+)$/);
        if (!fields) throw new Error("Invalid shared quantity or identifier.");
        return [Number(fields[1]), fields[2]];
      });
    };
    const decoded = { name: parsed.n ?? "Imported Deck", main: decodeBoard(parsed.m), side: decodeBoard(parsed.s) };
    assertShareableDecoded(decoded);
    return decoded;
  } catch { return null; }
}

export function exportShareableLink(deck: ExportDeck): string {
  return encodeShareableLink(deck);
}
