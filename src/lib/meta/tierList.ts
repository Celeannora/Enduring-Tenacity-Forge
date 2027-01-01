import type { GauntletArchetype, GauntletSnapshot } from "../engine/gauntlet";

/**
 * Turns tier-list text the user copied from a stats site into a Bo1 opponent
 * field. Nothing is fetched: the user supplies the text, and it stays on this
 * device. Tier lists carry names and numbers only, so every row still needs a
 * decklist from the bundled lists or from the user's own opponent decks.
 */

export const TIER_LIST_URL = "https://mtga.untapped.gg/constructed/standard/tier-list";

export interface TierRow { name: string; winRate: number; matches: number }
export interface TierTable { rows: TierRow[]; totalMatches: number }
export interface TierMatch { row: TierRow; share: number; deck: GauntletArchetype | null }

const PERCENT = /^(\d{1,3}(?:\.\d+)?)\s*%$/;
const NUMBER = /^(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s*([km])?$/i;
const TOTAL = /total\s+matches\D*(\d[\d.,]*(?:\s*[km]\b)?)/i;
const HEADER = /^(tier(\s+\w)?|archetypes?|decks?|deck name|names?|win\s?rate|win %|matches|games|colors?|best of (one|three)|bo[13])$/i;

function toCount(text: string): number | null {
  const m = NUMBER.exec(text.trim());
  if (!m) return null;
  const n = Number(m[1].replace(/,/g, "")) * (m[2] ? (m[2].toLowerCase() === "k" ? 1e3 : 1e6) : 1);
  return Number.isFinite(n) ? Math.round(n) : null;
}

/** Read rows of "name, win rate, matches" split by lines or tabs. Throws a user-facing message when none are found. */
export function parseTierList(text: string): TierTable {
  const totalText = TOTAL.exec(text.replace(/\s+/g, " "))?.[1];
  const tokens = text.split(/[\n\t]+/).map((t) => t.trim()).filter(Boolean);
  const rows = new Map<string, TierRow>();
  let name: string | null = null;
  let winRate: number | null = null;
  for (const token of tokens) {
    const pct = PERCENT.exec(token);
    if (pct) {
      // Keep the first percentage after a name; later ones are other columns.
      if (name && winRate === null && Number(pct[1]) <= 100) winRate = Number(pct[1]) / 100;
      continue;
    }
    const count = toCount(token);
    if (count !== null) {
      if (name && winRate !== null && count > 0) {
        const key = normalizeDeckName(name);
        if (!rows.has(key)) rows.set(key, { name, winRate, matches: count });
        name = null;
        winRate = null;
      }
      continue;
    }
    if (token.length < 3 || token.length > 80 || HEADER.test(token) || TOTAL.test(token)) continue;
    name = token;
    winRate = null;
  }
  if (rows.size === 0) {
    throw new Error("No decks found. Copy the whole tier-list table, including each deck's name, win rate and matches.");
  }
  const list = [...rows.values()];
  const listed = list.reduce((n, r) => n + r.matches, 0);
  return { rows: list, totalMatches: Math.max(listed, totalText ? toCount(totalText) ?? 0 : 0) };
}

/** Spelling-insensitive key: "Boros Dwarves" = "Boros Dwarf", "4c Reanimator" = "4-Color Reanimator". */
export function normalizeDeckName(name: string): string {
  return name.toLowerCase()
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/\([^)]*\)/g, " ")
    .replace(/\b(?:four|4)[\s-]*colou?r\b|\b4c\b/g, "4color")
    .replace(/[^a-z0-9]+/g, " ")
    .trim().split(" ")
    .map((w) => (w === "dwarves" ? "dwarf" : w === "elves" ? "elf" : w.length > 3 ? w.replace(/s$/, "") : w))
    .join(" ");
}

const mainCount = (a: GauntletArchetype) => a.main.reduce((n, c) => n + c.qty, 0);

/** Pair each row with a decklist. Earlier sources win, so pass the most trusted first. */
export function matchTierList(table: TierTable, sources: readonly (readonly GauntletArchetype[])[]): TierMatch[] {
  const byName = new Map<string, GauntletArchetype>();
  for (const source of sources) {
    for (const deck of source) {
      const key = normalizeDeckName(deck.name);
      const size = mainCount(deck);
      if (!byName.has(key) && size >= 60 && size <= 100) byName.set(key, deck);
    }
  }
  return table.rows.map((row) => ({
    row,
    share: row.matches / table.totalMatches,
    deck: byName.get(normalizeDeckName(row.name)) ?? null,
  }));
}

/**
 * The Bo1 field to test against: matched decks with the pasted shares and win
 * rates, then the remaining base decks at share 0 so they stay selectable
 * without counting toward the weighted rate.
 */
export function buildTierField(base: GauntletSnapshot, matches: readonly TierMatch[], now = new Date()): GauntletSnapshot {
  const used = new Set<string>();
  const matched: GauntletArchetype[] = [];
  for (const { row, share, deck } of matches) {
    if (!deck) continue;
    const key = normalizeDeckName(row.name);
    const inBase = base.archetypes.some((a) => a.id === deck.id);
    used.add(normalizeDeckName(deck.name));
    matched.push({
      ...deck,
      // "custom-" ids are left out of the weighted rate; these have a real share.
      id: inBase ? deck.id : `tier-${key.replace(/ /g, "-")}`,
      name: inBase ? deck.name : row.name,
      metaShare: share,
      ladderWinRate: row.winRate,
      sourceUrl: /^https?:\/\//i.test(deck.sourceUrl) ? deck.sourceUrl : TIER_LIST_URL,
      side: [],
    });
  }
  if (matched.length === 0) throw new Error("None of these decks has a decklist yet. Add at least one list first.");
  const rest = base.archetypes
    .filter((a) => !used.has(normalizeDeckName(a.name)))
    .map(({ ladderWinRate: _old, ...a }) => ({ ...a, metaShare: 0 }));
  return {
    schemaVersion: 1,
    format: "standard",
    updatedAt: now.toISOString(),
    source: "Tier list pasted by the user",
    archetypes: [...matched, ...rest],
  };
}
