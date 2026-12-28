import { describe, it, expect } from "vitest";
import { reportFromRuns, suggestChanges, DEFAULT_TUNER_SETTINGS, type EvidenceRun, type StoredGame } from "../deckFeedback";
import { packRun, unpackRun, compareRates, failedAdds, type DeckEvidence } from "../evidenceLedger";
import { rankReplacements } from "../replacements";
import type { DeckEntry } from "../../legality";
import type { CardRecord } from "../../types";
import type { SynergyCandidate } from "../../analysis/synergyRecommender";

const card = (name: string, cmc: number, typeLine: string, oracleText = "") =>
  ({ id: name, oracleId: name, name, cmc, typeLine, manaCost: null, oracleText, legalityStandard: "legal", setCode: "TST", colorsJson: "[]", keywordsJson: "[]" }) as unknown as CardRecord;

const g = (win: 0 | 1, cast: string[]): StoredGame => ({ m: "a", s: 0.1, w: win, d: cast, c: cast.map(c => [c, 2] as [string, number]), h: [], x: [], e: [], sc: false, fl: false });

describe("reportFromRuns", () => {
  const main: DeckEntry[] = [
    { card: card("Keep", 2, "Creature — Bear"), quantity: 4, board: "main" },
    { card: card("New", 2, "Creature — Bear"), quantity: 4, board: "main" },
    { card: card("Forest", 0, "Basic Land — Forest"), quantity: 22, board: "main" },
  ];
  const old: EvidenceRun = { at: 1, signature: "v1", deck: { Keep: 4, Old: 4, Forest: 22 }, games: Array.from({ length: 10 }, (_, i) => g(i < 5 ? 1 : 0, ["Keep"])) };
  const now: EvidenceRun = { at: 2, signature: "v2", deck: { Keep: 4, New: 4, Forest: 22 }, games: Array.from({ length: 6 }, (_, i) => g(i < 1 ? 1 : 0, ["Keep", "New"])) };
  const r = reportFromRuns([old, now], main, { kind: "equal" });
  const by = (n: string) => r.cards.find(c => c.name === n)!;

  it("pools games, but a card only counts games from runs that had it", () => {
    expect(r.gamesRaw).toBe(16);
    expect(by("Keep").inDeckGames).toBe(16);
    expect(by("Keep").castSamples).toBe(16);
    expect(by("New").inDeckGames).toBe(6);
    expect(by("New").castSamples).toBe(6);
  });

  it("puts weak but under-tested cards on the watch list with how many more games they need", () => {
    const set = suggestChanges(r, DEFAULT_TUNER_SETTINGS, () => 4, {});
    const w = set.watching.find(x => x.name === "New");
    expect(w?.casts).toBe(6);
    expect(w?.moreGames).toBeGreaterThan(0);
    expect(set.suggestions.find(s => s.name === "New")).toBeUndefined();
  });

  it("never cuts protected cards", () => {
    const set = suggestChanges(r, { ...DEFAULT_TUNER_SETTINGS, strength: "bold" }, () => 4, {}, new Set(["Keep", "New"]));
    expect(set.suggestions.filter(s => s.kind === "cut")).toHaveLength(0);
  });
});

describe("evidence ledger", () => {
  it("packs card ids by index and unpacks them unchanged", () => {
    const run: EvidenceRun = { at: 5, signature: "s", deck: { "aaaaaaaa-1": 4, "bbbbbbbb-2": 2 }, games: [
      { m: "x", s: 0.2, w: 1, d: ["aaaaaaaa-1"], c: [["aaaaaaaa-1", 3]], h: [["bbbbbbbb-2", 2]], x: [], e: ["bbbbbbbb-2"], sc: false, fl: null },
    ] };
    const packed = packRun(run);
    expect(JSON.stringify(packed.g)).not.toContain("aaaaaaaa");
    expect(unpackRun(JSON.parse(JSON.stringify(packed)))).toEqual(run);
  });

  it("compares win rates with a 95% range", () => {
    const close = compareRates({ wins: 10, losses: 10 }, { wins: 11, losses: 9 });
    expect(close.diff).toBeCloseTo(0.05);
    expect(close.ci95[0]).toBeLessThan(0);
    expect(close.ci95[1]).toBeGreaterThan(0);
    const clear = compareRates({ wins: 40, losses: 60 }, { wins: 70, losses: 30 });
    expect(clear.ci95[0]).toBeGreaterThan(0);
    expect(compareRates({ wins: 0, losses: 0 }, { wins: 3, losses: 1 }).ci95).toEqual([-1, 1]);
  });

  it("remembers additions that lost their test", () => {
    const ev: DeckEvidence = { runs: [], seeds: [], updatedAt: 0, trials: [
      { at: 1, changes: [{ oracleId: "bad", name: "Bad", delta: 1 }, { oracleId: "cut", name: "Cut", delta: -1 }], base: { wins: 5, losses: 5 }, variant: { wins: 3, losses: 7 }, diff: -0.2, ci95: [-0.6, 0.2], outcome: "reverted" },
      { at: 2, changes: [{ oracleId: "good", name: "Good", delta: 1 }], base: { wins: 5, losses: 5 }, variant: { wins: 7, losses: 3 }, diff: 0.2, ci95: [-0.2, 0.6], outcome: "kept" },
    ] };
    expect([...failedAdds(ev)]).toEqual(["bad"]);
  });

  it("retains joint failures as trials without blacklisting their components", () => {
    const change = (oracleId: string, delta: number) => ({ oracleId, name: oracleId, delta });
    const reverted = {
      at: 1, outcome: "reverted" as const, base: { wins: 5, losses: 5 },
      variant: { wins: 3, losses: 7 }, diff: -0.2, ci95: null,
    };
    const ev: DeckEvidence = { runs: [], seeds: [], updatedAt: 0, trials: [
      { ...reverted, changes: [change("a", 1), change("b", 1), change("old", -2)] },
      { ...reverted, changes: [change("c", 2), change("old", -1), change("other", -1)] },
      { ...reverted, changes: [change("d", 2), change("old", -2)] },
      { ...reverted, outcome: "inconclusive", changes: [change("e", 1)] },
    ] };
    expect([...failedAdds(ev)]).toEqual(["d"]);
    expect(ev.trials).toHaveLength(4);
    ev.trials.push({ ...reverted, changes: [change("b", 1), change("old", -1)] });
    expect([...failedAdds(ev)]).toEqual(["d", "b"]);
  });
});

describe("rankReplacements", () => {
  const cut = card("Slow Bear", 3, "Creature — Bear");
  const cand = (c: CardRecord, score: number): SynergyCandidate => ({ card: c, score, reasons: ["Fits the plan."], connectsTo: [], primaryAxis: "color-support" } as SynergyCandidate);
  const pool = [
    cand(card("Quick Cat", 2, "Creature — Cat"), 5),
    cand(card("Huge Wurm", 7, "Creature — Wurm"), 20),
    cand(card("Shock", 3, "Instant", "Shock deals 2 damage to any target."), 9),
    cand(card("Plains", 0, "Basic Land — Plains"), 30),
    cand(card("Tried Before", 3, "Creature — Bird"), 15),
  ];
  it("keeps the same job at a similar mana value and skips excluded cards", () => {
    const out = rankReplacements(cut, pool, new Set(["Tried Before"]));
    expect(out.map(r => r.card.name)).toEqual(["Quick Cat"]);
    expect(out[0].why).toMatch(/Same job \(threat\)/);
  });
});
