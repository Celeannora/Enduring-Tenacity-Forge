/** Shared, streaming Scryfall JSONL loader for generation and championship. */
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { preferPrinting, printingSupport, type CardPlatform } from "../src/lib/cardPrinting";
import { FORMAT_RULES, getCardLegality, type ConstructedFormat } from "../src/lib/formats";
import { isImportEligible, toCardRecord } from "../src/lib/scryfall";
import type { CardRecord, ScryfallCard } from "../src/lib/types";

export interface CardIndex {
  format: ConstructedFormat;
  platform: CardPlatform;
  asOf: string;
  /** Includes nonlegal records for diagnostics. Never use as the generation pool. */
  byName: Map<string, CardRecord>;
  profilePool: CardRecord[];
  formatPool: CardRecord[];
  hasName(name: string): boolean;
  resolve(name: string): CardRecord;
}

export function parseFormat(value: string): ConstructedFormat {
  const format = value.toLowerCase();
  if (!Object.hasOwn(FORMAT_RULES, format)) throw new Error(`Unknown format: ${value}`);
  return format as ConstructedFormat;
}

type RawCard = ScryfallCard & { printed_name?: string; flavor_name?: string };
const isText = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0 && !/[\r\n]/.test(value);
const isDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;

function parseCard(line: string): RawCard | undefined {
  const raw = JSON.parse(line) as RawCard;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("expected a card object");
  // Double-sided display printings have no single Oracle identity.
  if (raw.layout === "reversible_card" && !raw.oracle_id) return;
  for (const key of ["id", "oracle_id", "name", "lang", "layout", "type_line", "set"] as const) {
    if (!isText(raw[key])) throw new Error(`missing or invalid ${key}`);
  }
  if (!isImportEligible(raw)) return;
  if (!Number.isFinite(raw.cmc) || raw.cmc < 0) throw new Error("invalid cmc");
  if (!Array.isArray(raw.color_identity) || !raw.color_identity.every(c => isText(c) && /^[WUBRG]$/.test(c))) {
    throw new Error("invalid color_identity");
  }
  if (raw.legalities !== undefined && (!raw.legalities || typeof raw.legalities !== "object" ||
    Array.isArray(raw.legalities) || !Object.values(raw.legalities).every(v => isText(v) && /^(legal|banned|restricted|not_legal)$/.test(v)))) {
    throw new Error("invalid legalities");
  }
  for (const key of ["games", "colors", "keywords", "produced_mana"] as const) {
    const values = raw[key];
    if (values !== undefined && (!Array.isArray(values) || !values.every(isText))) throw new Error(`invalid ${key}`);
  }
  if (raw.arena_id != null && (!Number.isSafeInteger(raw.arena_id) || raw.arena_id <= 0)) throw new Error("invalid arena_id");
  if (raw.released_at !== undefined && !isDate(raw.released_at)) throw new Error("invalid released_at");
  if (raw.collector_number != null && !isText(raw.collector_number)) throw new Error("invalid collector_number");
  if (raw.card_faces !== undefined && (!Array.isArray(raw.card_faces) ||
    !raw.card_faces.every(f => f && typeof f === "object" && isText(f.name)))) throw new Error("invalid card_faces");
  return raw;
}

async function readRows(path: string, consume: (raw: RawCard) => void): Promise<void> {
  const input = createReadStream(path);
  const lines = createInterface({ input, crlfDelay: Infinity });
  let lineNumber = 0;
  let seen = 0;
  try {
    for await (const line of lines) {
      lineNumber++;
      if (!line.trim()) continue;
      try {
        const raw = parseCard(line.trim());
        if (!raw) continue;
        consume(raw);
        seen++;
      } catch (error) {
        const reason = error instanceof SyntaxError ? "invalid JSON" : (error as Error).message;
        throw new Error(`${path}:${lineNumber}: ${reason}`);
      }
    }
  } finally {
    lines.close();
    input.destroy();
  }
  if (!seen) throw new Error(`${path}: no eligible English cards in JSONL input`);
}

const nameKey = (name: string) => name.trim().normalize("NFD").replace(/\p{M}/gu, "")
  .replace(/[’‘]/g, "'").replace(/\s*\/\/\s*/g, " // ").toLowerCase();

export async function loadCardIndex(
  jsonlPath: string | undefined, formatValue: string, platform: CardPlatform = "any",
  asOf = new Date().toISOString().slice(0, 10), printingsPath?: string,
): Promise<CardIndex> {
  const format = parseFormat(formatValue);
  if (!isDate(asOf)) throw new Error(`Invalid printing cutoff date: ${asOf}`);
  const legalityKey = FORMAT_RULES[format].scryfallLegalityKey;
  const selected = new Map<string, CardRecord>();
  const aliases = new Map<string, { id: string | null; priority: number }>();
  const originalNames = new Set<string>();
  function alias(name: string | undefined, id: string, priority: number) {
    if (!isText(name)) return;
    originalNames.add(name);
    const key = nameKey(name);
    const prev = aliases.get(key);
    if (!prev || prev.priority < priority) aliases.set(key, { id, priority });
    else if (prev.priority === priority && prev.id !== id) prev.id = null;
  }

  let hasLegality = false;
  function add(raw: RawCard, supplemental: boolean) {
    const id = raw.oracle_id;
    const previous = selected.get(id);
    // An optional printing catalog must never introduce new cards, change
    // legality or resurrect banned cards from a different snapshot.
    if (supplemental && !previous) return;
    const legality = raw.legalities?.[legalityKey];
    if (previous && getCardLegality(previous, format) !== legality) {
      if (supplemental) return;
      throw new Error(`conflicting ${format} legality for ${raw.name} (${id})`);
    }
    if (legality !== undefined) hasLegality = true;
    alias(raw.name, id, 3);
    alias(raw.name.split(" // ")[0], id, 2);
    for (const row of [raw, raw.card_faces?.[0]]) {
      if (!row) continue;
      if ("printed_name" in row && typeof row.printed_name === "string") alias(row.printed_name, id, 1);
      if ("flavor_name" in row && typeof row.flavor_name === "string") alias(row.flavor_name, id, 1);
    }
    if (supplemental && legality !== "legal") return;
    const record = toCardRecord(raw, new Date(0).toISOString());
    if (!previous || preferPrinting(record, previous, asOf)) selected.set(id, record);
  }
  if (jsonlPath !== undefined) {
    await readRows(jsonlPath, raw => add(raw, false));
    if (!hasLegality) throw new Error(`${jsonlPath}: no explicit ${legalityKey} legality data for ${format}`);
    if (printingsPath !== undefined) await readRows(printingsPath, raw => add(raw, true));
  }

  const byName = new Map<string, CardRecord>();
  for (const name of originalNames) {
    const id = aliases.get(nameKey(name))?.id;
    if (id) byName.set(name, selected.get(id)!);
  }
  const profilePool: CardRecord[] = [];
  const formatPool: CardRecord[] = [];
  function unavailable(card: CardRecord): string | undefined {
    const support = printingSupport(card, asOf);
    if (card.releasedAt && card.releasedAt > asOf && support === "unavailable") return `unreleased as of ${asOf}`;
    if (platform === "arena" && support === "unavailable") return "no released Arena printing in the supplied data";
  }
  for (const card of selected.values()) {
    if (getCardLegality(card, format) !== "legal") continue;
    profilePool.push(card);
    if (!unavailable(card)) formatPool.push(card);
  }
  function resolve(name: string): CardRecord {
    const match = aliases.get(nameKey(name));
    if (!match) throw new Error(`Unknown card: ${name}`);
    if (!match.id) throw new Error(`Ambiguous card name: ${name}; specify the full name`);
    const card = selected.get(match.id)!;
    const legality = getCardLegality(card, format);
    if (legality !== "legal") throw new Error(`${name} is not legal in ${format} (${legality ?? "unknown"})`);
    const reason = unavailable(card);
    if (reason) throw new Error(`${name}: ${reason}; supply a compatible --printings-jsonl catalog`);
    return card;
  }
  return { format, platform, asOf, byName, formatPool, profilePool, hasName: name => aliases.has(nameKey(name)), resolve };
}
