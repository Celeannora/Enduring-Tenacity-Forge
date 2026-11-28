/**
 * engine/dck.ts — Forge and XMage deck-file writers (plus minimal parsers used
 * for round-trip tests and for reading bridge-generated opponent lists).
 *
 * Forge .dck (forge-core DeckSerializer):
 *   [metadata]
 *   Name=My Deck
 *   [Main]
 *   4 Lightning Bolt|M10
 *   [Sideboard]
 *   2 Duress|M19
 *
 * XMage .dck (Mage/.../importer/DckDeckImporter):
 *   NAME:My Deck
 *   4 [M10:146] Lightning Bolt
 *   SB: 2 [M19:94] Duress
 * Line regex: (SB:)?\s*(\d*)\s*\[([^]:]+):([^]:]+)\]\s*(.*)\s*$
 * XMage looks up [SET:NUM] first, then falls back to the card name (and logs
 * the fix). When we do not know the printing we write [UNK:0] so the line
 * still matches the regex and XMage resolves the card by name.
 */

import type { EngineDeck, EngineDeckEntry } from "./types";

/** Placeholder printing for XMage lines with unknown set/number. */
export const XMAGE_UNKNOWN_PRINTING = { set: "UNK", number: "0" } as const;

/** Remove characters that would break a single-line field in either format. */
function sanitizeField(value: string, extraForbidden: RegExp): string {
  return value
    .replace(/[\r\n\t]+/g, " ")
    .replace(extraForbidden, "")
    .replace(/\s{2,}/g, " ")
    .trim()
    .slice(0, 200);
}

const FORGE_FORBIDDEN = /[|[\]]/g;
const XMAGE_FORBIDDEN = /[[\]]/g;

function forgeLine(entry: EngineDeckEntry): string {
  const name = sanitizeField(entry.card.forgeName, FORGE_FORBIDDEN);
  const edition = sanitizeField(entry.card.forgeEdition, FORGE_FORBIDDEN).replace(/\s/g, "");
  return edition ? `${entry.quantity} ${name}|${edition}` : `${entry.quantity} ${name}`;
}

export function exportForgeDck(deck: EngineDeck): string {
  const lines = ["[metadata]", `Name=${sanitizeField(deck.name || "Deck", /[[\]]/g) || "Deck"}`, "[Main]"];
  for (const e of deck.main) lines.push(forgeLine(e));
  if (deck.side.length) {
    lines.push("[Sideboard]");
    for (const e of deck.side) lines.push(forgeLine(e));
  }
  return lines.join("\n") + "\n";
}

function xmagePrinting(entry: EngineDeckEntry): { set: string; number: string } {
  const set = entry.card.xmageSet.replace(/[^A-Za-z0-9_-]/g, "");
  const number = entry.card.xmageNumber.replace(/[^\w*+★-]/g, "");
  if (!set || !number) return XMAGE_UNKNOWN_PRINTING;
  return { set, number };
}

function xmageLine(entry: EngineDeckEntry, sideboard: boolean): string {
  const { set, number } = xmagePrinting(entry);
  // XMage uses the same naming convention as Forge for multi-face cards:
  // split "A // B", other multi-face cards by front face.
  const name = sanitizeField(entry.card.forgeName, XMAGE_FORBIDDEN);
  return `${sideboard ? "SB: " : ""}${entry.quantity} [${set}:${number}] ${name}`;
}

export function exportXMageDck(deck: EngineDeck): string {
  const name = sanitizeField(deck.name || "Deck", /[\r\n]/g) || "Deck";
  const lines = [`NAME:${name}`];
  for (const e of deck.main) lines.push(xmageLine(e, false));
  for (const e of deck.side) lines.push(xmageLine(e, true));
  return lines.join("\n") + "\n";
}

// ── Minimal parsers ──────────────────────────────────────────────────────────

export interface ParsedDckLine {
  quantity: number;
  name: string;
  set: string;
  number: string;
  sideboard: boolean;
}

export interface ParsedDck {
  name: string;
  cards: ParsedDckLine[];
}

const MAX_PARSE_LINES = 2_000;

export function parseForgeDck(text: string): ParsedDck {
  const out: ParsedDck = { name: "", cards: [] };
  let section = "";
  const lines = text.split(/\r?\n/).slice(0, MAX_PARSE_LINES);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const header = /^\[(.+)\]$/.exec(line);
    if (header) {
      section = header[1].toLowerCase();
      continue;
    }
    if (section === "metadata") {
      const m = /^Name=(.*)$/.exec(line);
      if (m) out.name = m[1].trim();
      continue;
    }
    if (section !== "main" && section !== "sideboard") continue;
    const m = /^(\d+)\s+([^|]+?)(?:\|([^|]+))?(?:\|.*)?$/.exec(line);
    if (!m) continue;
    out.cards.push({
      quantity: Number(m[1]),
      name: m[2].trim(),
      set: (m[3] ?? "").trim(),
      number: "",
      sideboard: section === "sideboard",
    });
  }
  return out;
}

const XMAGE_LINE = /^(SB:)?\s*(\d*)\s*\[([^\]:]+):([^\]:]+)\]\s*(.*?)\s*$/;

export function parseXMageDck(text: string): ParsedDck {
  const out: ParsedDck = { name: "", cards: [] };
  const lines = text.split(/\r?\n/).slice(0, MAX_PARSE_LINES);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = XMAGE_LINE.exec(line);
    if (m) {
      out.cards.push({
        quantity: m[2] ? Number(m[2]) : 1,
        name: m[5],
        set: m[3].trim(),
        number: m[4].trim(),
        sideboard: m[1] === "SB:",
      });
    } else if (line.startsWith("NAME:")) {
      out.name = line.slice(5).trim();
    }
  }
  return out;
}
