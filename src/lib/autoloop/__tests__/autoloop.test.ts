import { describe, expect, it } from "vitest";
import { compareMeasurements, DEFAULT_AUTOLOOP, DEFAULT_CONTINUOUS_LOOP, candidateKey, holdsUp, runAutoLoop, type AutoLoopDeps, type Candidate, type Measurement } from "../autoloop";

const cand = (id: string): Candidate => ({ label: `swap ${id}`, changes: [{ oracleId: id, name: id, delta: 1 }] });
const meas = (p: number, n = 400): Measurement => ({ wins: Math.round(p * n), losses: n - Math.round(p * n), rate: p });
const opts = { ...DEFAULT_AUTOLOOP, target: 0.7, maxRounds: 5, candidatesPerRound: 3, confirmTop: 1 };

/** A fake field: the list has a true rate; each swap id adds its own gain. */
function fake(gains: Record<string, number>, start = 0.5) {
  let rate = start;
  const log: string[] = [];
  const deps: AutoLoopDeps = {
    async measure(changes) {
      const g = changes.reduce((n, c) => n + (gains[c.oracleId] ?? 0), 0);
      return meas(rate + g);
    },
    async propose({ tried }) {
      return Object.keys(gains).map(cand).filter((c) => !tried.has(candidateKey(c)));
    },
    keep(c) { rate += gains[c.changes[0].oracleId] ?? 0; delete gains[c.changes[0].oracleId]; log.push(`keep ${c.changes[0].oracleId}`); },
  };
  return { deps, log, rate: () => rate };
}

describe("runAutoLoop", () => {
  it("stops at once when the list already meets the target", async () => {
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
  it("uses matchup weights in the fresh confirmation, not just in the screen", async () => {
    const field = (major: number, minor: number): Measurement => {
      const n = 1000;
      const majorWins = Math.round(major * n), minorWins = Math.round(minor * n);
      return {
        wins: majorWins + minorWins, losses: 2 * n - majorWins - minorWins,
        rate: 0.9 * major + 0.1 * minor,
        matchups: [
          { id: "major", metaShare: 0.9, wins: majorWins, losses: n - majorWins },
          { id: "minor", metaShare: 0.1, wins: minorWins, losses: n - minorWins },
        ],
      };
    };
    let baseRuns = 0, candidateRuns = 0, kept = false;
    const deps: AutoLoopDeps = {
      async measure(changes) {
        if (changes.length > 0) return candidateRuns++ === 0 ? field(0.6, 0.6) : field(0.5, 0.99);
        return baseRuns++ === 0 ? field(0.5, 0.5) : field(0.56, 0.8);
      },
      async propose({ tried }) { return [cand("a")].filter((c) => !tried.has(candidateKey(c))); },
      keep() { kept = true; },
    };
    const r = await runAutoLoop(deps, { ...opts, target: 0.99 });
    expect(r.kept).toEqual([]);
    expect(kept).toBe(false);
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
      async measure(changes) { if (changes.length === 0) return meas(base++ === 0 ? 0.4 : 0.6); return meas(0.6); },
      async propose({ tried }) { return [cand("a")].filter((c) => !tried.has(candidateKey(c))); },
      keep() { throw new Error("should not keep"); },
    };
    const r = await runAutoLoop(deps, { ...opts, target: 0.9 });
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

describe("continuous loop", () => {
  it("keeps going past the target and round limit until candidates run out", async () => {
    const f = fake({ a: 0.1, b: 0.1, c: 0.1 });
    const r = await runAutoLoop(f.deps, { ...DEFAULT_CONTINUOUS_LOOP, target: 0.7, maxRounds: 1, maxMinutes: 90 });
    expect(r.reason).toBe("noCandidates");
    expect(r.kept.map((k) => k.changes[0].oracleId).sort()).toEqual(["a", "b", "c"]);
    expect(r.rate).toBeGreaterThanOrEqual(0.8 - 1e-9);
    expect(f.log).toHaveLength(3);
  });
  it("does not stop on stall rounds when there are still fresh swaps to try", async () => {
    let next = 0;
    const deps: AutoLoopDeps = {
      async measure(changes) { return meas(changes.length === 0 ? 0.5 : 0.4); },
      async propose({ tried }) {
        // Fresh, losing swap each round; only the first three rounds have one.
        if (next >= 3) return [];
        return [cand(`x${next++}`)].filter((c) => !tried.has(candidateKey(c)));
      },
      keep() { throw new Error("should not keep"); },
    };
    const r = await runAutoLoop(deps, { ...DEFAULT_CONTINUOUS_LOOP, maxRounds: 1, stallRounds: 1, target: 0.99 });
    expect(r.reason).toBe("noCandidates");
    // Three rounds with a losing swap, plus the round that finds no candidates left.
    expect(r.rounds).toBe(4);
    expect(r.kept).toEqual([]);
  });
  it("reconsiders a rejected swap once a kept swap changes the deck", async () => {
    let goodKept = false;
    const deps: AutoLoopDeps = {
      async measure(changes) {
        if (changes.length === 0) return meas(0.5);
        const id = changes[0].oracleId;
        // "bad" loses until "good" is in the deck, then beats the kept list.
        return meas(id === "good" ? 0.6 : goodKept ? 0.7 : 0.4);
      },
      async propose({ tried }) {
        return [cand("bad"), cand("good")].filter((c) => !tried.has(candidateKey(c)));
      },
      keep(c) { if (c.changes[0].oracleId === "good") goodKept = true; },
    };
    const r = await runAutoLoop(deps, { ...DEFAULT_CONTINUOUS_LOOP, confirmTop: 1, maxMinutes: 90 });
    expect(r.kept.map((k) => k.changes[0].oracleId).sort()).toEqual(["bad", "good"]);
    expect(r.reason).toBe("noCandidates");
  });
  it("still stops on cancel and on the time limit", async () => {
    const ctrl = new AbortController();
    const f = fake({ a: 0.1, b: 0.1 });
    const measure = f.deps.measure;
    let n = 0;
    f.deps.measure = async (c, g) => { if (++n === 2) ctrl.abort(); return measure(c, g); };
    const cancelled = await runAutoLoop({ ...f.deps, signal: ctrl.signal }, DEFAULT_CONTINUOUS_LOOP);
    expect(cancelled.reason).toBe("cancelled");

    let t = 0;
    const timed = fake({ a: 0.1 });
    const timedRun = await runAutoLoop({ ...timed.deps, now: () => (t += 40 * 60_000) }, { ...DEFAULT_CONTINUOUS_LOOP, maxMinutes: 60 });
    expect(timedRun.reason).toBe("time");
  });
});

describe("holdsUp", () => {
  it("compares the meta-weighted rate rather than pooled games", () => {
    const base: Measurement = {
      wins: 90, losses: 110, rate: 0.81,
      matchups: [
        { id: "major", metaShare: 0.9, wins: 90, losses: 10 },
        { id: "minor", metaShare: 0.1, wins: 0, losses: 100 },
      ],
    };
    const variant: Measurement = {
      wins: 90, losses: 110, rate: 0.73,
      matchups: [
        { id: "major", metaShare: 0.9, wins: 80, losses: 20 },
        { id: "minor", metaShare: 0.1, wins: 10, losses: 90 },
      ],
    };
    expect(variant.wins / (variant.wins + variant.losses)).toBe(base.wins / (base.wins + base.losses));
    expect(compareMeasurements(base, variant).diff).toBeCloseTo(-0.08);
    expect(holdsUp(base, variant).ok).toBe(false);
  });

  it("needs a real gain with a bound above zero", () => {
    expect(holdsUp({ wins: 50, losses: 50 }, { wins: 51, losses: 49 }).ok).toBe(false);
    expect(holdsUp({ wins: 200, losses: 200 }, { wins: 150, losses: 100 }).ok).toBe(true);
  });
});
