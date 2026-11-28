import { useCallback, useEffect, useMemo, useState } from "react";
import gauntletJson from "../data/meta/standard-gauntlet.json";
import type { GauntletSnapshot } from "../lib/engine/gauntlet";
import type { GameRecord } from "../lib/bo3";
import type { MatchResult } from "../lib/db";
import { db } from "../lib/db";
import { deleteMatch, listMatches, logMatch, migrateLegacyBo3, summarize } from "../lib/matchLog";
import { useCustomOpponents } from "../lib/customOpponents";
import { useDeckStore } from "../store/deckStore";

const META_NAMES = (gauntletJson as GauntletSnapshot).archetypes.map((a) => a.name);

const TONE: Record<MatchResult["result"], string> = {
  win: "text-flame-light",
  loss: "text-danger-ink",
  draw: "text-ink-muted",
};
const LABEL: Record<MatchResult["result"], string> = { win: "Win", loss: "Loss", draw: "Draw" };
const pct = (w: number, n: number) => (n > 0 ? `${Math.round((w / n) * 100)}%` : "—");

/**
 * Matches you played yourself. One log: every entry updates the saved deck's
 * W/L/D record, and game-by-game detail (play/draw) is optional.
 */
export function RealMatchesPanel() {
  const deckId = useDeckStore((s) => s.activeDeckId);
  const saveCurrentDeck = useDeckStore((s) => s.saveCurrentDeck);
  const loadSavedDecks = useDeckStore((s) => s.loadSavedDecks);
  const custom = useCustomOpponents((s) => s.opponents);
  const suggestions = useMemo(() => [...new Set([...META_NAMES, ...custom.map((c) => c.name)])], [custom]);

  const [rows, setRows] = useState<MatchResult[]>([]);
  const [opponent, setOpponent] = useState("");
  const [notes, setNotes] = useState("");
  const [detail, setDetail] = useState(false);
  const [games, setGames] = useState<GameRecord[]>([{ game: 1, result: "win", onPlay: true }]);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => setRows(await listMatches(deckId)), [deckId]);
  useEffect(() => {
    void migrateLegacyBo3().then(async (n) => { if (n > 0) await loadSavedDecks(); await reload(); });
  }, [reload, loadSavedDecks]);

  const submit = async (result?: MatchResult["result"]) => {
    if (busy) return;
    setBusy(true);
    try {
      if (!(await db.savedDecks.get(deckId))) await saveCurrentDeck();
      await logMatch(deckId, { opponent, notes, ...(detail ? { games } : { result }) });
      await loadSavedDecks();
      setOpponent(""); setNotes(""); setGames([{ game: 1, result: "win", onPlay: true }]);
      await reload();
    } finally { setBusy(false); }
  };

  const remove = async (id: number) => { await deleteMatch(id); await loadSavedDecks(); await reload(); };
  const s = summarize(rows);

  return (
    <div className="space-y-4 text-ink">
      <section className="rounded-xl border border-line bg-surface-1/40 p-4" aria-labelledby="log-h">
        <h3 id="log-h" className="text-sm font-semibold">Log a match</h3>
        <p className="mb-3 text-xs text-ink-subtle">Results update this deck's record on the Home screen.</p>
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-xs text-ink-muted">
            Opponent deck
            <input className="field" list="opp-names" value={opponent} onChange={(e) => setOpponent(e.target.value)} placeholder="e.g. Azorius Control" />
            <datalist id="opp-names">{suggestions.map((n) => <option key={n} value={n} />)}</datalist>
          </label>
          <label className="flex flex-col gap-1 text-xs text-ink-muted">
            Notes (optional)
            <input className="field" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="What decided it?" />
          </label>
        </div>
        <label className="mt-3 flex items-center gap-2 text-xs text-ink-muted">
          <input type="checkbox" checked={detail} onChange={(e) => setDetail(e.target.checked)} />
          Record each game (best-of-3, on the play or draw)
        </label>
        {detail ? (
          <div className="mt-3 space-y-2">
            {games.map((g, i) => (
              <div key={g.game} className="flex flex-wrap items-center gap-2">
                <span className="w-14 text-xs text-ink-subtle">Game {g.game}</span>
                <select className="field w-auto" value={g.result} aria-label={`Game ${g.game} result`}
                  onChange={(e) => setGames(games.map((x, j) => (j === i ? { ...x, result: e.target.value as GameRecord["result"] } : x)))}>
                  <option value="win">Win</option><option value="loss">Loss</option><option value="draw">Draw</option>
                </select>
                <select className="field w-auto" value={g.onPlay ? "play" : "draw"} aria-label={`Game ${g.game} play or draw`}
                  onChange={(e) => setGames(games.map((x, j) => (j === i ? { ...x, onPlay: e.target.value === "play" } : x)))}>
                  <option value="play">On the play</option><option value="draw">On the draw</option>
                </select>
              </div>
            ))}
            <div className="flex gap-2">
              {games.length < 3 && (
                <button type="button" className="btn-secondary" onClick={() => setGames([...games, { game: (games.length + 1) as 1 | 2 | 3, result: "win", onPlay: !games[games.length - 1].onPlay }])}>Add game</button>
              )}
              <button type="button" className="btn-primary" disabled={busy} onClick={() => submit()}>Save match</button>
            </div>
          </div>
        ) : (
          <div className="mt-3 flex gap-2">
            {(["win", "loss", "draw"] as const).map((r) => (
              <button key={r} type="button" disabled={busy} onClick={() => submit(r)} className="btn-secondary flex-1">{LABEL[r]}</button>
            ))}
          </div>
        )}
      </section>

      {s.total > 0 && (
        <section className="space-y-3 rounded-xl border border-line bg-surface-1/40 p-4" aria-labelledby="rec-h">
          <h3 id="rec-h" className="text-sm font-semibold">Record</h3>
          <dl className="grid grid-cols-2 gap-2 text-center sm:grid-cols-4">
            {[
              ["Matches", `${s.wins}–${s.losses}${s.draws ? `–${s.draws}` : ""}`],
              ["Match win rate", pct(s.wins, s.total)],
              ["On the play", s.onPlay.games ? `${pct(s.onPlay.wins, s.onPlay.games)} of ${s.onPlay.games}` : "—"],
              ["On the draw", s.onDraw.games ? `${pct(s.onDraw.wins, s.onDraw.games)} of ${s.onDraw.games}` : "—"],
            ].map(([k, v]) => (
              <div key={k} className="rounded-lg border border-line bg-surface-1 p-2">
                <dt className="text-xs text-ink-subtle">{k}</dt>
                <dd className="text-base font-semibold tabular-nums">{v}</dd>
              </div>
            ))}
          </dl>
          {s.total < 10 && <p className="text-xs text-ink-subtle">{s.total} match{s.total === 1 ? "" : "es"} is too few to judge a win rate; treat these as notes.</p>}
          {s.byOpponent.length > 1 && (
            <table className="w-full text-sm">
              <thead className="text-xs text-ink-muted"><tr><th className="py-1 text-left font-medium">Opponent</th><th className="text-right font-medium">W–L–D</th><th className="text-right font-medium">Win rate</th></tr></thead>
              <tbody>
                {s.byOpponent.map((o) => (
                  <tr key={o.opponent} className="border-t border-line">
                    <td className="py-1.5">{o.opponent}</td>
                    <td className="text-right tabular-nums">{o.wins}–{o.losses}–{o.draws}</td>
                    <td className="text-right tabular-nums">{pct(o.wins, o.total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <ul className="space-y-1.5">
            {rows.slice(0, 20).map((m) => (
              <li key={m.id} className="flex items-start justify-between gap-2 rounded-lg border border-line bg-surface-1 px-3 py-2">
                <div className="min-w-0">
                  <p className="truncate text-sm"><span className={`mr-2 font-semibold ${TONE[m.result]}`}>{LABEL[m.result]}</span>vs {m.opponent}</p>
                  <p className="text-xs text-ink-subtle">
                    {new Date(m.playedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
                    {m.games?.length ? ` · games ${m.games.map((g) => g.result[0].toUpperCase()).join("")}` : ""}
                    {m.notes ? ` · ${m.notes}` : ""}
                  </p>
                </div>
                <button type="button" className="shrink-0 text-xs text-ink-subtle hover:text-ink" aria-label={`Delete match vs ${m.opponent}`} onClick={() => m.id !== undefined && remove(m.id)}>Delete</button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
