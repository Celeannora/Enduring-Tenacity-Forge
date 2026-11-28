import { useEffect, useMemo, useRef, useState } from "react";
import gauntletJson from "../data/meta/standard-gauntlet.json";
import { db } from "../lib/db";
import type { CardRecord } from "../lib/types";
import {
  DEFAULT_ENGINE_SETTINGS,
  SidecarEngine,
  defaultOpponents,
  fetchEngineSession,
  resolveGauntletDecks,
  runGauntlet,
  summarizeGauntlet,
  toEngineDeck,
  type EngineCapabilities,
  type EngineSession,
  type EngineSupport,
  type GauntletProgress,
  type GauntletSnapshot,
  type MatchupOutcome,
} from "../lib/engine";
import { useDeckStore, useMainboardEntries, useSideboardEntries } from "../store/deckStore";

const GAUNTLET = gauntletJson as GauntletSnapshot;
const BASE_URL = DEFAULT_ENGINE_SETTINGS.baseUrl;
const GAMES_CHOICES = [4, 10, 20, 50, 100];

/** Card lookup for gauntlet lists: exact names, then "Front // Back" for front-face names. */
async function lookupCards(names: string[]): Promise<CardRecord[]> {
  const exact = await db.cards.where("name").anyOf(names).toArray();
  const have = new Set(exact.map((c) => c.name));
  const missing = names.filter((n) => !have.has(n));
  const faces = await Promise.all(missing.map((n) => db.cards.where("name").startsWith(`${n} // `).limit(4).toArray()));
  return [...exact, ...faces.flat()].filter((c) => c.lang === "en" || !c.lang);
}

const pct = (n: number | null | undefined) => (n === null || n === undefined ? "n/a" : `${(n * 100).toFixed(0)}%`);
const range = (ci: [number, number] | null) => (ci ? `${pct(ci[0])} to ${pct(ci[1])}` : "");

type EngineState =
  | { kind: "offline"; message: string }
  | { kind: "loading"; message: string }
  | { kind: "ready"; session: EngineSession; caps: EngineCapabilities }
  | { kind: "failed"; message: string };

export function ForgeSimPanel() {
  const mainEntries = useMainboardEntries();
  const sideEntries = useSideboardEntries();
  const deckName = useDeckStore((s) => s.deckName);

  const [engineState, setEngineState] = useState<EngineState>({ kind: "offline", message: "Looking for the local Forge engine..." });
  const [selected, setSelected] = useState<string[]>(() => defaultOpponents(GAUNTLET.archetypes, 8));
  const [games, setGames] = useState(10);
  const [aiProfile, setAiProfile] = useState("Default");
  const [support, setSupport] = useState<EngineSupport[] | null>(null);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<GauntletProgress | null>(null);
  const [results, setResults] = useState<MatchupOutcome[]>([]);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  // Poll the bundled bridge until it is ready; keep polling slowly while offline.
  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      let next = 3000;
      try {
        const session = await fetchEngineSession(BASE_URL);
        if (session.state === "ready") {
          const caps = await new SidecarEngine(session.engine, { baseUrl: BASE_URL, token: session.token }).capabilities();
          if (!stop) setEngineState({ kind: "ready", session, caps });
          next = 15000;
        } else if (session.state === "loading") {
          if (!stop) setEngineState({ kind: "loading", message: session.message || "Forge is loading its card database..." });
          next = 1500;
        } else if (!stop) setEngineState({ kind: "failed", message: session.message });
      } catch {
        if (!stop) setEngineState({ kind: "offline", message: "The Forge engine is not running. Start the app with \"Setup and Play.cmd\" to enable simulated playtesting." });
      }
      if (!stop) timer = setTimeout(tick, next);
    };
    void tick();
    return () => { stop = true; if (timer) clearTimeout(timer); };
  }, []);

  // Keyed on the token so the 15-second status poll does not rebuild the client.
  const token = engineState.kind === "ready" ? engineState.session.token : null;
  const engineId = engineState.kind === "ready" ? engineState.session.engine : null;
  const engine = useMemo(
    () => (token && engineId ? new SidecarEngine(engineId, { baseUrl: BASE_URL, token }) : null),
    [token, engineId],
  );
  const profiles = engineState.kind === "ready" ? engineState.caps.aiProfiles.filter((p) => !p.startsWith("Random")) : [];

  const myDeck = useMemo(
    () => toEngineDeck({
      name: deckName || "My deck",
      mainboard: mainEntries.map((e) => ({ quantity: e.quantity, card: e.card })),
      sideboard: sideEntries.map((e) => ({ quantity: e.quantity, card: e.card })),
    }),
    [mainEntries, sideEntries, deckName],
  );
  const mainCount = mainEntries.reduce((n, e) => n + e.quantity, 0);

  // Re-check card support whenever the deck changes and the engine is up.
  useEffect(() => {
    setSupport(null);
    if (!engine || myDeck.main.length === 0) return;
    const ctrl = new AbortController();
    engine.checkDeck(myDeck, ctrl.signal).then(setSupport).catch(() => setSupport(null));
    return () => ctrl.abort();
  }, [engine, myDeck]);

  const unsupported = support?.filter((s) => !s.supported) ?? [];
  const poor = support?.filter((s) => s.aiPlayable === "poor") ?? [];
  const nameOf = (oracleId: string) => [...myDeck.main, ...myDeck.side].find((e) => e.card.oracleId === oracleId)?.card.name ?? oracleId;

  const start = async () => {
    if (!engine || running) return;
    setError(null);
    setResults([]);
    setRunning(true);
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    try {
      const chosen = GAUNTLET.archetypes.filter((a) => selected.includes(a.id));
      const decks = await resolveGauntletDecks(chosen, lookupCards);
      await runGauntlet(engine, myDeck, chosen.map((a) => ({ archetype: a, deck: decks.get(a.id)! })), {
        games,
        seed: Math.floor(Math.random() * 0xffffffff) >>> 0,
        aiProfile,
        signal: ctrl.signal,
        onProgress: setProgress,
        onMatchup: (o) => setResults((r) => [...r, o]),
      });
    } catch (e) {
      if ((e as Error).name !== "AbortError") setError((e as Error).message);
    } finally {
      setRunning(false);
      setProgress(null);
      abortRef.current = null;
    }
  };

  const summary = summarizeGauntlet(results);
  // Measured seconds per game from finished matchups; real Standard decks typically take 15-40 s per game.
  const measured = results.reduce((acc, o) => ({ ms: acc.ms + o.run.durationMs, games: acc.games + o.run.games }), { ms: 0, games: 0 });
  const secPerGame = measured.games > 0 ? measured.ms / measured.games / 1000 : 25;
  const estimateMin = Math.max(1, Math.round((selected.length * games * secPerGame) / 60));
  const toggle = (id: string) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));

  return (
    <div className="space-y-5 text-zinc-100">
      <div>
        <h2 className="text-lg font-semibold">Forge Simulation</h2>
        <p className="mt-1 text-xs text-zinc-500">
          Forge's AI plays your deck against current Standard lists. Results are AI-vs-AI evidence, not human win rates.
        </p>
      </div>

      <div className="rounded-lg border border-zinc-800 bg-zinc-950 p-3 text-sm" role="status" aria-live="polite">
        {engineState.kind === "ready" ? (
          <span className="text-teal-300">Forge {engineState.caps.engineVersion} is ready.</span>
        ) : engineState.kind === "loading" ? (
          <span className="text-amber-300">{engineState.message}</span>
        ) : engineState.kind === "failed" ? (
          <span className="text-red-300">{engineState.message}</span>
        ) : (
          <span className="text-zinc-400">{engineState.message}</span>
        )}
      </div>

      {engineState.kind === "ready" && (
        <>
          <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 space-y-2 text-sm">
            <p className="font-medium">Your deck: {mainCount} main-deck cards</p>
            {mainCount < 40 && <p className="text-amber-300">Add or generate a deck first.</p>}
            {support && unsupported.length === 0 && poor.length === 0 && <p className="text-teal-300">Forge supports every card in this deck.</p>}
            {unsupported.length > 0 && (
              <p className="text-red-300">Forge does not have: {unsupported.map((s) => nameOf(s.oracleId)).join(", ")}. These cards are left out of the simulation and results are withheld.</p>
            )}
            {poor.length > 0 && <p className="text-amber-300">Forge's AI plays these poorly: {poor.map((s) => nameOf(s.oracleId)).join(", ")}.</p>}
          </div>

          <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 space-y-3 text-sm">
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-2">
                Games per matchup
                <select className="rounded bg-zinc-900 px-2 py-1" value={games} disabled={running} onChange={(e) => setGames(Number(e.target.value))}>
                  {GAMES_CHOICES.map((n) => <option key={n} value={n}>{n}</option>)}
                </select>
              </label>
              <label className="flex items-center gap-2">
                AI
                <select className="rounded bg-zinc-900 px-2 py-1" value={aiProfile} disabled={running} onChange={(e) => setAiProfile(e.target.value)}>
                  {profiles.map((p) => <option key={p} value={p}>{p}</option>)}
                </select>
              </label>
            </div>
            <fieldset>
              <legend className="mb-1 text-xs text-zinc-500">Opponents (MTGGoldfish Standard, {GAUNTLET.updatedAt.slice(0, 10)})</legend>
              <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
                {GAUNTLET.archetypes.map((a) => (
                  <label key={a.id} className="flex items-center gap-2">
                    <input type="checkbox" checked={selected.includes(a.id)} disabled={running} onChange={() => toggle(a.id)} />
                    <span className="truncate">{a.name}</span>
                    <span className="ml-auto tabular-nums text-zinc-500">{pct(a.metaShare)}</span>
                  </label>
                ))}
              </div>
            </fieldset>
            <p className="text-xs text-zinc-500">
              About {estimateMin} minute{estimateMin === 1 ? "" : "s"} for {selected.length * games} games{measured.games > 0 ? " at this computer's measured speed" : ""}. You can keep building while it runs.
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                className="rounded bg-teal-700 px-3 py-1.5 font-medium text-white hover:bg-teal-600 disabled:opacity-50"
                disabled={running || mainCount < 40 || selected.length === 0}
                onClick={() => void start()}
              >
                Run {selected.length} matchup{selected.length === 1 ? "" : "s"}
              </button>
              {running && (
                <button type="button" className="rounded bg-zinc-800 px-3 py-1.5 hover:bg-zinc-700" onClick={() => abortRef.current?.abort()}>
                  Cancel
                </button>
              )}
            </div>
            {progress && (
              <p className="text-zinc-400" aria-live="polite">
                Matchup {progress.matchupIndex + 1} of {progress.matchupCount} ({GAUNTLET.archetypes.find((a) => a.id === progress.archetypeId)?.name}):
                game {Math.min(progress.gamesCompleted + 1, progress.gamesTotal)} of {progress.gamesTotal}
              </p>
            )}
            {error && <p className="text-red-300">{error}</p>}
          </div>

          {results.length > 0 && (
            <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 space-y-3 text-sm">
              <div className="grid grid-cols-3 gap-2">
                <div className="rounded-lg bg-zinc-900 p-3 text-center">
                  <p className="text-xs text-zinc-500">Meta-weighted win rate</p>
                  <p className="text-lg font-semibold tabular-nums">{pct(summary.weightedWinRate)}</p>
                  <p className="text-xs text-zinc-500">{range(summary.ci95)}</p>
                </div>
                <div className="rounded-lg bg-zinc-900 p-3 text-center">
                  <p className="text-xs text-zinc-500">Matchups</p>
                  <p className="text-lg font-semibold tabular-nums">{summary.matchups}</p>
                </div>
                <div className="rounded-lg bg-zinc-900 p-3 text-center">
                  <p className="text-xs text-zinc-500">Field covered</p>
                  <p className="text-lg font-semibold tabular-nums">{pct(summary.coveredShare)}</p>
                </div>
              </div>
              <table className="w-full text-left">
                <thead className="whitespace-nowrap text-xs text-zinc-500">
                  <tr><th className="py-1">Opponent</th><th>Record</th><th>Win rate</th><th>95% range</th><th>Confidence</th></tr>
                </thead>
                <tbody>
                  {results.map((o) => (
                    <tr key={o.archetypeId} className="border-t border-zinc-800 align-top">
                      <td className="py-1">{o.name}</td>
                      <td className="tabular-nums">{o.run.wins}-{o.run.losses}{o.run.draws + o.run.timeouts > 0 ? `-${o.run.draws + o.run.timeouts}` : ""}</td>
                      <td className="tabular-nums">{pct(o.run.winRate)}</td>
                      <td className="tabular-nums text-zinc-400">{range(o.run.ci95)}</td>
                      <td title={o.assessment.reasons.join(" ")}>
                        {o.assessment.status === "ok" ? <span className="text-teal-300">Good</span>
                          : o.assessment.status === "low_confidence" ? <span className="text-amber-300">Low</span>
                          : <span className="text-red-300">Withheld</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="text-xs text-zinc-500">Hover a confidence label for the reason. 30 or more decided games per matchup are needed for a Good rating.</p>
            </div>
          )}
        </>
      )}
    </div>
  );
}
