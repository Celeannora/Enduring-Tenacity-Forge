import { describe, expect, it } from "vitest";
import { DEFAULT_AUTOLOOP, candidateKey, holdsUp, runAutoLoop, type AutoLoopDeps, type Candidate, type Measurement } from "../autoloop";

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

describe("holdsUp", () => {
  it("needs a real gain with a bound above zero", () => {
    expect(holdsUp({ wins: 50, losses: 50 }, { wins: 51, losses: 49 }).ok).toBe(false);
    expect(holdsUp({ wins: 200, losses: 200 }, { wins: 150, losses: 100 }).ok).toBe(true);
  });
});
