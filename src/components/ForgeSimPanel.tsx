import type { CardRecord } from "../lib/types";
import { useEffect, useMemo, useRef, useState } from "react";
import { lookupCards } from "../lib/cardLookup";
import { db } from "../lib/db";
import {
  DEFAULT_ENGINE_SETTINGS,
  SidecarEngine,
  defaultOpponents,
  fetchEngineSession,
  getGauntletSnapshot,
  loadTestSpeed,
  lowMemoryFor,
  parallelSpeedup,
  PER_GAME_TIMEOUT_CHOICES,
  resolveEngineCount,
  resolveGauntletDecks,
  resolveGauntletMode,
  saveTestSpeed,
  runGauntlet,
  summarizeGauntlet,
  toEngineDeck,
  type EngineCapabilities,
  type EnginePoolStatus,
  type TestSpeedSettings,
  type EngineSession,
  type EngineSupport,
  type GauntletArchetype,
  type GauntletMode,
  type MatchupOutcome,
} from "../lib/engine";
import { useDeckStore, useMainboardEntries, useSideboardEntries, type DeckState } from "../store/deckStore";
import { IconAlert, IconCheck, IconChevron, IconClose, IconPlus } from "./ui/icons";
import { appLog } from "../lib/appLog";
import { MatchReview } from "./MatchReview";
import { DeckTuner } from "./DeckTuner";
import { AddOpponentDialog, OpponentDeckDialog } from "./OpponentDecks";
import { useCustomOpponents, isCustomOpponent } from "../lib/customOpponents";
import { deckSignature, useTestStore, type Scope, type RunSummary, type TrialChange } from "../store/testStore";
import { DEFAULT_TUNER_SETTINGS, extractGames, reportFromRuns, type EvidenceRun } from "../lib/feedback/deckFeedback";
import { compareRates, failedAdds, useEvidence } from "../lib/feedback/evidenceLedger";
import { DEFAULT_AUTOLOOP, runAutoLoop, type AutoLoopEvent, type AutoLoopOptions, type AutoLoopResult } from "../lib/autoloop/autoloop";
import { completeMeasurement, measurementFromMatchups, type Measurement, type PromotionDecision } from "../lib/autoloop/promotion";
import { buildCandidates } from "../lib/autoloop/candidates";
import { applyTrialChanges, effectiveSeed, optimizeDeckChampionship, runMultiSeedChampionship } from "../lib/autoloop/championship";
import type { OpponentArchetypeSummary } from "../lib/autoloop/packages";
import { parseDecklistText } from "../lib/deckParser";
import { AutoImprovePanel } from "./AutoImprovePanel";
import {
  ChampionshipPanel,
  type ChampionshipOptimizeConfig,
  type ChampionshipRunConfig,
  type ResolvedVariantExport,
} from "./ChampionshipPanel";
import { validateDeck, type DeckEntry } from "../lib/legality";

const BASE_URL = DEFAULT_ENGINE_SETTINGS.baseUrl;
/** Measured seconds per game on this computer, remembered between visits. */
const SPEED_KEY = "etf-forge-speed-v1";
const DEFAULT_SEC_PER_GAME = 6;
function loadSpeed(): number {
  try { const v = Number(JSON.parse(localStorage.getItem(SPEED_KEY) ?? "null")?.secPerGame); return v > 0.5 && v < 120 ? v : DEFAULT_SEC_PER_GAME; } catch { return DEFAULT_SEC_PER_GAME; }
}
function saveSpeed(sec: number) {
  try { localStorage.setItem(SPEED_KEY, JSON.stringify({ secPerGame: sec, at: Date.now() })); } catch { /* ignore */ }
}
/** Matchups can finish out of order when several engines run; keep the opponent order. */
const inOrder = (list: readonly MatchupOutcome[], order: readonly { id: string }[]) =>
  [...list].sort((a, b) => order.findIndex((x) => x.id === a.archetypeId) - order.findIndex((x) => x.id === b.archetypeId));
const toMatchupGames = (o: MatchupOutcome) => ({
  archetypeId: o.archetypeId, name: o.name, metaShare: o.metaShare,
  games: o.run.gameRecords?.filter((game) => !game.review?.truncated) ?? [],
});
const deckRecord = (entries: readonly DeckEntry[]) => Object.fromEntries(entries.filter((e) => e.board === "main").map((e) => [e.card.oracleId, e.quantity]));
/** Deck edits replace the entries/pins arrays in the store. Ignore unrelated saves. */
function sameEditor(a: DeckState, b: DeckState) {
  return a.activeDeckId === b.activeDeckId && a.entries === b.entries && a.pins === b.pins &&
    a.format === b.format && a.deckName === b.deckName;
}

function checkEditor(start: DeckState, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!sameEditor(start, useDeckStore.getState())) {
    throw new Error("The active deck changed during testing. No changes were applied.");
  }
}

/** Atomic validation preserves deck identity, pins, and a single exact undo snapshot. */
function applyList(entries: DeckEntry[], name?: string) {
  const state = useDeckStore.getState();
  const checked = state.applyGeneratedDeck(entries, state.format, name);
  if (!checked.legal) throw new Error(checked.violations.map((v) => v.message).join(" "));
  return useDeckStore.getState();
}

function useListUndo() {
  const [applied, setApplied] = useState<DeckState | null>(null);
  const canRestore = useDeckStore((s) => !!applied && sameEditor(applied, s) && !!s.previousVersion);
  const restore = () => {
    const current = useDeckStore.getState();
    if (!applied || !sameEditor(applied, current) || useTestStore.getState().running) return;
    current.restorePreviousVersion();
    setApplied(null);
  };
  return { canRestore, restore, setApplied };
}

function saveChallenge(start: DeckState, finalist: DeckEntry[], decision: PromotionDecision) {
  const original = start.entries.filter((e) => e.board === "main");
  const before = deckRecord(original), after = deckRecord(finalist);
  const cards = new Map([...original, ...finalist].map(({ card }) => [card.oracleId, card.name]));
  const changes = Array.from(cards, ([oracleId, name]) => ({
    oracleId, name, delta: (after[oracleId] ?? 0) - (before[oracleId] ?? 0),
  })).filter((c) => c.delta !== 0);
  const { base, variant, diff, ci95, status } = decision;
  useEvidence.getState().addTrial(start.activeDeckId, {
    at: Date.now(), changes, diff, ci95,
    base: { wins: base.wins, losses: base.losses },
    variant: { wins: variant.wins, losses: variant.losses },
    outcome: status === "promoted" ? "kept" : status === "rejected" ? "reverted" : "inconclusive",
    promotion: {
      baseSignature: deckSignature(original), variantSignature: deckSignature(finalist),
      sideSignature: deckSignature(start.entries.filter((e) => e.board === "side")), decision,
    },
  });
}

const pct = (n: number | null | undefined) => (n === null || n === undefined ? "n/a" : `${(n * 100).toFixed(0)}%`);
const range = (ci: [number, number] | null) => (ci ? `${pct(ci[0])} to ${pct(ci[1])}` : "");

type PresetId = "quick" | "top8" | "full";
interface PresetValues { opponents: number; games: number }
const DEFAULT_FIELD_SIZE = getGauntletSnapshot("bo3").archetypes.length;
/** Starting quantities for each preset; the user can change them and the change is remembered. */
const PRESET_DEFAULTS: Record<PresetId, PresetValues> = {
  quick: { opponents: 5, games: 12 },
  top8: { opponents: 8, games: 20 },
  full: { opponents: DEFAULT_FIELD_SIZE, games: 20 },
};
const PRESETS_KEY = "etf-scope-defaults-v1";
const MAX_GAMES = 200;
const clampInt = (v: unknown, lo: number, hi: number, fallback: number) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
};
function loadPresets(): Record<PresetId, PresetValues> {
  try {
    const raw = JSON.parse(localStorage.getItem(PRESETS_KEY) ?? "null") as Partial<Record<PresetId, Partial<PresetValues>>> | null;
    const out = { ...PRESET_DEFAULTS };
    for (const id of Object.keys(PRESET_DEFAULTS) as PresetId[]) {
      out[id] = {
        opponents: clampInt(raw?.[id]?.opponents, 1, DEFAULT_FIELD_SIZE, PRESET_DEFAULTS[id].opponents),
        games: clampInt(raw?.[id]?.games, 1, MAX_GAMES, PRESET_DEFAULTS[id].games),
      };
    }
    return out;
  } catch { return PRESET_DEFAULTS; }
}
function scopeList(p: Record<PresetId, PresetValues>, fieldSize: number): { id: Scope; label: string; blurb: string; opponents: number; games: number }[] {
  const fullOpp = Math.min(p.full.opponents, fieldSize);
  return [
    { id: "quick", label: "Quick check", blurb: `Top ${Math.min(p.quick.opponents, fieldSize)} deck${p.quick.opponents === 1 ? "" : "s"}, ${p.quick.games} games each. Enough to spot a clear problem.`, opponents: Math.min(p.quick.opponents, fieldSize), games: p.quick.games },
    { id: "top8", label: `Top ${Math.min(p.top8.opponents, fieldSize)} decks`, blurb: `The ${Math.min(p.top8.opponents, fieldSize)} most played decks, ${p.top8.games} games each.`, opponents: Math.min(p.top8.opponents, fieldSize), games: p.top8.games },
    { id: "full", label: fullOpp >= fieldSize ? "Full field" : `Top ${fullOpp} (large)`, blurb: `${fullOpp >= fieldSize ? `All ${fieldSize} decks` : `The ${fullOpp} most played decks`}, ${p.full.games} games each. Runs in the background.`, opponents: fullOpp, games: p.full.games },
    { id: "custom", label: "Custom", blurb: "Pick opponents and games per matchup yourself.", opponents: 0, games: 0 },
  ];
}

type Verdict = "favored" | "behind" | "close" | "none";
/** Plain-language call from the 95% interval: only "Favored"/"Behind" when the whole range is on one side of 50%. */
function verdictOf(o: MatchupOutcome): Verdict {
  if (o.assessment.status === "withheld" || !o.run.ci95 || o.run.winRate === null) return "none";
  if (o.run.ci95[0] > 0.5) return "favored";
  if (o.run.ci95[1] < 0.5) return "behind";
  return "close";
}
const VERDICT_TEXT: Record<Verdict, string> = { favored: "Favored", behind: "Behind", close: "Too close to call", none: "No result" };
const VERDICT_CLASS: Record<Verdict, string> = {
  favored: "border-flame/50 bg-flame-deep/30 text-flame-light",
  behind: "border-ember/60 bg-ember/10 text-ember-ink",
  close: "border-line-strong bg-surface-2 text-ink-muted",
  none: "border-danger/50 bg-danger/10 text-danger-ink",
};

/** Forest-plot style range bar: dashed 50% line, whiskers = 95% range, dot = observed rate. */
function RangeBar({ rate, ci, verdict }: { rate: number | null; ci: [number, number] | null; verdict: Verdict }) {
  const tone = verdict === "favored" ? "bg-flame" : verdict === "behind" ? "bg-ember" : "bg-ink-muted";
  return (
    <div className="relative h-5 w-full min-w-[120px]" aria-hidden="true">
      <div className="absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-line" />
      <div className="absolute inset-y-0 left-1/2 border-l border-dashed border-ink-subtle/70" />
      {ci && <div className={`absolute top-1/2 h-1.5 -translate-y-1/2 rounded-full ${tone} opacity-60`} style={{ left: `${ci[0] * 100}%`, width: `${Math.max(1, (ci[1] - ci[0]) * 100)}%` }} />}
      {rate !== null && <div className={`absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-abyss ${tone}`} style={{ left: `${rate * 100}%` }} />}
    </div>
  );
}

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
  const scope = useTestStore((s) => s.scope), setScope = useTestStore((s) => s.setScope);
  const gauntletMode = useTestStore((s) => s.gauntletMode), setGauntletMode = useTestStore((s) => s.setGauntletMode);
  const resolvedMode = resolveGauntletMode(gauntletMode, sideEntries.length > 0);
  const activeGauntlet = useMemo(() => getGauntletSnapshot(resolvedMode), [resolvedMode]);
  const byShare = useMemo(() => [...activeGauntlet.archetypes].sort((a, b) => b.metaShare - a.metaShare), [activeGauntlet]);
  const fieldSize = activeGauntlet.archetypes.length;
  const selected = useTestStore((s) => s.selected), setSelected = useTestStore((s) => s.setSelected);
  const games = useTestStore((s) => s.games), setGames = useTestStore((s) => s.setGames);
  const [presets, setPresets] = useState(loadPresets);
  const SCOPES = useMemo(() => scopeList(presets, fieldSize), [presets, fieldSize]);
  useEffect(() => { try { localStorage.setItem(PRESETS_KEY, JSON.stringify(presets)); } catch { /* ignore */ } }, [presets]);
  const tested = useTestStore((s) => s.tested), setTested = useTestStore((s) => s.setTested);
  const aiProfile = useTestStore((s) => s.aiProfile), setAiProfile = useTestStore((s) => s.setAiProfile);
  const running = useTestStore((s) => s.running), setRunning = useTestStore((s) => s.setRunning);
  const progress = useTestStore((s) => s.progress), setProgress = useTestStore((s) => s.setProgress);
  const results = useTestStore((s) => s.results), setResults = useTestStore((s) => s.setResults);
  const error = useTestStore((s) => s.error), setError = useTestStore((s) => s.setError);
  const abortCtrl = useTestStore((s) => s.abort), setAbort = useTestStore((s) => s.setAbort);
  const recordRun = useTestStore((s) => s.recordRun);
  const history = useTestStore((s) => s.history);
  const activeDeckId = useDeckStore((s) => s.activeDeckId);
  const customOpponents = useCustomOpponents((s) => s.opponents);
  const removeCustom = useCustomOpponents((s) => s.remove);
  const allOpponents = useMemo(() => [...activeGauntlet.archetypes, ...customOpponents], [activeGauntlet, customOpponents]);
  const [support, setSupport] = useState<EngineSupport[] | null>(null);
  const [viewing, setViewing] = useState<GauntletArchetype | null>(null);
  const [adding, setAdding] = useState(false);
  // First visit or switching between Bo1 and Bo3 gauntlets: keep preset selection aligned with the active field.
  useEffect(() => {
    const st = useTestStore.getState();
    if (st.running) return;
    const activeIds = new Set(activeGauntlet.archetypes.map((a) => a.id));
    const hasActivePick = st.selected.some((id) => activeIds.has(id) || id.startsWith("custom-"));
    if ((st.selected.length === 0 && !st.tested) || (!hasActivePick && st.scope !== "custom")) {
      const want = st.scope === "custom" ? PRESET_DEFAULTS.quick.opponents : (SCOPES.find((x) => x.id === st.scope)?.opponents ?? PRESET_DEFAULTS.quick.opponents);
      setSelected(defaultOpponents(activeGauntlet.archetypes, want));
    }
  }, [activeGauntlet, SCOPES, setSelected]);
  // Forget custom opponents that were deleted.
  useEffect(() => {
    setSelected((s) => s.filter((id) => allOpponents.some((a) => a.id === id)));
  }, [allOpponents, setSelected]);
  const [reviewing, setReviewing] = useState<MatchupOutcome | null>(null);

  // Log engine status changes once each (the poll repeats the same state every few seconds).
  const lastEngineKind = useRef<string | null>(null);
  useEffect(() => {
    const key = engineState.kind === "ready" ? `ready:${engineState.caps.engineVersion}` : `${engineState.kind}:${engineState.message}`;
    if (lastEngineKind.current === key) return;
    const first = lastEngineKind.current === null;
    lastEngineKind.current = key;
    if (engineState.kind === "ready") appLog.success("engine", `Forge ${engineState.caps.engineVersion} is ready.`, `${engineState.caps.aiProfiles.length} AI profiles`);
    else if (engineState.kind === "loading") appLog.info("engine", engineState.message);
    else if (engineState.kind === "failed") appLog.error("engine", "Forge failed to start.", engineState.message);
    else if (!first) appLog.warn("engine", "Lost contact with the Forge engine.", engineState.message);
  }, [engineState]);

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
  const caps = engineState.kind === "ready" ? engineState.caps : null;

  // ── Test speed: engines side by side, early stop, per-game limit ──
  const [speed, setSpeedState] = useState<TestSpeedSettings>(loadTestSpeed);
  const setSpeed = (patch: Partial<TestSpeedSettings>) => setSpeedState((s) => { const next = { ...s, ...patch }; saveTestSpeed(next); return next; });
  const [pool, setPool] = useState<EnginePoolStatus | null>(null);
  const wantEngines = pool ? resolveEngineCount(speed.engines, pool) : 1;
  // Ask the bridge for the chosen engine count, then watch new engines load.
  useEffect(() => {
    if (!engine?.pool || !engine.resizePool) { setPool(null); return; }
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ctrl = new AbortController();
    const watch = async (first: boolean) => {
      try {
        let p = await engine.pool!(ctrl.signal);
        if (p && first) {
          const n = resolveEngineCount(speed.engines, p);
          if (n !== p.engines) {
            p = await engine.resizePool!(n, ctrl.signal);
            if (p) appLog.info("engine", `Running ${n} Forge engine${n === 1 ? "" : "s"} side by side.`, `${p.cores} cores, ${Math.round(p.memoryMb / 1024)} GB memory`);
          }
        }
        if (stop) return;
        setPool(p);
        if (p && (p.starting > 0 || p.ready < p.engines)) timer = setTimeout(() => void watch(false), 2000);
      } catch {
        if (!stop) timer = setTimeout(() => void watch(first), 5000);
      }
    };
    void watch(true);
    return () => { stop = true; ctrl.abort(); if (timer) clearTimeout(timer); };
  }, [engine, speed.engines]);
  const runOptions = () => ({
    // The pool reports live engines; maxConcurrentJobs in cached capabilities can lag behind it.
    concurrency: Math.max(1, caps?.features.enginePool ? pool?.ready ?? 1 : caps?.limits.maxConcurrentJobs ?? 1),
    ...(caps?.features.earlyStop ? { earlyStop: speed.earlyStop } : {}),
    perGameTimeoutSec: speed.perGameTimeoutSec,
  });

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

  const addRun = useEvidence((s) => s.addRun);
  const addTrial = useEvidence((s) => s.addTrial);
  const settleTrial = useEvidence((s) => s.settleTrial);
  const evidence = useEvidence((s) => s.decks[activeDeckId]);
  const trial = useTestStore((s) => s.trial), setTrial = useTestStore((s) => s.setTrial);
  const [storedSpeed, setStoredSpeed] = useState(loadSpeed);

  /** Remember this computer's speed and store the games as card evidence. */
  const afterRun = (deckId: string, entries: readonly DeckEntry[], signature: string, done: readonly MatchupOutcome[]) => {
    const t = done.reduce((acc, o) => ({ ms: acc.ms + o.run.durationMs, games: acc.games + o.run.games }), { ms: 0, games: 0 });
    if (t.games >= 4) {
      const measuredSec = t.ms / t.games / 1000;
      const next = storedSpeed === DEFAULT_SEC_PER_GAME ? measuredSec : 0.5 * storedSpeed + 0.5 * measuredSec;
      saveSpeed(next);
      setStoredSpeed(next);
    }
    const { games: facts } = extractGames(done.map(toMatchupGames), entries);
    if (facts.length > 0) {
      const run: EvidenceRun = { at: Date.now(), signature, deck: deckRecord(entries), games: facts };
      addRun(deckId, run);
    }
  };

  const start = async () => {
    if (!engine || running) return;
    const { selected, games, scope } = useTestStore.getState();
    const startEntries = mainEntries;
    setError(null);
    setResults([]);
    setRunning(true);
    const signature = deckSignature(mainEntries);
    const deckId = activeDeckId;
    const scopeLabel = SCOPES.find((x) => x.id === scope)?.label ?? "Custom";
    setTested({ signature, at: new Date(), scope: scopeLabel, games, opponents: selected.length, deckId });
    const ctrl = new AbortController();
    setAbort(ctrl);
    const startedAt = performance.now();
    appLog.info("test", `Testing "${deckName || "Untitled deck"}" against ${selected.length} deck${selected.length === 1 ? "" : "s"}, ${games} games each.`, `AI profile: ${aiProfile}`);
    try {
      const chosen = allOpponents.filter((a) => selected.includes(a.id));
      const decks = await resolveGauntletDecks(chosen, lookupCards);
      await runGauntlet(engine, myDeck, chosen.map((a) => ({ archetype: a, deck: decks.get(a.id)! })), {
        ...runOptions(),
        games,
        seed: Math.floor(Math.random() * 0xffffffff) >>> 0,
        aiProfile,
        signal: ctrl.signal,
        onProgress: setProgress,
        onMatchup: (o) => {
          setResults((r) => inOrder([...r, o], chosen));
          const lvl = o.run.timeouts > 0 ? "warn" : "info";
          appLog[lvl]("test", `vs ${o.name}: ${o.run.wins} won, ${o.run.losses} lost${o.run.draws ? `, ${o.run.draws} drawn` : ""}.`,
            [o.run.timeouts ? `${o.run.timeouts} game${o.run.timeouts === 1 ? "" : "s"} timed out` : "", `${(o.run.durationMs / 1000).toFixed(0)}s`].filter(Boolean).join("; "));
        },
      });
      if (!ctrl.signal.aborted) appLog.success("test", `Test finished in ${Math.max(1, Math.round((performance.now() - startedAt) / 60000))} min.`);
    } catch (e) {
      if ((e as Error).name !== "AbortError") { setError((e as Error).message); appLog.error("test", "The test run stopped with an error.", e); }
      else appLog.info("test", "Test stopped.");
    } finally {
      setRunning(false);
      setProgress(null);
      setAbort(null);
      const done = useTestStore.getState().results;
      if (done.length > 0) {
        const sum = summarizeGauntlet(done);
        afterRun(deckId, startEntries, signature, done);
        recordRun(deckId, {
          at: Date.now(), signature, scope: scopeLabel,
          wins: done.reduce((n, o) => n + o.run.wins, 0), losses: done.reduce((n, o) => n + o.run.losses, 0),
          weightedWinRate: sum.weightedWinRate,
          matchups: done.map((o) => ({ id: o.archetypeId, name: o.name, wins: o.run.wins, losses: o.run.losses })),
        });
      }
    }
  };

  const summary = summarizeGauntlet(results);
  // Measured seconds per game from finished matchups; real Standard decks typically take 15-40 s per game.
  const measured = results.reduce((acc, o) => ({ ms: acc.ms + o.run.durationMs, games: acc.games + o.run.games }), { ms: 0, games: 0 });
  const secPerGame = measured.games > 0 ? measured.ms / measured.games / 1000 : storedSpeed;
  const engineCount = Math.max(1, pool?.ready ?? 1);
  const minutesFor = (n: number, matchups: number) => Math.max(1, Math.round((n * secPerGame) / parallelSpeedup(engineCount, pool?.cores ?? 1, matchups) / 60));
  const estimateMin = minutesFor(selected.length * games, selected.length);
  const [showOpponents, setShowOpponents] = useState(false);
  const toggle = (id: string) => { setScope("custom"); setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id])); };
  const chooseScope = (id: Scope) => {
    setScope(id);
    setShowOpponents(id === "custom");
    const preset = SCOPES.find((x) => x.id === id)!;
    if (id === "custom") return;
    setSelected(byShare.slice(0, preset.opponents).map((a) => a.id));
    setGames(preset.games);
  };
  /** Change the remembered quantities of the chosen preset and apply them now. */
  const editPreset = (patch: Partial<PresetValues>) => {
    if (scope === "custom") return;
    const id = scope as PresetId;
    const next = {
      opponents: clampInt(patch.opponents ?? presets[id].opponents, 1, fieldSize, presets[id].opponents),
      games: clampInt(patch.games ?? presets[id].games, 1, MAX_GAMES, presets[id].games),
    };
    setPresets((p) => ({ ...p, [id]: next }));
    if (patch.opponents !== undefined) setSelected(byShare.slice(0, next.opponents).map((a) => a.id));
    if (patch.games !== undefined) setGames(next.games);
  };
  const resetPreset = () => { if (scope !== "custom") { const d = PRESET_DEFAULTS[scope as PresetId]; setPresets((p) => ({ ...p, [scope]: d })); setSelected(byShare.slice(0, Math.min(d.opponents, fieldSize)).map((a) => a.id)); setGames(d.games); } };
  /** More games against one deck, started right away. */
  const retest = (id: string) => { setScope("custom"); setSelected([id]); setGames(30); void start(); };

  // ── Head-to-head: the current list against the list with changes ──
  const startTrial = async (changes: TrialChange[]) => {
    if (!engine || running || results.length === 0 || !tested) return;
    const opponents = results.map((o) => o.archetypeId);
    const perMatchup = tested.games;
    const variantEntries = applyTrialChanges(mainEntries, changes);
    const baseSignature = deckSignature(mainEntries);
    const deckId = activeDeckId;
    const at = Date.now();
    setTrial({ at, deckId, baseSignature, changes, opponents, games: perMatchup, status: "running", results: [] });
    setRunning(true);
    setError(null);
    const ctrl = new AbortController();
    setAbort(ctrl);
    const label = changes.map((c) => `${c.delta > 0 ? "+" : ""}${c.delta} ${c.name}`).join(", ");
    appLog.info("test", `Testing changes against the current list: ${label}.`, `${opponents.length} opponents, ${perMatchup} games each`);
    const done: MatchupOutcome[] = [];
    try {
      const variantDeck = toEngineDeck({
        name: `${deckName || "My deck"} (with changes)`,
        mainboard: variantEntries.map((e) => ({ quantity: e.quantity, card: e.card })),
        sideboard: sideEntries.map((e) => ({ quantity: e.quantity, card: e.card })),
      });
      const chosen = allOpponents.filter((a) => opponents.includes(a.id));
      const decks = await resolveGauntletDecks(chosen, lookupCards);
      await runGauntlet(engine, variantDeck, chosen.map((a) => ({ archetype: a, deck: decks.get(a.id)! })), {
        ...runOptions(),
        games: perMatchup,
        seed: Math.floor(Math.random() * 0xffffffff) >>> 0,
        aiProfile,
        signal: ctrl.signal,
        onProgress: setProgress,
        onMatchup: (o) => { done.push(o); setTrial((t) => (t && t.at === at ? { ...t, results: inOrder([...t.results, o], chosen) } : t)); },
      });
    } catch (e) {
      if ((e as Error).name !== "AbortError") { setError((e as Error).message); appLog.error("test", "The comparison stopped with an error.", e); }
    } finally {
      setRunning(false);
      setProgress(null);
      setAbort(null);
      if (done.length > 0) {
        afterRun(deckId, variantEntries, deckSignature(variantEntries), done);
        const base = baseRecord(baseSignature, opponents);
        const variant = done.reduce((acc, o) => ({ wins: acc.wins + o.run.wins, losses: acc.losses + o.run.losses }), { wins: 0, losses: 0 });
        const cmp = compareRates(base, variant);
        addTrial(deckId, { at, changes: changes.map(({ oracleId, name, delta }) => ({ oracleId, name, delta })), base, variant, diff: cmp.diff, ci95: cmp.ci95, outcome: "pending" });
        appLog.success("test", `With changes: ${variant.wins}-${variant.losses}; current list: ${base.wins}-${base.losses}.`);
      }
      setTrial((t) => (t && t.at === at ? { ...t, status: ctrl.signal.aborted ? "stopped" : "done" } : t));
    }
  };

  /** Pooled record of the current list against the given opponents, over every stored run of that exact list. */
  const baseRecord = (signature: string, opponents: readonly string[]) => {
    const runs = useEvidence.getState().decks[activeDeckId]?.runs ?? [];
    let wins = 0, losses = 0;
    for (const r of runs) {
      if (r.signature !== signature) continue;
      for (const g of r.games) {
        if (!opponents.includes(g.m)) continue;
        if (g.w === 1) wins++;
        else if (g.w === 0) losses++;
      }
    }
    return { wins, losses };
  };

  const keepTrial = async () => {
    if (!trial) return;
    const changes = trial.changes;
    for (const c of changes) {
      const st = useDeckStore.getState();
      const e = st.entries.find((x) => x.board === "main" && x.card.oracleId === c.oracleId);
      if (!e && c.card) st.addCard(c.card, "main");
      useDeckStore.getState().setQuantity(c.oracleId, "main", Math.max(0, (e?.quantity ?? 0) + c.delta));
    }
    settleTrial(trial.deckId, trial.at, "kept");
    const nowMain = useDeckStore.getState().entries.filter((x) => x.board === "main");
    const signature = deckSignature(nowMain);
    const label = changes.map((c) => `${c.delta > 0 ? "+" : ""}${c.delta} ${c.name}`);
    // The comparison games become the current results for the new list.
    setResults(trial.results);
    setTested({ signature, at: new Date(), scope: "Head-to-head", games: trial.games, opponents: trial.opponents.length, deckId: trial.deckId });
    recordRun(trial.deckId, {
      at: Date.now(), signature, scope: "Head-to-head",
      wins: trial.results.reduce((n, o) => n + o.run.wins, 0), losses: trial.results.reduce((n, o) => n + o.run.losses, 0),
      weightedWinRate: summarizeGauntlet(trial.results).weightedWinRate,
      matchups: trial.results.map((o) => ({ id: o.archetypeId, name: o.name, wins: o.run.wins, losses: o.run.losses })),
      changes: label, changeSet: changes.map(({ oracleId, name, delta }) => ({ oracleId, name, delta })),
    });
    appLog.success("deck", "Kept the tested changes.", label.join(", "));
    setTrial(null);
  };
  const revertTrial = () => {
    if (!trial) return;
    settleTrial(trial.deckId, trial.at, "reverted");
    appLog.info("deck", "Kept the current list; the tested changes were not applied.");
    setTrial(null);
  };


  // ── Auto-improve: test, swap, retest until the chosen win rate ──
  const [autoBusy, setAutoBusy] = useState(false);
  const autoUndo = useListUndo();
  const noForge = useRef<Set<string>>(new Set());

  const runAuto = async (opts: AutoLoopOptions, onEvent: (e: AutoLoopEvent) => void): Promise<AutoLoopResult> => {
    const fail = (message: string): AutoLoopResult => ({ reason: "error", rate: null, startRate: null, rounds: 0, kept: [], tested: 0, screens: [], error: message });
    if (!engine || running) return fail("Forge is not ready.");
    const { selected: pickedIds } = useTestStore.getState();
    const chosen = allOpponents.filter((a) => pickedIds.includes(a.id));
    if (chosen.length === 0) return fail("Choose at least one opponent.");
    const start = useDeckStore.getState();
    const deckId = start.activeDeckId;
    const ctrl = new AbortController();
    setAutoBusy(true); setRunning(true); setError(null); setAbort(ctrl);
    appLog.info("test", `Auto-improve started: target ${Math.round(opts.target * 100)}%, up to ${opts.maxRounds} rounds.`, `${chosen.length} opponents`);
    const original = start.entries.filter((e) => e.board === "main");
    const side = start.entries.filter((e) => e.board === "side");
    let staged = original;
    type AutoRun = { entries: DeckEntry[]; done: MatchupOutcome[]; games: number };
    // A variant and the incumbent can be measured back-to-back. Preserve their
    // identities without retaining every screened candidate's full game logs.
    const runs = new WeakMap<Measurement, AutoRun>();
    let current: Measurement | undefined;
    let finalChallenge = false;
    let seed = Math.floor(Math.random() * 0x100000000);
    try {
      const decks = await resolveGauntletDecks(chosen, lookupCards);
      const allOppNames = [...new Set(chosen.flatMap((a) => a.main.map((c) => c.name)))];
      const oppRecords = await lookupCards(allOppNames);
      const oppCardByName = new Map<string, CardRecord>();
      for (const r of oppRecords) {
        if (!oppCardByName.has(r.name)) oppCardByName.set(r.name, r);
        const front = r.name.split(" // ")[0];
        if (!oppCardByName.has(front)) oppCardByName.set(front, r);
      }
      const measureList = async (entries: DeckEntry[], games: number): Promise<Measurement> => {
        checkEditor(start, ctrl.signal);
        const deck = toEngineDeck({
          name: start.deckName || "My deck", mainboard: entries, sideboard: side,
        });
        // runGauntlet offsets each opponent seed by 7919. Reserve a whole
        // non-overlapping block per call, including the two independent arms.
        const block = seed;
        seed = effectiveSeed(seed, chosen.length);
        const done = await runGauntlet(engine, deck, chosen.map((a) => ({ archetype: a, deck: decks.get(a.id)! })), {
          ...runOptions(), earlyStop: false, games, seed: block, aiProfile,
          signal: ctrl.signal, onProgress: setProgress,
        });
        checkEditor(start, ctrl.signal);
        const measurement = measurementFromMatchups(done.map(({ archetypeId, metaShare, run, assessment }, index) => ({
          archetypeId, metaShare, wins: run.wins, losses: run.losses, draws: run.draws,
          withheld: assessment.status === "withheld" || run.stoppedEarly || run.timeouts > 0 || run.games !== games ||
            run.seed !== effectiveSeed(block, index) || run.aiProfile !== aiProfile,
        })));
        runs.set(measurement, { entries, done, games });
        // Do not feed the final challenge back into the tuning evidence pool.
        if (!finalChallenge && completeMeasurement(measurement, games, chosen.length)) {
          afterRun(deckId, entries, deckSignature(entries), done);
        }
        return measurement;
      };
      const result = await runAutoLoop({
        opponentCount: chosen.length,
        async measure(changes, games) {
          const measured = await measureList(changes.length ? applyTrialChanges(staged, changes) : staged, games);
          if (!changes.length) current = measured;
          return measured;
        },
        measureOriginal(games) {
          finalChallenge = true;
          return measureList(original, games);
        },
        signal: ctrl.signal,
        onEvent: (e) => { onEvent(e); if (e.kind === "kept" || e.kind === "verify") appLog.info("test", e.text); },
        async propose({ count, tried }) {
          checkEditor(start, ctrl.signal);
          const main = staged;
          const ev = useEvidence.getState().decks[deckId];
          const report = reportFromRuns(ev?.runs ?? [], main, { kind: "meta" });
          const latestByArch = new Map(current?.matchups?.map((m) => [m.archetypeId, m.wins / (m.wins + m.losses)]));
          const oppSummaries: OpponentArchetypeSummary[] = chosen.map((a) => ({
            id: a.id,
            name: a.name,
            metaShare: a.metaShare,
            observedWinRate: latestByArch.get(a.id) ?? null,
            cards: a.main.map((c) => {
              const rec = oppCardByName.get(c.name);
              return { qty: c.qty, oracleText: rec?.oracleText, typeLine: rec?.typeLine, cmc: rec?.cmc };
            }),
          }));
          const proposed = await buildCandidates({
            report, main, format: start.format, pins: start.pins, protect: new Set(ev?.seeds ?? []),
            exclude: new Set([...failedAdds(ev), ...noForge.current]), tried, count, settings: DEFAULT_TUNER_SETTINGS,
            includeUntagged: opts.includeUntagged, opponents: oppSummaries,
          });
          // Discovery sees only the main deck. Check the whole proposed list
          // before probing Forge, including boosts to cards also in the sideboard.
          const cands = proposed.filter(({ changes }) => {
            const candidate = applyTrialChanges(main, changes);
            const counts = deckRecord(candidate);
            return Object.entries(start.pins).every(([id, qty]) => counts[id] === qty) &&
              validateDeck([...candidate, ...side], start.format).legal;
          });
          // Never test a swap that adds a card Forge cannot play: the engine would drop it silently.
          const adds = new Map<string, CardRecord>();
          for (const c of cands) for (const ch of c.changes) if (ch.delta > 0 && ch.card && !adds.has(ch.oracleId)) adds.set(ch.oracleId, ch.card);
          if (adds.size === 0) return cands;
          try {
            const probe = toEngineDeck({ name: "check", mainboard: [...adds.values()].map((card) => ({ quantity: 1, card })), sideboard: [] });
            const checked = await engine.checkDeck(probe, ctrl.signal);
            for (const s of checked) if (!s.supported) noForge.current.add(s.oracleId);
          } catch { /* if the check fails, keep the candidates */ }
          return cands.filter((c) => !c.changes.some((ch) => ch.delta > 0 && noForge.current.has(ch.oracleId)));
        },
        keep(_candidate, confirm) {
          const snapshot = runs.get(confirm);
          if (!snapshot) throw new Error("Missing candidate evidence.");
          staged = snapshot.entries;
          current = confirm;
        },
      }, opts);
      if (result.reason === "cancelled" || result.reason === "error" || result.reason === "time") {
        appLog.info("test", `Auto-improve stopped: ${result.error ?? result.reason}. No changes applied.`);
        return result;
      }
      checkEditor(start, ctrl.signal);
      const decision = result.validation;
      const promoted = decision?.status === "promoted";
      const selected = decision ? (promoted ? decision.variant : decision.base) : current;
      const cur = selected && runs.get(selected);
      if (decision) {
        if (runs.get(decision.base)?.entries !== original || runs.get(decision.variant)?.entries !== staged ||
            promoted !== (result.kept.length > 0)) throw new Error("The final comparison does not match the staged lists.");
        if (promoted) autoUndo.setApplied(applyList([...staged, ...side]));
        saveChallenge(start, staged, decision);
      }
      // Never label an exploratory candidate or incomplete field as the active deck.
      if (!cur || !selected || !completeMeasurement(selected, cur.games, chosen.length) ||
          cur.entries !== (promoted ? staged : original)) return result;
      const scope = promoted ? "Auto-improve: verified list" : decision ? "Auto-improve: original list" : "Auto-improve: exploratory";
      if (cur && cur.done.length > 0) {
        const signature = deckSignature(cur.entries);
        setResults(cur.done);
        setTested({ signature, at: new Date(), scope, games: cur.games, opponents: chosen.length, deckId });
        recordRun(deckId, {
          at: Date.now(), signature, scope,
          wins: selected.wins, losses: selected.losses, weightedWinRate: selected.rate,
          matchups: cur.done.map((o) => ({ id: o.archetypeId, name: o.name, wins: o.run.wins, losses: o.run.losses })),
          changes: result.kept.map((k) => k.label),
        });
      }
      appLog.success("test", `Auto-improve finished: ${result.reason}, ${result.kept.length} swap${result.kept.length === 1 ? "" : "s"} kept.`);
      return result;
    } catch (e) {
      const aborted = (e as Error).name === "AbortError";
      if (!aborted) appLog.error("test", "Auto-improve stopped with an error.", e);
      return { reason: aborted ? "cancelled" : "error", rate: null, startRate: null, rounds: 0, kept: [], tested: 0, screens: [], error: aborted ? undefined : (e as Error).message };
    } finally {
      setAutoBusy(false); setRunning(false); setProgress(null); setAbort(null);
    }
  };
  const [champBusy, setChampBusy] = useState(false);
  const champUndo = useListUndo();
  const benchmarkSource = useRef<DeckState | null>(null);

  const fallbackCardRecord = (name: string, setCode?: string, collectorNumber?: string): CardRecord => ({
    id: `syn-${name}`,
    oracleId: `name:${name.toLowerCase()}`,
    name,
    lang: "en",
    layout: "normal",
    cardFacesJson: null,
    manaCost: "",
    cmc: 0,
    colorsJson: "[]",
    colorIdentityJson: "[]",
    typeLine: "Card",
    oracleText: "",
    keywordsJson: "[]",
    power: null,
    toughness: null,
    loyalty: null,
    producedManaJson: "[]",
    legalityStandard: "legal",
    legalityFuture: null,
    bannedInStandard: 0,
    legalitiesJson: '{"standard":"legal"}',
    gamesJson: setCode && collectorNumber ? '["arena","paper"]' : undefined,
    arenaId: setCode && collectorNumber ? 1 : null,
    releasedAt: null,
    setCode: (setCode ?? "").toUpperCase(),
    setName: (setCode ?? "").toUpperCase(),
    setType: null,
    collectorNumber: collectorNumber ?? null,
    rarity: "common",
    imageNormal: null,
    priceUsd: null,
    priceUsdFoil: null,
    priceEur: null,
    edhrecRank: null,
    gameChanger: 0,
    flavorText: null,
    artist: null,
    searchText: name.toLowerCase(),
    importedAt: "",
  });

  const runChampBenchmark = async (cfg: ChampionshipRunConfig, onLog: (line: string) => void) => {
    if (!engine || running) throw new Error("Forge is busy or offline.");
    const { selected: pickedIds } = useTestStore.getState();
    const chosen = allOpponents.filter((a) => pickedIds.includes(a.id));
    if (chosen.length === 0) throw new Error("Choose at least one opponent above.");

    const ctrl = new AbortController();
    const start = useDeckStore.getState();
    setChampBusy(true); setRunning(true); setError(null); setAbort(ctrl);
    try {
      const oppDecks = await resolveGauntletDecks(chosen, lookupCards);
      const opponents = chosen.map((a) => ({ archetype: a, deck: oppDecks.get(a.id)! }));

      const curEntries = start.entries;
      const activeMain = curEntries.filter((e) => e.board === "main");
      const activeSide = curEntries.filter((e) => e.board === "side");
      const activeName = deckName || "Active Deck";

      const exports: Record<string, ResolvedVariantExport> = {
        "active-deck": { id: "active-deck", name: activeName, main: activeMain, side: activeSide },
      };
      const entrants = [
        {
          id: "active-deck",
          name: activeName,
          deck: toEngineDeck({
            name: activeName,
            mainboard: activeMain.map((e) => ({ quantity: e.quantity, card: e.card })),
            sideboard: activeSide.map((e) => ({ quantity: e.quantity, card: e.card })),
          }),
        },
      ];

      for (const v of cfg.variants) {
        const parsed = parseDecklistText(v.rawText);
        if (parsed.mainboard.length === 0) throw new Error(`Variant "${v.name}" has no mainboard cards.`);
        const wantedNames = [...new Set([...parsed.mainboard, ...parsed.sideboard].map((r) => r.cardName))];
        const found = await lookupCards(wantedNames);
        const byName = new Map<string, CardRecord>();
        for (const c of found) {
          if (!byName.has(c.name)) byName.set(c.name, c);
          const front = c.name.split(" // ")[0];
          if (!byName.has(front)) byName.set(front, c);
        }
        const toBoard = (rows: typeof parsed.mainboard, board: "main" | "side"): DeckEntry[] =>
          rows.map((r) => ({
            quantity: r.quantity,
            board,
            card: byName.get(r.cardName) ?? byName.get(r.cardName.split(" // ")[0]) ?? fallbackCardRecord(r.cardName, r.setCode, r.collectorNumber),
          }));
        const vMain = toBoard(parsed.mainboard, "main");
        const vSide = toBoard(parsed.sideboard, "side");
        exports[v.id] = { id: v.id, name: v.name, main: vMain, side: vSide };
        entrants.push({
          id: v.id,
          name: v.name,
          deck: toEngineDeck({
            name: v.name,
            mainboard: vMain.map((e) => ({ quantity: e.quantity, card: e.card })),
            sideboard: vSide.map((e) => ({ quantity: e.quantity, card: e.card })),
          }),
        });
      }

      onLog(`Starting ${cfg.seeds.length}-seed championship (${entrants.length} deck${entrants.length === 1 ? "" : "s"} vs ${opponents.length} opponents)...`);
      const standings = await runMultiSeedChampionship(engine, entrants, opponents, {
        seeds: cfg.seeds,
        gamesPerOpponentPerSeed: cfg.gamesPerSeed,
        aiProfile,
        concurrency: runOptions().concurrency,
        perGameTimeoutSec: runOptions().perGameTimeoutSec,
        signal: ctrl.signal,
        onSeedComplete: (ev) => {
          onLog(`[${ev.entrantName}] seed ${ev.seedIndex + 1}/${ev.totalSeeds} (${ev.seed}): ${ev.wins}-${ev.losses}`);
        },
      });
      checkEditor(start, ctrl.signal);
      benchmarkSource.current = start;
      appLog.success("test", `Exploratory championship finished: #1 ${standings[0]?.name ?? activeName}.`);
      return { standings, exports };
    } finally {
      setChampBusy(false); setRunning(false); setProgress(null); setAbort(null);
    }
  };

  const runChampOptimize = async (cfg: ChampionshipOptimizeConfig, onLog: (line: string) => void) => {
    if (!engine || running) throw new Error("Forge is busy or offline.");
    const { selected: pickedIds } = useTestStore.getState();
    const chosen = allOpponents.filter((a) => pickedIds.includes(a.id));
    if (chosen.length === 0) throw new Error("Choose at least one opponent above.");

    const ctrl = new AbortController();
    const st = useDeckStore.getState();
    setChampBusy(true); setRunning(true); setError(null); setAbort(ctrl);
    try {
      const oppDecks = await resolveGauntletDecks(chosen, lookupCards);
      const allOppNames = [...new Set(chosen.flatMap((a) => a.main.map((c) => c.name)))];
      const oppRecords = await lookupCards(allOppNames);
      const oppByName = new Map<string, CardRecord>();
      for (const r of oppRecords) {
        if (!oppByName.has(r.name)) oppByName.set(r.name, r);
        const front = r.name.split(" // ")[0];
        if (!oppByName.has(front)) oppByName.set(front, r);
      }
      const opponents = chosen.map((a) => ({
        archetype: a,
        deck: oppDecks.get(a.id)!,
        cards: a.main.map((c) => oppByName.get(c.name)).filter((x): x is CardRecord => Boolean(x)),
      }));

      const activeMain = st.entries.filter((e) => e.board === "main");
      const activeSide = st.entries.filter((e) => e.board === "side");
      const activeName = deckName || "Active Deck";
      const ev = useEvidence.getState().decks[activeDeckId];

      const result = await optimizeDeckChampionship({
        engine,
        deckName: activeName,
        main: activeMain,
        side: activeSide,
        format: st.format,
        pins: st.pins,
        protect: new Set(ev?.seeds ?? []),
        opponents,
        maxRounds: cfg.maxRounds,
        candidatesPerRound: cfg.candidatesPerRound,
        confirmSeeds: cfg.seeds,
        gamesPerOpponentPerSeed: cfg.gamesPerSeed,
        concurrency: runOptions().concurrency,
        aiProfile,
        perGameTimeoutSec: runOptions().perGameTimeoutSec,
        signal: ctrl.signal,
        onProgress: onLog,
      });

      checkEditor(st, ctrl.signal);
      if (result.holdout) {
        const finalist = result.provisionalPromotions.reduce((main, p) => applyTrialChanges(main, p.changes), activeMain);
        if (result.holdout.status === "promoted") {
          if (!result.promotions.length || deckSignature(finalist) !== deckSignature(result.championMain)) {
            throw new Error("The championship finalist does not match the verified list.");
          }
          champUndo.setApplied(applyList([...result.championMain, ...activeSide]));
        }
        saveChallenge(st, finalist, result.holdout);
      }
      const championExport: ResolvedVariantExport = {
        id: result.championStanding.id,
        name: activeName,
        main: result.championMain,
        side: activeSide,
      };
      appLog.success("test", `Championship optimize finished: ${result.promotions.length} promotion${result.promotions.length === 1 ? "" : "s"}.`);
      return { result, championExport };
    } finally {
      setChampBusy(false); setRunning(false); setProgress(null); setAbort(null);
    }
  };

  const applyChampVariant = (variant: ResolvedVariantExport) => {
    if (!benchmarkSource.current || !sameEditor(benchmarkSource.current, useDeckStore.getState()) || useTestStore.getState().running) {
      setError("The deck changed or another test started. Benchmark again before loading a variant.");
      return;
    }
    try { champUndo.setApplied(applyList([...variant.main, ...variant.side], variant.name)); }
    catch (e) { setError((e as Error).message); return; }
    appLog.info("deck", `Loaded "${variant.name}" from Championship standings.`);
  };

  // Matchups that stopped early played fewer games than planned.
  const skippedGames = results.reduce((n, o) => n + (o.run.stoppedEarly && o.run.gamesRequested ? o.run.gamesRequested - o.run.games : 0), 0);
  const totalGames = Math.max(0, selected.length * games - skippedGames);
  const doneGames = measured.games + (progress?.gamesCompleted ?? 0);
  const remainingMin = running ? minutesFor(Math.max(0, totalGames - doneGames), Math.max(1, selected.length - results.length)) : 0;
  const lowMemory = pool ? lowMemoryFor(wantEngines, pool) : false;
  const deckChanged = tested !== null && results.length > 0 && (tested.deckId !== activeDeckId || tested.signature !== deckSignature(mainEntries));
  const verdicts = results.map((o) => ({ o, v: verdictOf(o) }));
  const decided = results.reduce((acc, o) => ({ w: acc.w + o.run.wins, l: acc.l + o.run.losses }), { w: 0, l: 0 });
  const allClose = verdicts.length > 0 && verdicts.every(({ v }) => v === "close" || v === "none");
  const weakest = verdicts.filter(({ v }) => v !== "none").sort((a, b) => (a.o.run.winRate ?? 1) - (b.o.run.winRate ?? 1))[0];
  const ready = engineState.kind === "ready";
  const hasGameDetails = results.some((o) => o.run.gameRecords?.some((g) => g.review));
  // This deck's last two runs, when the latest is the one on screen.
  const runs = tested ? history[tested.deckId] ?? [] : [];
  const latest = runs.at(-1) && tested && runs.at(-1)!.signature === tested.signature ? runs.at(-1)! : null;
  const previous = latest && runs.length >= 2 ? runs.at(-2)! : null;
  // The changes behind the latest run can be undone while the deck is still that version.
  const canUndo = !!latest?.changeSet?.length && !running && !deckChanged && latest.signature === deckSignature(mainEntries);
  const undoLatest = async () => {
    if (!latest?.changeSet) return;
    for (const c of latest.changeSet) {
      const st = useDeckStore.getState();
      const e = st.entries.find((x) => x.board === "main" && x.card.oracleId === c.oracleId);
      const target = (e?.quantity ?? 0) - c.delta;
      if (target <= 0) { if (e) st.setQuantity(c.oracleId, "main", 0); continue; }
      if (!e) {
        const card = await db.cards.where("oracleId").equals(c.oracleId).first();
        if (!card) continue;
        st.addCard(card, "main");
      }
      useDeckStore.getState().setQuantity(c.oracleId, "main", target);
    }
    appLog.info("deck", "Went back to the previous version of the deck.", latest.changes?.join(", "));
  };

  return (
    <div className="space-y-5 text-ink">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="font-display-caps text-xl text-parchment">Test against the meta</h2>
          <p className="mt-1 max-w-2xl text-sm text-ink-muted">
            Forge&apos;s AI plays your deck against current Standard lists. Results are AI-vs-AI evidence, not human win rates.
          </p>
        </div>
        <div role="status" aria-live="polite" className={`inline-flex min-h-[32px] items-center gap-2 rounded-full border px-3 text-xs ${
          ready ? "border-flame/40 text-flame-light" : engineState.kind === "loading" ? "border-ember/50 text-ember-ink" : engineState.kind === "failed" ? "border-danger/50 text-danger-ink" : "border-line-strong text-ink-muted"}`}>
          <span className={`h-2 w-2 rounded-full ${ready ? "bg-flame" : engineState.kind === "loading" ? "bg-ember" : engineState.kind === "failed" ? "bg-danger" : "bg-ink-subtle"}`} aria-hidden="true" />
          {ready ? `Forge ${engineState.caps.engineVersion} is ready` : engineState.message}
        </div>
      </div>

      {!ready && (
        <div className="panel p-4 text-sm text-ink-muted">
          <p className="font-medium text-ink">The test engine runs on this computer.</p>
          <p className="mt-1">Start the app with <strong className="text-parchment">Setup and Play.cmd</strong>; it launches Forge alongside the builder. You can keep building while it starts.</p>
        </div>
      )}

      {ready && (
        <>
          <section aria-labelledby="sim-setup" className="panel space-y-4 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 id="sim-setup" className="text-sm font-semibold text-parchment">1. Choose how much to test</h3>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <div role="group" aria-label="Metagame field mode" className="inline-flex rounded-lg border border-line bg-surface-1 p-0.5">
                  {([
                    ["auto", `Auto (${resolvedMode.toUpperCase()})`],
                    ["bo1", "Arena Bo1"],
                    ["bo3", "Tournament Bo3"],
                  ] as [GauntletMode, string][]).map(([m, label]) => (
                    <button
                      key={m}
                      type="button"
                      disabled={running}
                      aria-pressed={gauntletMode === m}
                      onClick={() => setGauntletMode(m)}
                      className={`rounded-md px-2.5 py-1 transition-colors disabled:opacity-60 ${gauntletMode === m ? "bg-surface-3 font-medium text-gold" : "text-ink-muted hover:text-ink"}`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <span className="text-ink-subtle">
                  {resolvedMode === "bo1" ? "Arena Bo1 ladder" : "Tournament Bo3"}, {activeGauntlet.updatedAt.slice(0, 10)}
                </span>
              </div>
            </div>
            <div role="radiogroup" aria-labelledby="sim-setup" className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-4">
              {SCOPES.map((sc) => {
                const on = scope === sc.id;
                const n = sc.id === "custom" ? selected.length * games : sc.opponents * sc.games;
                return (
                  <button key={sc.id} type="button" role="radio" aria-checked={on} disabled={running} onClick={() => chooseScope(sc.id)}
                    className={`choice min-h-[88px] p-3 disabled:opacity-60 ${on ? "choice-on" : ""}`}>
                    <span className={`block text-sm font-semibold ${on ? "text-gold" : "text-ink"}`}>{sc.label}</span>
                    <span className="mt-1 block text-xs leading-snug text-ink-muted">{sc.blurb}</span>
                    <span className="mt-2 block text-xs tabular-nums text-ink-subtle">{n} games · about {minutesFor(n, sc.id === "custom" ? selected.length : sc.opponents)} min</span>
                  </button>
                );
              })}
            </div>

            {scope !== "custom" && (
              <div className="flex flex-wrap items-end gap-4 text-sm" data-testid="preset-editor">
                <label className="space-y-1">
                  <span className="block text-ink">Opponents (most played first)</span>
                  <input type="number" inputMode="numeric" min={1} max={fieldSize} className="field w-24" disabled={running}
                    value={presets[scope as PresetId].opponents} onChange={(e) => editPreset({ opponents: Number(e.target.value) })} />
                </label>
                <label className="space-y-1">
                  <span className="block text-ink">Games per opponent</span>
                  <input type="number" inputMode="numeric" min={1} max={MAX_GAMES} className="field w-24" disabled={running}
                    value={presets[scope as PresetId].games} onChange={(e) => editPreset({ games: Number(e.target.value) })} />
                </label>
                <button type="button" className="btn-secondary" disabled={running} onClick={resetPreset}>Reset to default</button>
                <p className="text-xs text-ink-subtle">Remembered for next time.</p>
              </div>
            )}

            {scope !== "custom" && !showOpponents ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-surface-1/40 px-3 py-2 text-sm">
                <p className="min-w-0 text-ink-muted" data-testid="opponent-summary">
                  <span className="text-ink">{selected.length} opponent{selected.length === 1 ? "" : "s"}:</span>{" "}
                  {allOpponents.filter((a) => selected.includes(a.id)).map((a) => a.name).join(", ") || "none"}
                </p>
                <button type="button" className="btn-secondary shrink-0" disabled={running} onClick={() => setShowOpponents(true)}>Change opponents</button>
              </div>
            ) : (
            <fieldset className="space-y-2 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <legend className="text-xs text-ink-subtle">Opponents ({selected.length} chosen). Check or uncheck decks to make your own selection.</legend>
                {scope === "custom" && (
                  <label className="flex items-center gap-2">Games per matchup
                    <input type="number" inputMode="numeric" min={1} max={MAX_GAMES} className="field w-24" value={games} disabled={running}
                      onChange={(e) => setGames(clampInt(e.target.value, 1, MAX_GAMES, games))} />
                  </label>
                )}
              </div>
              <ul className="grid grid-cols-1 gap-x-3 gap-y-0.5 sm:grid-cols-2 lg:grid-cols-3" aria-label="Opponent decks">
                {allOpponents.map((a) => {
                  const custom = isCustomOpponent(a);
                  return (
                    <li key={a.id} className="flex min-h-[36px] items-center gap-1 rounded-md pl-2 hover:bg-surface-2">
                      <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                        <input type="checkbox" className="h-4 w-4 shrink-0 accent-gold" checked={selected.includes(a.id)} disabled={running} onChange={() => toggle(a.id)} />
                        <span className="truncate" title={a.name}>{a.name}</span>
                        <span className={`ml-auto shrink-0 text-xs tabular-nums ${custom ? "text-ember-ink" : "text-ink-subtle"}`}>{custom ? "Custom" : pct(a.metaShare)}</span>
                      </label>
                      <button type="button" className="btn-ghost h-8 shrink-0 px-2 text-xs" onClick={() => setViewing(a)} aria-label={`Decklist for ${a.name}`}>List</button>
                      {custom && (
                        <button type="button" className="btn-ghost h-8 w-8 shrink-0 px-0 text-ink-subtle" disabled={running} aria-label={`Remove ${a.name}`} title="Remove this opponent deck"
                          onClick={() => { removeCustom(a.id); appLog.info("test", `Removed opponent deck "${a.name}".`); }}><IconClose size={14} /></button>
                      )}
                    </li>
                  );
                })}
              </ul>
              <button type="button" className="btn-secondary" disabled={running} onClick={() => setAdding(true)}><IconPlus size={14} /> Add an opponent deck</button>
              {selected.some((id) => id.startsWith("custom-")) && (
                <p className="text-xs text-ink-subtle">Your own opponent decks are tested like any other but are left out of the meta-weighted win rate.</p>
              )}
            </fieldset>
            )}

            <details className="group text-sm">
              <summary className="flex min-h-[32px] cursor-pointer list-none items-center gap-2 text-ink-muted hover:text-ink [&::-webkit-details-marker]:hidden">
                <IconChevron size={14} className="transition-transform group-open:rotate-90" /> Engine and AI settings <span className="text-xs text-ink-subtle">({aiProfile} · {engineCount} engine{engineCount === 1 ? "" : "s"})</span>
              </summary>
              <div className="mt-2 space-y-3">
                <label className="flex flex-wrap items-center gap-2">Forge AI profile
                  <select className="field w-auto" value={aiProfile} disabled={running} onChange={(e) => setAiProfile(e.target.value)}>
                    {profiles.map((p) => <option key={p} value={p}>{p}</option>)}
                  </select>
                </label>
                <fieldset className="space-y-2" aria-describedby="test-speed-help">
                  <legend className="font-medium text-ink">Test speed</legend>
                  <label className="flex flex-wrap items-center gap-2">Engines running at once
                    <select
                      className="field w-auto"
                      value={String(speed.engines)}
                      disabled={running || !pool}
                      onChange={(e) => setSpeed({ engines: e.target.value === "auto" ? "auto" : Number(e.target.value) })}
                    >
                      <option value="auto">Auto{pool ? ` (${pool.recommended})` : ""}</option>
                      {Array.from({ length: pool?.max ?? 1 }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n}</option>)}
                    </select>
                    {pool && <span className="text-xs text-ink-subtle">{pool.ready} of {pool.engines} ready{pool.starting > 0 ? ", loading..." : ""} · {pool.cores} cores, {Math.round(pool.memoryMb / 1024)} GB memory</span>}
                  </label>
                  {lowMemory && <p className="text-xs text-ember-ink" role="status">{wantEngines} engines need about {Math.round(((wantEngines - 1) * (pool!.perEngineMb + 256) + 4096) / 1024)} GB of memory. This computer may slow down instead of speeding up.</p>}
                  <label className="flex items-center gap-2">
                    <input type="checkbox" className="h-4 w-4 accent-flame" checked={speed.earlyStop} disabled={running || caps?.features.earlyStop !== true} onChange={(e) => setSpeed({ earlyStop: e.target.checked })} />
                    Stop a matchup early once the result is clear
                  </label>
                  <label className="flex flex-wrap items-center gap-2">Time limit per game
                    <select className="field w-auto" value={speed.perGameTimeoutSec} disabled={running} onChange={(e) => setSpeed({ perGameTimeoutSec: Number(e.target.value) })}>
                      {PER_GAME_TIMEOUT_CHOICES.map((t) => <option key={t} value={t}>{t} seconds</option>)}
                    </select>
                  </label>
                  <p id="test-speed-help" className="text-xs text-ink-subtle">
                    Each engine plays its own matchup, so more engines finish sooner when the computer has spare cores. A graphics card does not help: Forge&apos;s rules engine and AI run on the processor. Early stop ends a matchup after 16 or more games once its 95% range is clearly above 60% or below 40%. A game that runs past the time limit counts as a timeout.
                  </p>
                </fieldset>
              </div>
            </details>

            <div className="space-y-1 text-sm">
              <p className="font-medium text-ink">Your deck: {mainCount} main-deck cards</p>
              {mainCount < 40 && <p className="text-ember-ink">Add or generate a deck first.</p>}
              {support && unsupported.length === 0 && poor.length === 0 && <p className="flex items-center gap-1.5 text-flame-light"><IconCheck size={14} />Forge supports every card in this deck.</p>}
              {unsupported.length > 0 && (
                <p className="text-danger-ink">Forge does not have: {unsupported.map((s) => nameOf(s.oracleId)).join(", ")}. These cards are left out of the simulation and results are withheld.</p>
              )}
              {poor.length > 0 && <p className="text-ember-ink">Forge&apos;s AI plays these poorly: {poor.map((s) => nameOf(s.oracleId)).join(", ")}.</p>}
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                className="btn-primary glimmer min-h-[44px] px-5 text-base font-semibold"
                disabled={running || mainCount < 40 || selected.length === 0}
                onClick={() => void start()}
              >
                Run {selected.length} matchup{selected.length === 1 ? "" : "s"}
              </button>
              {running && (
                <button type="button" className="btn-secondary min-h-[44px]" onClick={() => abortCtrl?.abort()}>
                  Cancel
                </button>
              )}
              <p className="text-sm text-ink-muted">
                {speed.earlyStop && caps?.features.earlyStop ? "Up to" : "About"} {estimateMin} minute{estimateMin === 1 ? "" : "s"} for {totalGames} games{engineCount > 1 ? ` on ${engineCount} engines` : ""}{measured.games > 0 ? " at this computer's measured speed" : ""}. You can keep building while it runs.
              </p>
            </div>

            {running && !autoBusy && !champBusy && (
              <div className="space-y-1.5" aria-live="polite">
                <div className="h-2 overflow-hidden rounded-full bg-surface-2" role="progressbar" aria-valuemin={0} aria-valuemax={totalGames} aria-valuenow={doneGames} aria-label="Games completed">
                  <div className="h-full bg-flame transition-all" style={{ width: `${totalGames ? (doneGames / totalGames) * 100 : 0}%` }} />
                </div>
                <p className="text-xs text-ink-muted">
                  {doneGames} of {totalGames} games
                  {progress && (progress.running > 1
                    ? <> · {progress.running} matchups at once ({progress.matchupIndex} of {progress.matchupCount} done)</>
                    : <> · now playing {allOpponents.find((a) => a.id === progress.archetypeId)?.name} (matchup {Math.min(progress.matchupCount, progress.matchupIndex + 1)} of {progress.matchupCount})</>)}
                  {" "}· about {remainingMin} min left
                </p>
              </div>
            )}
            {error && <p className="text-danger-ink" role="alert">{error}</p>}
          </section>

          {ready && (
            <AutoImprovePanel
              blockedReason={selected.length === 0 ? "Choose at least one opponent above." : mainCount < 40 ? "Add at least 40 cards to the main deck first." : null}
              busy={autoBusy}
              otherRunning={running && !autoBusy}
              opponents={selected.length}
              gamesPerRound={selected.length * (DEFAULT_AUTOLOOP.candidatesPerRound * DEFAULT_AUTOLOOP.screenGames + 2 * DEFAULT_AUTOLOOP.confirmTop * DEFAULT_AUTOLOOP.confirmGames)}
              minutesFor={(n) => minutesFor(n, selected.length)}
              onStart={runAuto}
              onStop={() => abortCtrl?.abort()}
              onRestore={autoUndo.restore}
              canRestore={autoUndo.canRestore}
            />
          )}

          {ready && (
            <ChampionshipPanel
              blockedReason={selected.length === 0 ? "Choose at least one opponent above." : mainCount < 40 ? "Add at least 40 cards to the main deck first." : null}
              busy={champBusy}
              otherRunning={running && !champBusy}
              opponents={selected.length}
              fieldLabel={resolvedMode === "bo1" ? "MTG Arena Bo1" : "Bo3 lists (pre-sideboard games)"}
              minutesFor={(n) => minutesFor(n, selected.length)}
              onRunBenchmark={runChampBenchmark}
              onRunOptimize={runChampOptimize}
              onStop={() => abortCtrl?.abort()}
              onApplyVariant={applyChampVariant}
              onRestore={champUndo.restore}
              canRestore={champUndo.canRestore}
            />
          )}

          {results.length > 0 && (
            <section aria-labelledby="sim-results" className="space-y-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 id="sim-results" className="text-sm font-semibold text-parchment">2. What the games say</h3>
                {tested && <p className="text-xs text-ink-subtle">{tested.scope} · {tested.games} games per matchup · tested {tested.at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</p>}
              </div>

              {deckChanged && (
                <div className="flex flex-wrap items-center gap-3 rounded-lg border border-ember/60 bg-ember/10 px-3 py-2 text-sm text-ember-ink" role="status">
                  <IconAlert size={16} />
                  Your deck changed after this test. These results describe the earlier version.
                  <button type="button" className="btn-secondary ml-auto" disabled={running} onClick={() => void start()}>Test this version</button>
                </div>
              )}

              <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3" aria-label="Verdicts">
                {verdicts.map(({ o, v }) => (
                  <li key={o.archetypeId} className={`flex min-h-[44px] items-center justify-between gap-3 rounded-lg border px-3 py-2 ${VERDICT_CLASS[v]}`}>
                    <span className="text-sm"><strong className="font-semibold">{VERDICT_TEXT[v]}</strong> vs {o.name}</span>
                    <span className="flex shrink-0 items-center gap-2">
                      <span className="text-xs tabular-nums opacity-90">{o.run.wins}-{o.run.losses}</span>
                      {(o.run.gameRecords?.length ?? 0) > 0 && (
                        <button type="button" className="rounded-md border border-current/30 px-2 py-1 text-xs font-medium hover:bg-surface-1/40" onClick={() => setReviewing(o)} aria-label={`Review games vs ${o.name}`}>Review</button>
                      )}
                    </span>
                  </li>
                ))}
              </ul>

              {allClose && (
                <p className="rounded-lg border border-ember/50 bg-ember/10 px-3 py-2 text-sm text-ember-ink">
                  <strong className="font-semibold">Early signal only.</strong> Every matchup&apos;s 95% range crosses 50%, so none of these results is clear yet. Run more games before changing the deck.
                </p>
              )}

              <div className="panel overflow-x-auto p-4">
                <table className="w-full min-w-[560px] text-left text-sm">
                  <caption className="mb-2 text-left text-xs text-ink-subtle">The dashed line marks a 50% win rate. Bars show the 95% range.</caption>
                  <thead className="whitespace-nowrap text-xs uppercase tracking-wide text-ink-subtle">
                    <tr><th className="py-2 font-medium">Opponent</th><th className="font-medium">Record</th><th className="font-medium">Win rate</th><th className="w-[34%] font-medium">95% range</th><th className="font-medium">Evidence</th><th className="font-medium"><span className="sr-only">Games</span></th></tr>
                  </thead>
                  <tbody>
                    {verdicts.map(({ o, v }) => (
                      <tr key={o.archetypeId} className="border-t border-line align-middle">
                        <td className="py-2 pr-2">{o.name}<span className="ml-1 text-xs text-ink-subtle">{o.archetypeId.startsWith("custom-") ? "custom" : pct(o.metaShare)}</span></td>
                        <td className="tabular-nums">{o.run.wins}-{o.run.losses}{o.run.draws + o.run.timeouts > 0 ? `-${o.run.draws + o.run.timeouts}` : ""}</td>
                        <td className="tabular-nums">{pct(o.run.winRate)}</td>
                        <td className="pr-3"><div className="flex items-center gap-2"><RangeBar rate={o.run.winRate} ci={o.run.ci95} verdict={v} /><span className="shrink-0 text-xs tabular-nums text-ink-subtle">{range(o.run.ci95)}</span></div></td>
                        <td title={o.assessment.reasons.join(" ")}>
                          {o.assessment.status === "ok" ? <span className="text-flame-light">Good</span>
                            : o.assessment.status === "low_confidence" ? <span className="text-ember-ink">Low</span>
                            : <span className="text-danger-ink">Withheld</span>}
                        </td>
                        <td className="pl-2 text-right">
                          {(o.run.gameRecords?.length ?? 0) > 0 && (
                            <button type="button" className="btn-ghost whitespace-nowrap text-xs" onClick={() => setReviewing(o)}>Review games</button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="mt-2 text-xs text-ink-subtle">30 or more decided games per matchup are needed for a Good evidence rating. Hover a rating for the reason.</p>
              </div>

              <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                <div className="panel p-3">
                  <p className="eyebrow">Games won</p>
                  <p className="mt-1 text-2xl font-semibold tabular-nums text-parchment">{decided.w}-{decided.l}</p>
                  <p className="text-xs text-ink-subtle">across {summary.matchups} matchup{summary.matchups === 1 ? "" : "s"}</p>
                </div>
                <div className="panel p-3">
                  <p className="eyebrow">Meta-weighted win rate</p>
                  <p className="mt-1 text-2xl font-semibold tabular-nums text-parchment">{pct(summary.weightedWinRate)}</p>
                  <p className="text-xs text-ink-subtle">95% range {range(summary.ci95) || "n/a"} · covers {pct(summary.coveredShare)} of the tested decks&apos; share</p>
                </div>
                <div className="panel p-3">
                  <p className="eyebrow">What to try next</p>
                  {weakest ? (
                    <>
                      <p className="mt-1 text-sm text-ink">{verdictOf(weakest.o) === "behind" ? `You are behind ${weakest.o.name}.` : `${weakest.o.name} had your lowest result, but it is not clear yet.`}</p>
                      <button type="button" className="btn-secondary mt-2" disabled={running} onClick={() => retest(weakest.o.archetypeId)}>Test 20 more games vs {weakest.o.name}</button>
                    </>
                  ) : <p className="mt-1 text-sm text-ink-muted">No usable matchups yet.</p>}
                </div>
              </div>

              {previous && latest && <VersionCompare previous={previous} latest={latest} onUndo={canUndo ? () => void undoLatest() : undefined} />}

              {trial && <TrialPanel trial={trial} base={baseRecord(trial.baseSignature, trial.opponents)} running={running} onKeep={() => void keepTrial()} onRevert={revertTrial} onCancel={() => abortCtrl?.abort()} />}
              {!running && !trial && hasGameDetails && <DeckTuner results={results} runs={evidence?.runs ?? []} protectedIds={evidence?.seeds ?? []} mainEntries={mainEntries} running={running} onRetest={() => void start()} onTrial={(c) => void startTrial(c)} />}
              {!running && !hasGameDetails && (
                <p className="panel p-3 text-sm text-ink-muted">Deck suggestions need turn-by-turn game details. Run &quot;Setup and Play&quot; again to update the engine.</p>
              )}
            </section>
          )}
        </>
      )}
      {ready && results.length === 0 && !running && (evidence?.runs.length ?? 0) > 0 && (
        <DeckTuner results={[]} runs={evidence!.runs} protectedIds={evidence!.seeds} mainEntries={mainEntries} running={running} onRetest={() => void start()} />
      )}
      {reviewing && <MatchReview outcome={reviewing} onClose={() => setReviewing(null)} />}
      {viewing && <OpponentDeckDialog deck={viewing} onClose={() => setViewing(null)} />}
      {adding && <AddOpponentDialog onClose={() => setAdding(false)} onAdded={(a) => { setAdding(false); setScope("custom"); setSelected((s) => [...s, a.id]); }} />}
    </div>
  );
}

/** The latest run next to the previous version of the same deck. */
function VersionCompare({ previous, latest, onUndo }: { previous: RunSummary; latest: RunSummary; onUndo?: () => void }) {
  const rate = (r: RunSummary) => (r.wins + r.losses > 0 ? r.wins / (r.wins + r.losses) : null);
  const a = rate(previous), b = rate(latest);
  const diff = a !== null && b !== null ? Math.round((b - a) * 100) : null;
  const shared = latest.matchups.filter((m) => previous.matchups.some((p) => p.id === m.id));
  const same = previous.signature === latest.signature;
  return (
    <section aria-labelledby="sim-compare" className="panel space-y-2 p-4 text-sm">
      <h3 id="sim-compare" className="text-sm font-semibold text-parchment">Compared with the previous run</h3>
      {latest.changes?.length ? <p className="text-ink-muted">Changes since then: {latest.changes.join(", ")}.</p>
        : same ? <p className="text-ink-muted">Same decklist; this run adds more games.</p>
        : <p className="text-ink-muted">The decklist changed since then.</p>}
      <p className="text-ink">
        Games won: {previous.wins}-{previous.losses} ({pct(a)}) then {latest.wins}-{latest.losses} ({pct(b)})
        {diff !== null && <span className={diff > 0 ? "text-flame-light" : diff < 0 ? "text-ember-ink" : "text-ink-muted"}> · {diff > 0 ? "+" : ""}{diff} points</span>}
      </p>
      {shared.length > 0 && (
        <ul className="grid grid-cols-1 gap-x-4 text-xs text-ink-muted sm:grid-cols-2 lg:grid-cols-3">
          {shared.map((m) => { const p = previous.matchups.find((x) => x.id === m.id)!; return <li key={m.id}>vs {m.name}: {p.wins}-{p.losses} then <span className="text-ink">{m.wins}-{m.losses}</span></li>; })}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <p className="flex-1 text-xs text-ink-subtle">With a few games per matchup, swings of 10 to 20 points are common by chance alone.</p>
        {onUndo && <button type="button" className="btn-secondary" onClick={onUndo}>Undo these changes</button>}
      </div>
    </section>
  );
}

/** Result of testing proposed changes: the current list against the list with the changes, same opponents. */
function TrialPanel({ trial, base, running, onKeep, onRevert, onCancel }: {
  trial: import("../store/testStore").TrialState;
  base: { wins: number; losses: number };
  running: boolean;
  onKeep: () => void;
  onRevert: () => void;
  onCancel: () => void;
}) {
  const variant = trial.results.reduce((acc, o) => ({ wins: acc.wins + o.run.wins, losses: acc.losses + o.run.losses }), { wins: 0, losses: 0 });
  const rate = (r: { wins: number; losses: number }) => (r.wins + r.losses > 0 ? r.wins / (r.wins + r.losses) : null);
  const cmp = compareRates(base, variant);
  const pts = (x: number) => `${x > 0 ? "+" : ""}${Math.round(x * 100)}`;
  const decided = variant.wins + variant.losses > 0;
  const verdict = !decided ? null : cmp.ci95[0] > 0 ? "better" : cmp.ci95[1] < 0 ? "worse" : "close";
  const keepFirst = verdict === "better" || (verdict === "close" && cmp.diff > 0);
  const label = trial.changes.map((c) => `${c.delta > 0 ? "+" : ""}${c.delta} ${c.name}`).join(", ");
  return (
    <section aria-labelledby="trial-title" className="panel space-y-3 p-4 text-sm" data-testid="trial-panel">
      <div>
        <h3 id="trial-title" className="text-sm font-semibold text-parchment">Testing the changes</h3>
        <p className="mt-0.5 text-xs text-ink-muted">{label}. Same {trial.opponents.length} opponent{trial.opponents.length === 1 ? "" : "s"}, {trial.games} games each.</p>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="rounded-lg border border-line p-3">
          <p className="eyebrow">Current list</p>
          <p className="mt-1 text-xl font-semibold tabular-nums text-parchment">{base.wins}-{base.losses} <span className="text-sm font-normal text-ink-muted">{pct(rate(base))}</span></p>
          <p className="text-xs text-ink-subtle">all stored games of this exact list vs these opponents</p>
        </div>
        <div className="rounded-lg border border-line p-3">
          <p className="eyebrow">With changes</p>
          <p className="mt-1 text-xl font-semibold tabular-nums text-parchment">{variant.wins}-{variant.losses} <span className="text-sm font-normal text-ink-muted">{pct(rate(variant))}</span></p>
          <p className="text-xs text-ink-subtle">{trial.status === "running" ? `${trial.results.length} of ${trial.opponents.length} matchups done` : `${variant.wins + variant.losses} decided games`}</p>
        </div>
        <div className="rounded-lg border border-line p-3">
          <p className="eyebrow">Difference</p>
          <p className={`mt-1 text-xl font-semibold tabular-nums ${verdict === "better" ? "text-flame-light" : verdict === "worse" ? "text-ember-ink" : "text-parchment"}`}>{decided ? `${pts(cmp.diff)} pts` : "n/a"}</p>
          <p className="text-xs text-ink-subtle">{decided ? `95% range ${pts(cmp.ci95[0])} to ${pts(cmp.ci95[1])} pts` : "waiting for games"}</p>
        </div>
      </div>
      {trial.status !== "running" && verdict && (
        <p className={`rounded-lg border px-3 py-2 ${verdict === "better" ? "border-flame/50 bg-flame-deep/30 text-flame-light" : verdict === "worse" ? "border-ember/60 bg-ember/10 text-ember-ink" : "border-line-strong bg-surface-2 text-ink-muted"}`} role="status">
          {verdict === "better" ? "The changes won clearly more. Keep them."
            : verdict === "worse" ? "The changes did clearly worse. Keep the current list."
            : "Too close to call: the range includes no difference. Keep whichever you prefer, or test again with more games."}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {trial.status === "running" ? (
          <button type="button" className="btn-secondary" onClick={onCancel}>Stop</button>
        ) : (
          <>
            {/* The highlighted choice follows the evidence: keep the changes only when they did better. */}
            <button type="button" className={keepFirst ? "btn-primary" : "btn-secondary"} disabled={running || !decided} onClick={onKeep}>Keep the changes</button>
            <button type="button" className={keepFirst ? "btn-secondary" : "btn-primary"} disabled={running} onClick={onRevert}>Keep the current list</button>
          </>
        )}
      </div>
    </section>
  );
}
