import { useEffect, useRef, useState } from "react";
import { DEFAULT_AUTOLOOP, STOP_TEXT, synergySummary, type AutoLoopEvent, type AutoLoopOptions, type AutoLoopResult } from "../lib/autoloop/autoloop";

const KEY = "etf-autoloop-v1";
interface Saved { targetPct: number; maxRounds: number; maxMinutes: number; includeUntagged: boolean; continuous: boolean }
const DEFAULTS: Saved = { targetPct: Math.round(DEFAULT_AUTOLOOP.target * 100), maxRounds: DEFAULT_AUTOLOOP.maxRounds, maxMinutes: DEFAULT_AUTOLOOP.maxMinutes, includeUntagged: false, continuous: false };
function load(): Saved {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Saved> | null;
    return { ...DEFAULTS, ...(v && typeof v === "object" ? v : {}) };
  } catch { return DEFAULTS; }
}
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(n)));

/**
 * Auto-improve: test the deck, swap cards, retest, and repeat until the deck
 * reaches the win rate the user chose.
 */
export function AutoImprovePanel({ blockedReason, busy, otherRunning, opponents, gamesPerRound, minutesFor, onStart, onStop, onRestore, canRestore }: {
  /** Why it cannot start right now, or null. */
  blockedReason: string | null;
  busy: boolean;
  otherRunning: boolean;
  opponents: number;
  /** Games played in one round with the default options. */
  gamesPerRound: number;
  minutesFor: (games: number) => number;
  onStart: (opts: AutoLoopOptions, onEvent: (e: AutoLoopEvent) => void) => Promise<AutoLoopResult>;
  onStop: () => void;
  onRestore: () => void;
  canRestore: boolean;
}) {
  const [s, setS] = useState<Saved>(load);
  const [events, setEvents] = useState<AutoLoopEvent[]>([]);
  const [result, setResult] = useState<AutoLoopResult | null>(null);
  const [startPct, setStartPct] = useState<number | null>(null);
  const logRef = useRef<HTMLOListElement>(null);
  useEffect(() => { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* ignore */ } }, [s]);
  useEffect(() => { logRef.current?.scrollTo({ top: logRef.current.scrollHeight }); }, [events.length]);

  const latest = events.length > 0 ? events[events.length - 1] : null;
  const round = latest?.round ?? 0;
  const perRoundMin = minutesFor(gamesPerRound);
  const disabled = busy || otherRunning || blockedReason !== null;

  const start = async () => {
    setEvents([]); setResult(null); setStartPct(null);
    const opts: AutoLoopOptions = { ...DEFAULT_AUTOLOOP, target: s.targetPct / 100, maxRounds: s.maxRounds, maxMinutes: s.maxMinutes, includeUntagged: s.includeUntagged, continuous: s.continuous };
    const r = await onStart(opts, (e) => {
      setEvents((xs) => [...xs, e].slice(-200));
      if (e.kind === "baseline" && e.rate != null) setStartPct((p) => p ?? Math.round(e.rate! * 100));
    });
    setResult(r);
  };

  return (
    <section aria-labelledby="auto-title" className="panel space-y-4 p-4" data-testid="auto-improve">
      <div>
        <h2 id="auto-title" className="font-display text-lg text-ink">Auto-improve</h2>
        <p className="mt-1 text-sm text-ink-muted">
          Tests your deck, tries one-for-one card swaps, keeps only swaps that win clearly on fresh games, and repeats until it reaches your target win rate or runs out of ideas.
        </p>
      </div>

      <div className="flex flex-wrap items-end gap-4">
        <label className="space-y-1 text-sm">
          <span className="block text-ink">Target win rate</span>
          <span className="flex items-center gap-1.5">
            <input
              type="number" inputMode="numeric" min={50} max={95} step={1}
              className="field w-20" value={s.targetPct} disabled={busy || s.continuous}
              onChange={(e) => setS({ ...s, targetPct: clamp(Number(e.target.value) || 0, 50, 95) })}
            />
            <span aria-hidden>%</span>
          </span>
        </label>
        <label className="space-y-1 text-sm">
          <span className="block text-ink">Most rounds</span>
          <input
            type="number" inputMode="numeric" min={1} max={500} step={1}
            className="field w-20" value={s.maxRounds} disabled={busy || s.continuous}
            onChange={(e) => setS({ ...s, maxRounds: clamp(Math.round(Number(e.target.value)) || 1, 1, 500) })}
          />
        </label>
        <label className="space-y-1 text-sm">
          <span className="block text-ink">Time limit</span>
          <select className="field w-auto" value={s.maxMinutes} disabled={busy} onChange={(e) => setS({ ...s, maxMinutes: Number(e.target.value) })}>
            {[30, 60, 90, 180, 360].map((n) => <option key={n} value={n}>{n >= 60 ? `${n / 60} hour${n === 60 ? "" : "s"}` : `${n} minutes`}</option>)}
          </select>
        </label>
        <label className="flex min-h-[44px] items-center gap-2 text-sm text-ink" title="Adds random swaps that do not feed your engine cards. They show whether the synergy picks really win more.">
          <input type="checkbox" checked={s.includeUntagged} disabled={busy} onChange={(e) => setS({ ...s, includeUntagged: e.target.checked })} />
          Also test swaps with no synergy
        </label>
        <label className="flex min-h-[44px] items-center gap-2 text-sm text-ink" title="Keeps testing, swapping and retesting until you stop it, the time limit runs out, or no new swaps are left. Ignores the target win rate, the round limit and the stall limit, and re-tries swaps rejected against an earlier version of the list once a swap is kept.">
          <input type="checkbox" checked={s.continuous} disabled={busy} onChange={(e) => setS({ ...s, continuous: e.target.checked })} />
          Continuous loop
        </label>
        {!busy
          ? <button type="button" className="btn-secondary min-h-[44px]" disabled={disabled} onClick={() => void start()}>Start auto-improve</button>
          : <button type="button" className="btn-secondary min-h-[44px]" onClick={onStop}>Stop</button>}
      </div>

      <p className="text-xs text-ink-muted">
        Plays against the {opponents} deck{opponents === 1 ? "" : "s"} chosen above. A round takes about {perRoundMin} minute{perRoundMin === 1 ? "" : "s"} on this computer. The target is the meta-weighted win rate in Forge AI-versus-AI games, not a ladder win rate.
        {s.continuous
          ? " Continuous loop runs until you press Stop, the time limit runs out, or no new swaps are left — the target win rate and round limit above are ignored."
          : s.targetPct >= 80 && " A target this high is rarely reachable against the top meta decks; expect it to stop at the round limit."}
      </p>
      {blockedReason && <p className="text-sm text-ink-muted">{blockedReason}</p>}

      {(busy || events.length > 0) && (
        <div className="space-y-2" aria-live="polite">
          {latest && (
            <p className="text-sm text-ink">
              {busy && round > 0 ? `Round ${round} of ${s.maxRounds}. ` : ""}
              {startPct != null && <>Started at {startPct}%. </>}
              {latest.rate != null && <>Now {Math.round(latest.rate * 100)}%, target {s.targetPct}%.</>}
            </p>
          )}
          <ol ref={logRef} className="max-h-56 space-y-1 overflow-y-auto rounded-lg bg-surface-2 p-3 text-xs text-ink-muted" aria-label="Auto-improve log">
            {events.map((e, i) => (
              <li key={i} className={e.kind === "kept" ? "text-ink" : undefined}>
                {e.round > 0 && <span className="text-ink-faint">Round {e.round} · </span>}{e.text}
              </li>
            ))}
          </ol>
        </div>
      )}

      {result && !busy && (
        <div className="space-y-2 rounded-lg border border-line p-3 text-sm" role="status">
          <p className="text-ink">
            {STOP_TEXT[result.reason]}{" "}
            {result.rate != null && <>Last measured win rate: {Math.round(result.rate * 100)}%{result.startRate != null ? ` (started at ${Math.round(result.startRate * 100)}%)` : ""}.</>}
          </p>
          <p className="text-ink-muted">
            {result.kept.length === 0 ? "No swaps were kept; your deck is unchanged." : `Kept ${result.kept.length} swap${result.kept.length === 1 ? "" : "s"}: ${result.kept.map((k) => k.label).join("; ")}.`}
            {" "}Tested {result.tested} swap{result.tested === 1 ? "" : "s"} over {result.rounds} round{result.rounds === 1 ? "" : "s"}.
          </p>
          {synergySummary(result.screens) && <p className="text-ink-muted">{synergySummary(result.screens)}</p>}
          {result.error && <p className="text-danger-ink" role="alert">{result.error}</p>}
          {canRestore && result.kept.length > 0 && <button type="button" className="btn-secondary" onClick={onRestore}>Restore the list from before</button>}
        </div>
      )}
    </section>
  );
}
