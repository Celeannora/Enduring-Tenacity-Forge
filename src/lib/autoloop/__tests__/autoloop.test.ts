import { describe, expect, it } from "vitest";
import { DEFAULT_AUTOLOOP, candidateKey, holdsUp, runAutoLoop, type AutoLoopDeps, type Candidate, type Measurement } from "../autoloop";
import { measurementFromMatchups } from "../promotion";

const cand = (id: string): Candidate => ({ label: `swap ${id}`, changes: [{ oracleId: id, name: id, delta: 1 }] });
const meas = (p: number, n: number): Measurement => ({ wins: Math.round(p * n), losses: n - Math.round(p * n), rate: Math.round(p * n) / n });
const opts = { ...DEFAULT_AUTOLOOP, target: 0.7, maxRounds: 5, candidatesPerRound: 3, confirmTop: 1 };

/** A fake field: the list has a true rate; each swap id adds its own gain. */
function fake(gains: Record<string, number>, start = 0.5) {
  let rate = start;
  const log: string[] = [];
  const deps: AutoLoopDeps = {
    opponentCount: 20,
    async measureOriginal(games) { return meas(start, games * 20); },
    async measure(changes, games) {
      const g = changes.reduce((n, c) => n + (gains[c.oracleId] ?? 0), 0);
      return meas(rate + g, games * 20);
    },
    async propose({ tried }) {
      return Object.keys(gains).map(cand).filter((c) => !tried.has(candidateKey(c)));
    },
    keep(c) { rate += gains[c.changes[0].oracleId] ?? 0; delete gains[c.changes[0].oracleId]; log.push(`keep ${c.changes[0].oracleId}`); },
  };
  return { deps, log, rate: () => rate };
}

describe("runAutoLoop", () => {
  it("stops before searching when the original list verifies at target", async () => {
    const f = fake({ a: 0.1 }, 0.8);
    const r = await runAutoLoop(f.deps, opts);
    expect(r.reason).toBe("target");
    expect(r.rounds).toBe(0);
    expect(f.log).toEqual([]);
  });
  it("keeps helpful swaps until the target is verified", async () => {
    const f = fake({ a: 0.1, b: 0.1, c: 0.1 });
    const r = await runAutoLoop(f.deps, opts);
    expect(r.reason).toBe("target");
    expect(r.rate).toBeGreaterThanOrEqual(0.7 - 1e-9);
    expect(r.kept.length).toBeGreaterThan(0);
  });
  it("stops at the round limit", async () => {
    const f = fake({ a: 0.05, b: 0.05, c: 0.05, d: 0.05, e: 0.05, g: 0.05, h: 0.05, i: 0.05 }, 0.4);
    const r = await runAutoLoop(f.deps, { ...opts, target: 0.95, maxRounds: 2 });
    expect(r.reason).toBe("rounds");
    expect(r.rounds).toBe(2);
  });
  it("stops when nothing helps for two rounds", async () => {
    const f = fake({ a: -0.1, b: -0.2, c: -0.1, d: -0.1, e: -0.1, g: -0.1, h: -0.1 });
    const r = await runAutoLoop(f.deps, { ...opts, maxRounds: 10 });
    expect(["stalled", "noCandidates"]).toContain(r.reason);
    expect(r.kept).toEqual([]);
  });
  it("does not keep a swap that only wins by noise", async () => {
    const f = fake({ a: 0.01 });
    const r = await runAutoLoop(f.deps, opts);
    expect(r.kept).toEqual([]);
  });
  it("compares against fresh games of the current list, not the old record", async () => {
    // The first measurement of the current list was unlucky (40%); the list is truly 60%. A useless swap is truly 60% too.
    let base = 0;
    const deps: AutoLoopDeps = {
      opponentCount: 20,
      async measureOriginal() { throw new Error("no challenge expected"); },
      async measure(changes, games) { return meas(!changes.length && base++ === 0 ? 0.4 : 0.6, games * 20); },
      async propose({ tried }) { return [cand("a")].filter((c) => !tried.has(candidateKey(c))); },
      keep() { throw new Error("should not keep"); },
    };
    const r = await runAutoLoop(deps, { ...opts, target: 0.9 });
    expect(r.reason).toBe("noCandidates");
    expect(r.kept).toEqual([]);
  });
  it("stops when cancelled", async () => {
    const ctrl = new AbortController();
    const f = fake({ a: 0.1, b: 0.1 });
    const measure = f.deps.measure;
    let n = 0;
    f.deps.measure = async (c, g) => { if (++n === 2) ctrl.abort(); return measure(c, g); };
    const r = await runAutoLoop({ ...f.deps, signal: ctrl.signal }, opts);
    expect(r.reason).toBe("cancelled");
  });
  it("reports engine errors", async () => {
    const f = fake({ a: 0.1 });
    f.deps.measure = async () => { throw new Error("engine down"); };
    const r = await runAutoLoop(f.deps, opts);
    expect(r.reason).toBe("error");
    expect(r.error).toBe("engine down");
  });
  it("stops at the time limit", async () => {
    let t = 0;
    const f = fake({ a: 0.01 });
    const r = await runAutoLoop({ ...f.deps, now: () => (t += 40 * 60_000) }, { ...opts, maxMinutes: 60, target: 0.99 });
    expect(r.reason).toBe("time");
  });
});

describe("whole-list release", () => {
  it("challenges once at the round limit, with separate fresh pairs for staging and release", async () => {
    const first = meas(0.8, 240), screen = meas(0.9, 100);
    const confirm = meas(0.65, 400), fresh = meas(0.5, 400);
    const base = meas(0.55, 600), variant = meas(0.62, 600);
    const series = [first, screen, confirm, fresh, variant];
    const calls: string[] = [];
    const f = fake({ a: 0.1 });
    const result = await runAutoLoop({
      ...f.deps,
      async measure(changes, games) {
        calls.push((changes.length ? "swap " : "current ") + games);
        return series.shift()!;
      },
      async measureOriginal(games) { calls.push("original " + games); return base; },
      keep(_, candidate, incumbent) {
        expect(candidate).toBe(confirm);
        expect(incumbent).toBe(fresh);
      },
    }, { ...opts, target: 0.95, maxRounds: 1 });
    expect(calls).toEqual(["current 12", "swap 5", "swap 20", "current 20", "original 30", "current 30"]);
    expect(result).toMatchObject({ reason: "rounds", rate: 0.62, exploratoryRate: 0.65, kept: [cand("a")] });
    expect(result.validation?.base).toBe(base);
    expect(result.validation?.variant).toBe(variant);
    expect(result.validation?.diff).toBeCloseTo(0.07);
  });

  it("does not screen by pooled wins when the field weights reverse the gain", async () => {
    const f = fake({ a: 0.1 });
    const result = await runAutoLoop({
      ...f.deps, opponentCount: 2,
      async measure(changes, games) {
        return measurementFromMatchups((changes.length ? [0.6, 0.7] : [0.7, 0.3]).map((p, i) => ({
          ...meas(p, games), archetypeId: String(i), metaShare: i ? 0.1 : 0.9,
        })));
      },
    }, { ...opts, baselineGames: 10, screenGames: 10 });
    expect(result.screens[0].diff).toBeCloseTo(-0.05);
    expect(result.kept).toEqual([]);
    expect(f.log).toEqual([]);
  });

  it("discards every stage, even a verified apparent target, after one failed challenge", async () => {
    const f = fake({ a: 0.1, b: 0.1 });
    let challenges = 0;
    const result = await runAutoLoop({
      ...f.deps,
      async measureOriginal(games) { challenges++; return meas(0.69, games * 20); },
    }, opts);
    expect(challenges).toBe(1);
    expect(f.log).toHaveLength(2);
    expect(result).toMatchObject({
      reason: "validation", kept: [], rate: 0.69, exploratoryRate: 0.7, validation: { status: "rejected" },
    });
  });

  it("allows a validated improvement without declaring a missed target", async () => {
    const f = fake({ a: 0.25 });
    const result = await runAutoLoop({
      ...f.deps,
      async measure(changes, games) {
        return games === 30 ? meas(0.6, 600) : f.deps.measure(changes, games);
      },
    }, opts);
    expect(result).toMatchObject({ reason: "validation", kept: [cand("a")], rate: 0.6 });
  });

  it("does not declare an unverified initial target", async () => {
    const f = fake({});
    const result = await runAutoLoop({
      ...f.deps, async measure(_, games) { return meas(games === 12 ? 0.8 : 0.55, games * 20); },
    }, opts);
    expect(result).toMatchObject({ reason: "noCandidates", rate: 0.55, kept: [] });
  });

  it("never silently raises an exploratory validation budget", async () => {
    const f = fake({ a: 0.1 });
    const result = await runAutoLoop({
      ...f.deps, async measureOriginal() { throw new Error("must not play"); },
    }, { ...opts, validationGames: 599 });
    expect(result).toMatchObject({ reason: "inconclusive", kept: [], rate: 0.5 });
    expect(result.validation).toBeUndefined();
  });

  it.each(["time", "cancelled", "error", "inconclusive"])("fails closed on %s during the last arm", async (reason) => {
    const f = fake({ a: 0.2 });
    const ctrl = new AbortController();
    let now = 0;
    const result = await runAutoLoop({
      ...f.deps, signal: ctrl.signal, now: () => now,
      async measure(changes, games) {
        if (games === 30) {
          if (reason === "time") now = opts.maxMinutes * 60_000;
          if (reason === "cancelled") ctrl.abort();
          if (reason === "error") throw new Error("engine failed");
          if (reason === "inconclusive") return meas(0.99, 599);
        }
        return f.deps.measure(changes, games);
      },
    }, opts);
    expect(f.log).toHaveLength(1);
    expect(result).toMatchObject({ reason, rate: 0.5, kept: [] });
    expect(result.validation?.status).not.toBe("promoted");
  });
});

describe("holdsUp", () => {
  it("needs a real gain with a bound above zero", () => {
    expect(holdsUp({ wins: 50, losses: 50 }, { wins: 51, losses: 49 }).ok).toBe(false);
    expect(holdsUp({ wins: 200, losses: 200 }, { wins: 150, losses: 100 }).ok).toBe(true);
  });
});
