/**
 * matchLog.ts — One log for real (human-played) matches.
 *
 * There used to be two: the "Match log" (db.matchResults, which kept the saved
 * deck's W/L/D badge in sync) and the "Best-of-3 tracker" (JSON in db.meta
 * under "bo3_matches", which never touched the badge). Every match now goes
 * through db.matchResults, optionally with game-by-game detail, and the deck
 * record is adjusted on both add and delete. Old Bo3 records are migrated once.
 */
import { db, type MatchResult } from "./db";
import { calcMatchResult, type GameRecord, type MatchRecord } from "./bo3";

type Result = MatchResult["result"];
const delta = (r: Result, sign: 1 | -1) => ({
  wins: r === "win" ? sign : 0,
  losses: r === "loss" ? sign : 0,
  draws: r === "draw" ? sign : 0,
});

async function bumpRecord(deckId: string, r: Result, sign: 1 | -1) {
  const saved = await db.savedDecks.get(deckId);
  if (!saved) return;
  const d = delta(r, sign);
  await db.savedDecks.update(deckId, {
    wins: Math.max(0, saved.wins + d.wins),
    losses: Math.max(0, saved.losses + d.losses),
    draws: Math.max(0, saved.draws + d.draws),
  });
}

export interface NewMatch {
  opponent: string;
  notes?: string;
  /** Either a single result, or games from which the match result is derived. */
  result?: Result;
  games?: GameRecord[];
}

export async function logMatch(deckId: string, m: NewMatch): Promise<MatchResult> {
  const games = m.games && m.games.length > 0 ? m.games : undefined;
  const result: Result = games ? calcMatchResult(games) : (m.result ?? "draw");
  const row: MatchResult = {
    deckId,
    opponent: m.opponent.trim() || "Unknown",
    result,
    notes: (m.notes ?? "").trim(),
    playedAt: Date.now(),
    ...(games ? { games } : {}),
  };
  row.id = await db.matchResults.add(row);
  await bumpRecord(deckId, result, 1);
  return row;
}

export async function deleteMatch(id: number): Promise<void> {
  const row = await db.matchResults.get(id);
  if (!row) return;
  await db.matchResults.delete(id);
  await bumpRecord(row.deckId, row.result, -1);
}

export async function listMatches(deckId: string): Promise<MatchResult[]> {
  const rows = await db.matchResults.where("deckId").equals(deckId).toArray();
  return rows.sort((a, b) => b.playedAt - a.playedAt);
}

const LEGACY_KEY = "bo3_matches";

/** Move old Best-of-3 tracker records into the one log. Safe to call repeatedly. */
export async function migrateLegacyBo3(): Promise<number> {
  const row = await db.meta.get(LEGACY_KEY);
  if (!row) return 0;
  let old: MatchRecord[] = [];
  try { old = JSON.parse(row.value) as MatchRecord[]; } catch { old = []; }
  for (const r of old) {
    const games = (r.games ?? []).slice(0, 3);
    const result = games.length ? calcMatchResult(games) : r.matchResult;
    await db.matchResults.add({
      deckId: r.deckId,
      opponent: r.opponentArchetype || "Unknown",
      result,
      notes: "",
      playedAt: Date.parse(r.date) || Date.now(),
      ...(games.length ? { games } : {}),
    });
    await bumpRecord(r.deckId, result, 1);
  }
  await db.meta.delete(LEGACY_KEY);
  return old.length;
}

export interface MatchSummary {
  wins: number;
  losses: number;
  draws: number;
  total: number;
  /** Games with on-play/draw detail. */
  games: number;
  onPlay: { games: number; wins: number };
  onDraw: { games: number; wins: number };
  byOpponent: { opponent: string; wins: number; losses: number; draws: number; total: number }[];
}

export function summarize(rows: readonly MatchResult[]): MatchSummary {
  const s: MatchSummary = { wins: 0, losses: 0, draws: 0, total: rows.length, games: 0, onPlay: { games: 0, wins: 0 }, onDraw: { games: 0, wins: 0 }, byOpponent: [] };
  const by = new Map<string, MatchSummary["byOpponent"][number]>();
  for (const r of rows) {
    if (r.result === "win") s.wins++; else if (r.result === "loss") s.losses++; else s.draws++;
    const key = r.opponent || "Unknown";
    const o = by.get(key) ?? { opponent: key, wins: 0, losses: 0, draws: 0, total: 0 };
    o.total++;
    if (r.result === "win") o.wins++; else if (r.result === "loss") o.losses++; else o.draws++;
    by.set(key, o);
    for (const g of r.games ?? []) {
      s.games++;
      const side = g.onPlay ? s.onPlay : s.onDraw;
      side.games++;
      if (g.result === "win") side.wins++;
    }
  }
  s.byOpponent = [...by.values()].sort((a, b) => b.total - a.total || a.opponent.localeCompare(b.opponent));
  return s;
}
