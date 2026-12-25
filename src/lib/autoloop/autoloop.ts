/**
 * autoloop.ts — Test the deck, change it, retest, and repeat until it reaches
 * a win rate the user chose (or runs out of rounds, time or ideas).
 *
 * This file is only the decision loop. Playing games, finding candidate swaps
 * and editing the deck are supplied by the caller, so the loop is testable
 * without a game engine.
 *
 * How a swap is judged (the same rule the manual head-to-head trial uses):
 *  1. Screen: a few games per opponent for each candidate swap.
 *  2. Confirm: the best screened swaps get more, fresh games. Only the
 *     confirm games decide, so a lucky screen cannot get a swap kept.
 *  3. Keep a swap only when it beats the current list by at least MIN_GAIN
 *     and the one-sided 75% bound on the gain (keepZ) is above zero.
 *  4. After a swap is kept and the target looks reached, the list is played
 *     once more on fresh games. The target counts only if that holds too,
 *     because the games that picked a swap flatter it.
 */
import { compareRates } from "../feedback/evidenceLedger";
import type { TrialChange } from "../../store/testStore";

export interface Tally { wins: number; losses: number }
export interface Measurement extends Tally {
  /** Meta-weighted win rate when available, otherwise the pooled rate. */
  rate: number | null;
}
export interface Candidate {
  changes: TrialChange[];
  label: string;
  /** Set when the added card feeds the engine; the text is why. Used to test whether synergy picks really win more. */
  synergy?: string;
}

export interface AutoLoopOptions {
  /** Win rate to reach, 0-1. */
  target: number;
  maxRounds: number;
  maxMinutes: number;
  /** Games per opponent. */
  baselineGames: number;
  screenGames: number;
  confirmGames: number;
  verifyGames: number;
  /** Swaps screened per round. */
  candidatesPerRound: number;
  /** Screened swaps that get confirm games per round. */
  confirmTop: number;
  /** Rounds in a row without a kept swap before giving up. */
  stallRounds: number;
  /** One-sided z a swap must clear to be kept. 0.674 is about 75% confidence, 1.28 about 90%. */
  keepZ?: number;
  /** Also try swaps that do not feed the engine, as a control group. */
  includeUntagged?: boolean;
  /**
   * Continuous-loop variant: keep testing, swapping and retesting until the
   * user stops it, the time limit runs out, or no new swaps are left. The
   * target, round limit and stall limit are ignored, and swaps rejected
   * against an earlier version of the list are reconsidered once a swap is
   * kept, because the deck they were judged on has changed.
   */
  continuous?: boolean;
}

export const DEFAULT_AUTOLOOP: AutoLoopOptions = {
  target: 0.7,
  maxRounds: 8,
  maxMinutes: 90,
  baselineGames: 12,
  screenGames: 5,
  confirmGames: 20,
  verifyGames: 20,
  candidatesPerRound: 6,
  confirmTop: 2,
  stallRounds: 2,
  keepZ: 0.674,
  includeUntagged: false,
};

/**
 * Continuous-loop preset: same game counts and keep bar as the bounded loop,
 * but no target, round or stall limit. The time limit is the only automatic
 * stop besides running out of swaps; `continuous` is what makes the loop
 * ignore the other limits, the Infinity values just make that explicit.
 */
export const DEFAULT_CONTINUOUS_LOOP: AutoLoopOptions = {
  ...DEFAULT_AUTOLOOP,
  continuous: true,
  maxRounds: Number.POSITIVE_INFINITY,
  stallRounds: Number.POSITIVE_INFINITY,
  maxMinutes: 360,
};

/** Smallest gain worth keeping, in win-rate points (0-1). */
export const MIN_GAIN = 0.02;
/** Default z: one-sided, about 75% confidence. Single-card swaps are worth a few points, so a 90% bar cannot see them at these game counts. */
const Z_DEFAULT = 0.674;

export type StopReason = "target" | "rounds" | "stalled" | "noCandidates" | "time" | "cancelled" | "error";

export interface AutoLoopEvent {
  kind: "baseline" | "screen" | "confirm" | "kept" | "rejected" | "verify" | "round" | "info";
  round: number;
  text: string;
  /** Latest win rate of the current list, 0-1. */
  rate: number | null;
}

export interface AutoLoopResult {
  reason: StopReason;
  /** Latest fresh win rate of the final list. */
  rate: number | null;
  startRate: number | null;
  rounds: number;
  kept: Candidate[];
  tested: number;
  /** Short-test point change per swap, split by whether it was picked for synergy. */
  screens: { synergy: boolean; diff: number }[];
  error?: string;
}

export interface AutoLoopDeps {
  /** Play the current list with `changes` applied on top, `games` per opponent. [] means the current list. */
  measure(changes: readonly TrialChange[], games: number): Promise<Measurement>;
  /** Swaps worth trying, best first. `tried` holds keys of swaps already rejected this run. */
  propose(ctx: { round: number; count: number; tried: ReadonlySet<string> }): Promise<Candidate[]>;
  /** Apply a kept swap to the real deck. */
  keep(candidate: Candidate, confirm: Measurement, base: Tally): void | Promise<void>;
  /** A swap that was confirmed and did not hold up. */
  reject?(candidate: Candidate, confirm: Measurement, base: Tally): void | Promise<void>;
  onEvent?(e: AutoLoopEvent): void;
  now?(): number;
  signal?: AbortSignal;
}

export const candidateKey = (c: Candidate) => c.changes.map((x) => `${x.oracleId}:${x.delta}`).sort().join("|");
const pct = (x: number | null) => (x == null ? "n/a" : `${Math.round(x * 100)}%`);

/** True when the variant is a real improvement over the base record. */
export function holdsUp(base: Tally, variant: Tally, z: number = Z_DEFAULT): { ok: boolean; diff: number; low: number } {
  const { diff, ci95 } = compareRates(base, variant);
  // compareRates reports a 95% interval; recover the standard error from it.
  const se = (ci95[1] - ci95[0]) / (2 * 1.96);
  const low = diff - z * se;
  return { ok: diff >= MIN_GAIN && low > 0, diff, low };
}

export async function runAutoLoop(deps: AutoLoopDeps, opts: AutoLoopOptions): Promise<AutoLoopResult> {
  const now = deps.now ?? Date.now;
  const started = now();
  const tried = new Set<string>();
  const kept: Candidate[] = [];
  let tested = 0;
  const screens: { synergy: boolean; diff: number }[] = [];
  let round = 0;
  let rate: number | null = null;
  let startRate: number | null = null;
  let base: Tally = { wins: 0, losses: 0 };
  const emit = (kind: AutoLoopEvent["kind"], text: string) => deps.onEvent?.({ kind, round, text, rate });
  const finish = (reason: StopReason, error?: string): AutoLoopResult => ({ reason, rate, startRate, rounds: round, kept, tested, screens, error });
  const cancelled = () => deps.signal?.aborted === true;
  const overTime = () => now() - started > opts.maxMinutes * 60_000;
  const add = (a: Tally, b: Tally): Tally => ({ wins: a.wins + b.wins, losses: a.losses + b.losses });

  try {
    const continuous = opts.continuous === true;
    if (continuous) {
      emit("info", "Continuous loop: no target, round or stall limit — runs until Stop, the time limit, or no new swaps are left.");
    }
    emit("baseline", "Testing the current list.");
    const first = await deps.measure([], opts.baselineGames);
    base = { wins: first.wins, losses: first.losses };
    rate = startRate = first.rate;
    emit("baseline", `Current list: ${first.wins}-${first.losses}, ${pct(first.rate)}. Target ${pct(opts.target)}.`);
    let needsVerify = false;
    let stalled = 0;

    for (;;) {
      if (cancelled()) return finish("cancelled");
      // In the continuous variant a reached target is just a milestone, not
      // a stop: keep hunting for further gains instead of verifying and ending.
      if (!continuous && rate != null && rate >= opts.target) {
        if (!needsVerify) return finish("target");
        emit("verify", "Looks like the target. Playing the list again on fresh games to check.");
        const v = await deps.measure([], opts.verifyGames);
        base = add(base, v);
        rate = v.rate;
        needsVerify = false;
        emit("verify", `Fresh games: ${v.wins}-${v.losses}, ${pct(v.rate)}.`);
        if (rate != null && rate >= opts.target) return finish("target");
        continue;
      }
      if (!continuous && round >= opts.maxRounds) return finish("rounds");
      if (overTime()) return finish("time");
      if (!continuous && stalled >= opts.stallRounds) return finish("stalled");
      round++;
      emit("round", continuous ? `Round ${round} (continuous).` : `Round ${round} of ${opts.maxRounds}.`);

      const cands = (await deps.propose({ round, count: opts.candidatesPerRound, tried })).filter((c) => !tried.has(candidateKey(c)));
      if (cands.length === 0) return finish("noCandidates");

      // Screen.
      const screened: { c: Candidate; diff: number; m: Measurement }[] = [];
      for (const c of cands) {
        if (cancelled()) return finish("cancelled");
        if (overTime()) return finish("time");
        const m = await deps.measure(c.changes, opts.screenGames);
        tested++;
        const { diff } = compareRates(base, m);
        screened.push({ c, diff, m });
        screens.push({ synergy: !!c.synergy, diff });
        emit("screen", `${c.label}${c.synergy ? ` [synergy: ${c.synergy}]` : ""}: ${m.wins}-${m.losses} (${diff >= 0 ? "+" : ""}${Math.round(diff * 100)} pts on a short test).`);
      }
      screened.sort((a, b) => b.diff - a.diff);

      // Confirm on fresh games.
      let keptOne = false;
      for (const s of screened.slice(0, opts.confirmTop)) {
        if (cancelled()) return finish("cancelled");
        if (overTime()) return finish("time");
        if (s.diff <= 0) { tried.add(candidateKey(s.c)); continue; }
        // Fresh games for the swap, then fresh games for the current list right after, so
        // luck and machine speed hit both sides. The old record is not used for the decision.
        const m = await deps.measure(s.c.changes, opts.confirmGames);
        const mr = m.wins / Math.max(1, m.wins + m.losses), br = base.wins / Math.max(1, base.wins + base.losses);
        if (mr < br) {
          emit("confirm", `${s.c.label}: ${m.wins}-${m.losses}, behind the current list, so no comparison run needed.`);
          tried.add(candidateKey(s.c));
          await deps.reject?.(s.c, m, base);
          emit("rejected", `Not kept: ${s.c.label} did not clearly beat the current list.`);
          continue;
        }
        if (cancelled()) return finish("cancelled");
        const fresh = await deps.measure([], opts.confirmGames);
        const j = holdsUp({ wins: fresh.wins, losses: fresh.losses }, m, opts.keepZ ?? Z_DEFAULT);
        base = add(base, fresh);
        emit("confirm", `${s.c.label}: ${m.wins}-${m.losses} against the current list's ${fresh.wins}-${fresh.losses} on the same run, ${j.diff >= 0 ? "+" : ""}${Math.round(j.diff * 100)} pts.`);
        if (j.ok) {
          await deps.keep(s.c, m, base);
          kept.push(s.c);
          if (continuous) {
            // The deck changed, so a swap judged on the old list may now
            // hold up. Forget prior rejections — but never re-try the swap
            // just kept, which would apply it a second time.
            tried.clear();
            tried.add(candidateKey(s.c));
          }
          base = { wins: m.wins, losses: m.losses };
          rate = m.rate;
          needsVerify = true;
          keptOne = true;
          emit("kept", `Kept ${s.c.label}. New list: ${pct(m.rate)}.`);
          break;
        }
        tried.add(candidateKey(s.c));
        await deps.reject?.(s.c, m, base);
        emit("rejected", `Not kept: ${s.c.label} did not clearly beat the current list.`);
      }
      // Anything that was not kept is not tried again this run.
      for (const s of screened) if (!keptOne) tried.add(candidateKey(s.c));
      stalled = keptOne ? 0 : stalled + 1;
    }
  } catch (e) {
    if (cancelled() || (e as Error).name === "AbortError") return finish("cancelled");
    return finish("error", (e as Error).message);
  }
}

export const STOP_TEXT: Record<StopReason, string> = {
  target: "Reached the target.",
  rounds: "Stopped at the round limit.",
  stalled: "Stopped: the last rounds found no swap that clearly helps.",
  noCandidates: "Stopped: no new swaps left to try.",
  time: "Stopped at the time limit.",
  cancelled: "Stopped by you.",
  error: "Stopped by an error.",
};

/** Did swaps picked for synergy do better on the short test than the others? Null until both groups have a few swaps. */
export function synergySummary(screens: readonly { synergy: boolean; diff: number }[]): string | null {
  const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
  const syn = screens.filter((x) => x.synergy).map((x) => x.diff), rest = screens.filter((x) => !x.synergy).map((x) => x.diff);
  if (syn.length < 3 || rest.length < 3) return null;
  const f = (n: number) => `${n >= 0 ? "+" : ""}${(n * 100).toFixed(1)}`;
  return `Swaps picked for synergy (${syn.length}) averaged ${f(avg(syn))} pts on the short test; the others (${rest.length}) averaged ${f(avg(rest))}. Short tests are noisy, so treat a gap under about 5 pts as no difference.`;
}
