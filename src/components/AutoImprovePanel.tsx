import { useDialog } from "./ui/useDialog";
import { useTestStore } from "../store/testStore";
import { useEffect, useRef, useState } from "react";
import { STOP_TEXT, type AutoLoopEvent, type AutoLoopResult, type KeptSwap } from "../lib/autoloop/autoloop";
import { DEFAULT_AUTO_IMPROVE, planAutoImprove, type AutoImproveOptions } from "../lib/autoloop/autoPlan";
import { SwapList } from "./SwapList";
import { consumeRainbowFishPipelineRequest, hasRainbowFishPipelineRequest, RAINBOW_FISH_PIPELINE_EVENT } from "../lib/uiIntent";

const KEY = "etf-auto-improve-v2";
const MINUTES = [15, 30, 60, 120, 240, 480] as const;
const IDEAS = [6, 12, 16, 24] as const;
function load(): AutoImproveOptions {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<AutoImproveOptions> | null;
    if (!v || typeof v !== "object") return DEFAULT_AUTO_IMPROVE;
    return {
      maxMinutes: MINUTES.find((n) => n === v.maxMinutes) ?? null,
      ideasPerRound: IDEAS.find((n) => n === v.ideasPerRound) ?? null,
      targetWinRate: typeof v.targetWinRate === "number" && v.targetWinRate >= 0.5 && v.targetWinRate <= 0.95 ? v.targetWinRate : null,
      strict: v.strict === true,
    };
  } catch { return DEFAULT_AUTO_IMPROVE; }
}
const minutesLabel = (n: number) => (n >= 60 ? `${n / 60} hour${n === 60 ? "" : "s"}` : `${n} minutes`);
function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.ceil(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const remainingSeconds = total % 60;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return remainingSeconds > 0 ? `${minutes}m ${remainingSeconds}s` : `${minutes}m`;
  return `${remainingSeconds}s`;
}

function AdvancedSettings({ s, set, disabled }: { s: AutoImproveOptions; set: (s: AutoImproveOptions) => void; disabled: boolean }) {
  const orNull = (v: string) => (v === "" ? null : Number(v));
  return (
    <div className="mt-3 grid gap-3 text-sm sm:grid-cols-2">
      <label className="space-y-1">
        <span className="block text-ink">Time limit</span>
        <select className="field w-full" value={s.maxMinutes ?? ""} disabled={disabled} onChange={(e) => set({ ...s, maxMinutes: orNull(e.target.value) })}>
          <option value="">Automatic</option>
          {MINUTES.map((n) => <option key={n} value={n}>{minutesLabel(n)}</option>)}
        </select>
      </label>
      <label className="space-y-1">
        <span className="block text-ink">Stop at win rate</span>
        <select className="field w-full" value={s.targetWinRate ?? ""} disabled={disabled} onChange={(e) => set({ ...s, targetWinRate: orNull(e.target.value) })}>
          <option value="">Off (keep improving)</option>
          {[0.55, 0.6, 0.65, 0.7, 0.75, 0.8].map((n) => <option key={n} value={n}>{Math.round(n * 100)}%</option>)}
        </select>
      </label>
      <label className="space-y-1">
        <span className="block text-ink">Ideas tested per round</span>
        <select className="field w-full" value={s.ideasPerRound ?? ""} disabled={disabled} onChange={(e) => set({ ...s, ideasPerRound: orNull(e.target.value) })}>
          <option value="">Automatic</option>
          {IDEAS.map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
      </label>
      <label className="flex min-h-[44px] items-center gap-2 text-ink sm:self-end" title="Asks for about 95% confidence instead of 90% before a change is kept. Fewer lucky changes, but small real gains are missed more often.">
        <input type="checkbox" checked={s.strict} disabled={disabled} onChange={(e) => set({ ...s, strict: e.target.checked })} />
        Only keep very clear improvements
      </label>
    </div>
  );
}

/**
 * Auto-improve: one button that tests changes to the deck and keeps the ones
 * that win. Settings are optional and live under "Advanced".
 */
export function AutoImprovePanel({ blockedReason, pipelineBusy, pipelineStatus, busy, otherRunning, opponents, minutesFor, onStart, onBuildAndImprove, onStop, onRestore, canRestore }: {
  /** Why ordinary auto-improve cannot start right now, or null. */
  blockedReason: string | null;
  pipelineBusy: boolean;
  pipelineStatus: string | null;
  busy: boolean;
  otherRunning: boolean;
  opponents: number;
  minutesFor: (games: number) => number;
  onStart: (opts: AutoImproveOptions, onEvent: (e: AutoLoopEvent) => void) => Promise<AutoLoopResult>;
  onBuildAndImprove: (opts: AutoImproveOptions, onEvent: (e: AutoLoopEvent) => void) => Promise<AutoLoopResult>;
  onStop: () => void;
  onRestore: () => void;
  canRestore: boolean;
}) {
  const [s, setS] = useState<AutoImproveOptions>(load);
  const [events, setEvents] = useState<AutoLoopEvent[]>([]);
  const [swaps, setSwaps] = useState<KeptSwap[]>([]);
  const [result, setResult] = useState<AutoLoopResult | null>(null);
  const [pipelineConfirmOpen, setPipelineConfirmOpen] = useState(false);
  const [startPct, setStartPct] = useState<number | null>(null);
  const [timerStartedAt, setTimerStartedAt] = useState<number | null>(null);
  const [timerNow, setTimerNow] = useState(() => Date.now());
  const logRef = useRef<HTMLOListElement>(null);
  const resetCount = useTestStore((st) => st.resetCount);
  const clearRun = () => { setEvents([]); setSwaps([]); setResult(null); setStartPct(null); setTimerStartedAt(null); };
  useEffect(clearRun, [resetCount]);
  useEffect(() => { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* ignore */ } }, [s]);
  const scrollLog = () => { if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight; };
  useEffect(scrollLog, [events.length]);

  const latest = events.length > 0 ? events[events.length - 1] : null;
  const round = latest?.round ?? 0;
  const plan = planAutoImprove(s, opponents, minutesFor);
  const estimate = formatDuration(plan.totalMinutes * 60);
  const elapsedSeconds = timerStartedAt === null ? 0 : Math.max(0, Math.floor((timerNow - timerStartedAt) / 1000));
  const disabled = busy || otherRunning || blockedReason !== null;

  const onEvent = (e: AutoLoopEvent) => {
    const at = Date.now();
    setTimerStartedAt((startedAt) => startedAt ?? at);
    if (e.swap) setSwaps((xs) => [...xs, e.swap!]);
    setEvents((xs) => [...xs, e].slice(-200));
    if (e.kind === "baseline" && e.rate != null) setStartPct((p) => p ?? Math.round(e.rate! * 100));
  };
  const finish = (r: AutoLoopResult) => {
    if (r.kept.length === 0) setSwaps([]); // the final check may have undone them
    setResult(r);
  };
  const start = async () => {
    clearRun();
    finish(await onStart(s, onEvent));
  };
  const buildAndImprove = async () => {
    clearRun();
    finish(await onBuildAndImprove(s, onEvent));
  };
  const confirmBuildAndImprove = async () => {
    if (busy || otherRunning || pipelineBusy || !consumeRainbowFishPipelineRequest()) return;
    setPipelineConfirmOpen(false);
    await buildAndImprove();
  };
  const cancelBuildAndImprove = () => {
    consumeRainbowFishPipelineRequest();
    setPipelineConfirmOpen(false);
  };
  useEffect(() => {
    if (!busy || timerStartedAt === null) return;
    const timer = window.setInterval(() => setTimerNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [busy, timerStartedAt]);
  const confirmRef = useDialog(cancelBuildAndImprove, pipelineConfirmOpen);
  useEffect(() => {
    const requestConfirmation = () => {
      if (busy || otherRunning || pipelineBusy || !hasRainbowFishPipelineRequest()) return;
      setPipelineConfirmOpen(true);
    };
    requestConfirmation();
    window.addEventListener(RAINBOW_FISH_PIPELINE_EVENT, requestConfirmation);
    return () => window.removeEventListener(RAINBOW_FISH_PIPELINE_EVENT, requestConfirmation);
  }, [busy, otherRunning, pipelineBusy]);

  return (
    <section aria-labelledby="auto-title" className="panel space-y-4 p-4" data-testid="auto-improve">
      {pipelineConfirmOpen && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center overflow-y-auto bg-black/70 p-4" onMouseDown={(event) => { if (event.target === event.currentTarget) cancelBuildAndImprove(); }}>
          <div ref={confirmRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="rainbow-confirm-title" aria-describedby="rainbow-confirm-description" className="w-full max-w-xl rounded-xl border border-gold/40 bg-surface-1 p-5 shadow-2xl">
            <h2 id="rainbow-confirm-title" className="font-display text-xl text-parchment">Start the Rainbow Fish pipeline?</h2>
            <div id="rainbow-confirm-description" className="mt-3 space-y-3 text-sm text-ink-muted">
              <p>The app will analyze facts about your source mainboard cards with your selected AI provider, validate an advisory blueprint (with at most one repair request), then use it to build a separate Rainbow Fish deck.</p>
              <p>Your source deck will be saved and preserved. The new deck will then be tested against the {opponents} selected opponent deck{opponents === 1 ? "" : "s"} and improved automatically.</p>
              <div className="rounded-lg border border-line bg-surface-2/60 p-3">
                <p><strong className="text-parchment">Time estimate:</strong> AI analysis and deck building vary by provider and may take several minutes.</p>
                <p className="mt-1">Auto-improve takes up to about {estimate} after that.</p>
              </div>
              <details className="rounded-lg border border-line bg-surface-2/40 p-3">
                <summary className="cursor-pointer text-sm font-medium text-parchment">Advanced settings</summary>
                <AdvancedSettings s={s} set={setS} disabled={busy} />
              </details>
              <p className="text-sm">Requires a configured AI provider, a constructed format, at least one nonland seed card, and a selected opponent. You can stop the run after it starts.</p>
            </div>
            <div className="mt-5 flex flex-wrap justify-end gap-2">
              <button data-autofocus type="button" className="btn-secondary min-h-[44px]" onClick={cancelBuildAndImprove}>Cancel</button>
              <button type="button" className="btn-primary min-h-[44px]" disabled={busy || otherRunning || pipelineBusy} onClick={() => void confirmBuildAndImprove()}>Start Rainbow Fish</button>
            </div>
          </div>
        </div>
      )}
      <div>
        <h2 id="auto-title" className="font-display text-lg text-ink">Auto-improve</h2>
        <p className="mt-1 text-sm text-ink-muted">
          Tries different cards in many Forge games and keeps only the changes that win more. Your seed and pinned cards stay in.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        {!busy
          ? <button type="button" className="btn-primary min-h-[44px]" disabled={disabled} onClick={() => void start()}>Improve my deck</button>
          : <button type="button" className="btn-secondary min-h-[44px]" onClick={onStop}>Stop</button>}
        {!busy && opponents > 0 && <p className="text-sm text-ink-muted">Takes up to about {estimate} on this computer. You can stop at any time.</p>}
      </div>
      {!busy && !plan.fits && opponents > 0 && (
        <p className="text-sm text-ink-muted">This time limit is too short for one full round here (about {formatDuration(plan.roundMinutes * 60)}). Raise it or choose fewer opponents.</p>
      )}
      <details>
        <summary className="min-h-[36px] cursor-pointer text-sm text-ink-muted hover:text-ink">Advanced settings</summary>
        <AdvancedSettings s={s} set={setS} disabled={busy} />
        <p className="mt-3 text-sm text-ink-muted">
          Tests {plan.candidatesPerRound} ideas per round against the {opponents} deck{opponents === 1 ? "" : "s"} chosen above, about {formatDuration(plan.roundMinutes * 60)} per round. Win rates are meta-weighted Forge AI-versus-AI results, not ladder win rates.
        </p>
      </details>

      {blockedReason && <p className="text-sm text-ink-muted">{blockedReason}</p>}
      {pipelineBusy && pipelineStatus && <p className="text-sm text-ink" role="status">{pipelineStatus}</p>}
      {busy && timerStartedAt !== null && (
        <p className="text-sm text-ink" role="timer" aria-live="off">
          Elapsed {formatDuration(elapsedSeconds)} of up to about {estimate}
        </p>
      )}

      {(busy || events.length > 0) && (
        <div className="space-y-2" aria-live="polite">
          {latest && (
            <p className="text-sm text-ink">
              {busy && round > 0 ? `Round ${round}. ` : ""}
              {startPct != null && <>Started at {startPct}%. </>}
              {latest.rate != null && <>Now {Math.round(latest.rate * 100)}%.</>}
            </p>
          )}
          {busy && latest && <p className="text-sm text-ink-muted">{latest.text}</p>}
          <SwapList swaps={swaps} />
          <details onToggle={scrollLog}>
            <summary className="cursor-pointer py-1 text-xs text-ink-muted hover:text-ink">Full log ({events.length})</summary>
          <ol ref={logRef} className="mt-1 max-h-56 space-y-1 overflow-y-auto rounded-lg bg-surface-2 p-3 text-xs text-ink-muted" aria-label="Auto-improve log">
            {events.map((e, i) => (
              <li key={i} className={e.kind === "kept" ? "text-ink" : undefined}>
                {e.round > 0 && <span className="text-ink-faint">Round {e.round} · </span>}{e.text}
              </li>
            ))}
          </ol>
          </details>
        </div>
      )}

      {result && !busy && (
        <div className="space-y-2 rounded-lg border border-line p-3 text-sm" role="status">
          <p className="text-ink">
            {result.check?.held && result.rate != null && result.startRate != null
              ? <><strong>Improved from {Math.round(result.startRate * 100)}% to {Math.round(result.rate * 100)}%</strong> in a final check of {result.check.games} new games with each list.</>
              : result.check && !result.check.held
                ? "The changes looked good at first but were not ahead in the final check, so your original deck was put back."
                : result.kept.length > 0
                  ? "Your deck was changed, but the run ended before the final check, so the gain is not confirmed."
                  : "No change clearly won more games, so your deck is unchanged."}
          </p>
          <p className="text-ink-muted">
            {STOP_TEXT[result.reason]}{" "}
            {result.kept.length > 0 && `Kept ${result.kept.length} change${result.kept.length === 1 ? "" : "s"}${swaps.length === result.kept.length ? ", shown above" : `: ${result.kept.map((k) => k.label).join("; ")}`}. `}
            {result.tested > 0 && `Tested ${result.tested} idea${result.tested === 1 ? "" : "s"} over ${result.rounds} round${result.rounds === 1 ? "" : "s"}.`}
          </p>
          {result.error && <p className="text-danger-ink" role="alert">{result.error}</p>}
          {canRestore && result.kept.length > 0 && <button type="button" className="btn-secondary" onClick={onRestore}>Restore the list from before</button>}
        </div>
      )}
      {/* Resetting the run clears the summary above, not the way back to the earlier deck. */}
      {!result && !busy && canRestore && <button type="button" className="btn-secondary" onClick={onRestore}>Restore the list from before Auto-improve</button>}
    </section>
  );
}
