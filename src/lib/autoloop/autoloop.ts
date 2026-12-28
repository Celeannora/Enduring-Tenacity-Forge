/**
 * Stage changes on a private working copy, then challenge the original ONCE
 * on fresh games. No exploratory comparison releases a list.
 */
import type { TrialChange } from "../../store/testStore";
import {
  completeMeasurement, DEFAULT_VALIDATION_GAMES, effectiveGames, evaluatePromotion,
  MIN_GAIN, sameField, type Measurement, type PromotionDecision, type Tally,
} from "./promotion";

export { MIN_GAIN, type Measurement, type Tally } from "./promotion";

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
  /** Total attempts per validation arm, rounded up to equal games per opponent.
   * Below the minimum, search stays exploratory and never changes the deck. */
  validationGames?: number;
  /** Swaps screened per round. */
  candidatesPerRound: number;
  /** Screened swaps that get confirm games per round. */
  confirmTop: number;
  /** Rounds in a row without a kept swap before giving up. */
  stallRounds: number;
  /** Exploratory z threshold only. 0.674 is about 75% confidence, 1.28 about 90%. */
  keepZ?: number;
  /** Also try swaps that do not feed the engine, as a control group. */
  includeUntagged?: boolean;
}

export const DEFAULT_AUTOLOOP: AutoLoopOptions = {
  target: 0.7,
  maxRounds: 8,
  maxMinutes: 90,
  baselineGames: 12,
  screenGames: 5,
  confirmGames: 20,
  verifyGames: 20,
  validationGames: DEFAULT_VALIDATION_GAMES,
  candidatesPerRound: 6,
  confirmTop: 2,
  stallRounds: 2,
  keepZ: 0.674,
  includeUntagged: false,
};

const Z_DEFAULT = 0.674;

export type StopReason = "target" | "rounds" | "stalled" | "noCandidates" | "time" | "cancelled" | "error" | "inconclusive" | "validation";

export interface AutoLoopEvent {
  kind: "baseline" | "screen" | "confirm" | "kept" | "rejected" | "verify" | "round" | "info";
  round: number;
  text: string;
  rate: number | null;
}

export interface AutoLoopResult {
  reason: StopReason;
  /** Rate of the released deck (the original if the search did not promote). */
  rate: number | null;
  startRate: number | null;
  exploratoryRate?: number | null; // Last screen anchor, not a release estimate.
  validation?: PromotionDecision;
  rounds: number;
  /** Apply these changes as a unit, never the intermediate search selections. */
  kept: Candidate[];
  tested: number;
  screens: { synergy: boolean; diff: number }[];
  error?: string;
}

export interface AutoLoopDeps {
  opponentCount: number;
  /** Play the working list with changes applied on top. Use independent fresh
   * games per opponent, without early stopping or reusing seeds. */
  measure(changes: readonly TrialChange[], games: number): Promise<Measurement>;
  /** Play the original unmodified deck on the same field, on fresh games. */
  measureOriginal(games: number): Promise<Measurement>;
  propose(ctx: { round: number; count: number; tried: ReadonlySet<string> }): Promise<Candidate[]>;
  /** Stage on a private working copy ONLY. Do not persist changes or evidence.
   * Both supplied measurements are from this exploratory comparison alone. */
  keep(candidate: Candidate, confirm: Measurement, base: Measurement): void | Promise<void>;
  reject?(candidate: Candidate, confirm: Measurement, base: Measurement): void | Promise<void>;
  onEvent?(e: AutoLoopEvent): void;
  now?(): number;
  signal?: AbortSignal;
}

export const candidateKey = (c: Candidate) => c.changes.map((x) => `${x.oracleId}:${x.delta}`).sort().join("|");
const pct = (x: number | null) => (x == null ? "n/a" : `${Math.round(x * 100)}%`);

/** Exploratory filter, not permission to promote. Plain tallies represent a
 * pooled field; measurements use the same weighted rate as the target. */
export function holdsUp(base: Tally | Measurement, variant: Tally | Measurement, z: number = Z_DEFAULT) {
  const stats = (t: Tally | Measurement) => {
    const n = "rate" in t ? effectiveGames(t) : t.wins + t.losses;
    const p = "rate" in t ? t.rate : t.wins / n;
    return { p, variance: p == null ? Infinity : p * (1 - p) / n };
  };
  const a = stats(base), b = stats(variant);
  if (a.p == null || b.p == null) return { ok: false, diff: 0, low: -1 };
  const diff = b.p - a.p;
  const low = diff - z * Math.sqrt(a.variance + b.variance);
  return { ok: diff >= MIN_GAIN && low > 0, diff, low };
}

class Stop extends Error {
  constructor(readonly reason: "time" | "cancelled" | "inconclusive", message?: string) {
    super(message);
  }
}

export async function runAutoLoop(deps: AutoLoopDeps, opts: AutoLoopOptions): Promise<AutoLoopResult> {
  const now = deps.now ?? Date.now;
  const deadline = now() + opts.maxMinutes * 60_000;
  const opponents = deps.opponentCount;
  const budget = opts.validationGames ?? DEFAULT_VALIDATION_GAMES;
  const tried = new Set<string>();
  const staged: Candidate[] = [];
  const screens: AutoLoopResult["screens"] = [];
  let round = 0;
  let startRate: number | null = null;
  let originalRate: number | null = null;
  let rate: number | null = null;
  const emit = (kind: AutoLoopEvent["kind"], text: string, current = rate) =>
    deps.onEvent?.({ kind, round, text, rate: current });
  const finish = (reason: StopReason, validation?: PromotionDecision, error?: string): AutoLoopResult => {
    const promoted = validation?.status === "promoted";
    return {
      reason, rate: promoted ? validation.variant.rate : originalRate, startRate, exploratoryRate: rate,
      rounds: round, kept: promoted ? staged : [], tested: screens.length, screens, validation, error,
    };
  };
  const check = () => {
    if (deps.signal?.aborted) throw new Stop("cancelled");
    if (now() >= deadline) throw new Stop("time");
  };

  try {
    check();
    emit("baseline", "Testing the current list.");
    const first = await deps.measure([], opts.baselineGames);
    check();
    if (!completeMeasurement(first, opts.baselineGames, opponents)) {
      throw new Stop("inconclusive", "The baseline did not cover the complete field.");
    }
    rate = originalRate = startRate = first.rate;
    emit("baseline", `Current list: ${first.wins}-${first.losses}, ${pct(rate)}. Target ${pct(opts.target)}.`);

    const measure = async (changes: readonly TrialChange[], games: number) => {
      check();
      const m = await deps.measure(changes, games);
      check();
      if (!completeMeasurement(m, games, opponents) || !sameField(first, m)) {
        throw new Stop("inconclusive", "Missing games, unusable matchups or a changed field.");
      }
      return m;
    };

    let stalled = 0;
    let reason: StopReason;
    for (;;) {
      check();
      if (rate >= opts.target) {
        emit("verify", "Checking the apparent target on fresh games.");
        rate = (await measure([], opts.verifyGames)).rate;
        if (!staged.length) originalRate = rate;
        if (rate >= opts.target) {
          if (!staged.length) return finish("target");
          reason = "validation";
          break;
        }
      }
      if (round >= opts.maxRounds) { reason = "rounds"; break; }
      if (stalled >= opts.stallRounds) { reason = "stalled"; break; }
      round++;
      emit("round", `Round ${round} of ${opts.maxRounds}.`);

      const proposed = await deps.propose({ round, count: opts.candidatesPerRound, tried });
      check();
      const cands = proposed.filter((c) => !tried.has(candidateKey(c)));
      if (!cands.length) { reason = "noCandidates"; break; }

      const screened: { c: Candidate; diff: number }[] = [];
      for (const c of cands) {
        const m = await measure(c.changes, opts.screenGames);
        const diff = m.rate - rate;
        screened.push({ c, diff });
        screens.push({ synergy: !!c.synergy, diff });
        emit("screen", `${c.label}${c.synergy ? ` [synergy: ${c.synergy}]` : ""}: ${m.wins}-${m.losses} (${diff >= 0 ? "+" : ""}${Math.round(diff * 100)} pts on a short test).`);
      }
      screened.sort((a, b) => b.diff - a.diff);

      let selected = false;
      for (const { c, diff } of screened.slice(0, opts.confirmTop)) {
        if (diff <= 0) { tried.add(candidateKey(c)); continue; }
        // Keep the screen anchor fixed across rejections. A comparison-only
        // baseline updates the original's record, not screening or the target.
        const variant = await measure(c.changes, opts.confirmGames);
        const fresh = await measure([], opts.confirmGames);
        if (!staged.length) originalRate = fresh.rate;
        const j = holdsUp(fresh, variant, opts.keepZ);
        emit("confirm", `${c.label}: ${pct(variant.rate)} vs ${pct(fresh.rate)} on fresh games.`);
        check();
        if (j.ok) {
          await deps.keep(c, variant, fresh);
          check();
          staged.push(c);
          rate = variant.rate;
          selected = true;
          emit("info", `Staged ${c.label} for testing. Exploratory rate: ${pct(rate)}.`);
          break;
        }
        tried.add(candidateKey(c));
        await deps.reject?.(c, variant, fresh);
        emit("rejected", `Not staged: ${c.label} did not clearly beat the current list.`);
      }
      if (!selected) for (const s of screened) tried.add(candidateKey(s.c));
      stalled = selected ? 0 : stalled + 1;
    }

    check();
    if (!staged.length) return finish(reason);
    if (!Number.isSafeInteger(budget) || budget < DEFAULT_VALIDATION_GAMES) {
      throw new Stop("inconclusive", "Exploratory budget only. The original deck is unchanged.");
    }
    const games = Math.ceil(budget / opponents);
    emit("verify", `Validating the selected list against the original: ${games * opponents} fresh games each.`);
    check();
    const base = await deps.measureOriginal(games);
    check();
    const variant = await deps.measure([], games);
    check();
    if (!sameField(first, base)) throw new Stop("inconclusive", "The validation field changed after selection.");
    const decision = evaluatePromotion(base, variant, games, opponents);
    if (decision.status === "inconclusive") return finish("inconclusive", decision);
    originalRate = base.rate;
    const promoted = decision.status === "promoted";
    emit(promoted ? "kept" : "rejected", `${decision.reason} Selected: ${pct(variant.rate)}; original: ${pct(base.rate)}.`,
      promoted ? variant.rate : base.rate);
    check();
    return finish(promoted && variant.rate !== null && variant.rate >= opts.target ? "target" : reason, decision);
  } catch (e) {
    if (deps.signal?.aborted || (e instanceof Error && e.name === "AbortError")) return finish("cancelled");
    if (e instanceof Stop) return finish(e.reason, undefined, e.message || undefined);
    return finish("error", undefined, e instanceof Error ? e.message : String(e));
  }
}

export const STOP_TEXT: Record<StopReason, string> = {
  target: "Reached the target.",
  validation: "Stopped after final validation; the target was not confirmed.",
  inconclusive: "Inconclusive. No changes applied.",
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
