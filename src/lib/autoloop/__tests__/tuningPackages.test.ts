import { describe, expect, it, vi } from "vitest";
import { db } from "../../db";
import { card } from "../../engine/__tests__/fixtures";
import { DEFAULT_TUNER_SETTINGS, reportFromRuns } from "../../feedback/deckFeedback";
import { validateDeck, type DeckEntry } from "../../legality";
import type { CardRecord } from "../../types";
import { candidateKey, DEFAULT_AUTOLOOP, runAutoLoop, type Candidate } from "../autoloop";
import { buildCandidates } from "../candidates";
import { applyTrialChanges } from "../championship";
import { scoreMetaCounterCard } from "../packages";

const spell = (name: string, oracleText = "") => card({
  name, oracleText, cmc: 2, typeLine: "Creature", colorsJson: '["W"]', colorIdentityJson: '["W"]',
  legalitiesJson: '{"standard":"legal"}',
});
const entry = (card: CardRecord, quantity: number, board: DeckEntry["board"] = "main"): DeckEntry =>
  ({ card, quantity, board });
const engine = spell("Engine", "Whenever you gain life, draw a card.");
const pinned = spell("Pinned");
const locked = spell("Locked");
const source = spell("Source", "When this creature enters, you gain 3 life.");
const payoff = spell("Payoff", "Whenever you gain life, put a +1/+1 counter on this creature.");
const amplifier = spell("Amplifier", "If you would gain life, you gain twice that much life instead.");
const filler = Array.from({ length: 6 }, (_, i) => spell(`Filler ${i}`));
const main: DeckEntry[] = [
  entry(engine, 4), entry(pinned, 3), { ...entry(locked, 4), quantityLocked: true },
  ...filler.map((c) => entry(c, 4)),
  entry({ ...spell("Plains"), typeLine: "Basic Land — Plains", cmc: 0 }, 25),
];
const settings = {
  main, report: reportFromRuns([], main, { kind: "meta" }),
  format: "standard", settings: DEFAULT_TUNER_SETTINGS, count: 6,
  protect: new Set([engine.oracleId]), pins: { [pinned.oracleId]: 3 },
  tried: new Set<string>(), exclude: new Set<string>(), cardPool: [source, payoff, amplifier],
};
const additions = (candidate: Candidate) => candidate.changes.filter((c) => c.delta > 0).map((c) => c.oracleId);

describe("coordinated Forge proposals", () => {
  it("proposes balanced pairs and connected triples without touching locks, pins or protected seeds", async () => {
    const side = [entry(source, 3, "side")];
    const proposals = await buildCandidates({ ...settings, side });
    const packages = proposals.filter((c) => c.synergy?.startsWith("coordinated package:"));
    expect(packages.some((p) => additions(p).length === 2)).toBe(true);
    expect(packages.some((p) => additions(p).length === 3)).toBe(true);
    expect(proposals.some((p) => additions(p).length === 1)).toBe(true);
    expect(new Set(proposals.map(candidateKey)).size).toBe(proposals.length);
    for (const proposal of proposals) {
      expect(proposal.changes.reduce((total, c) => total + c.delta, 0)).toBe(0);
      expect(proposal.changes.some((c) => [engine, pinned, locked].some((x) => x.oracleId === c.oracleId))).toBe(false);
      const variant = applyTrialChanges(main, proposal.changes);
      expect(validateDeck([...variant, ...side], "standard").legal).toBe(true);
    }
    const tried = new Set([candidateKey(packages[0])]);
    expect((await buildCandidates({ ...settings, side, tried })).map(candidateKey)).not.toContain(candidateKey(packages[0]));
    const singles = await buildCandidates({ ...settings, side, enablePackages: false });
    expect(singles.length).toBeGreaterThan(0);
    expect(singles.every((c) => additions(c).length === 1)).toBe(true);
    const limited = await buildCandidates({ ...settings, count: 2 });
    expect(limited.map((c) => additions(c).length)).toEqual([2, 1]);
  });

  it("rejects illegal, excluded, off-color and sideboard-saturated partners before spending a slot", async () => {
    const banned = { ...spell("Banned", source.oracleText!), legalitiesJson: '{"standard":"banned"}' };
    const excluded = spell("Excluded", source.oracleText!);
    const offColor = { ...spell("Off color", source.oracleText!), colorIdentityJson: '["R"]' };
    const eligible = spell("Eligible", source.oracleText!);
    const choices = await buildCandidates({
      ...settings, count: 1, cardPool: [payoff, source, banned, excluded, offColor, eligible],
      side: [entry(source, 4, "side")], exclude: new Set([excluded.oracleId]),
    });
    expect(choices.flatMap(additions).sort()).toEqual([payoff.oracleId, eligible.oracleId].sort());
  });

  it("shares one browser pool read across packages, singles and controls", async () => {
    const query = vi.spyOn(db.cards, "where");
    try {
      await buildCandidates({ ...settings, cardPool: undefined, includeUntagged: true });
      expect(query).toHaveBeenCalledExactlyOnceWith("cmc");
    } finally {
      query.mockRestore();
    }
  });

  it("does not couple a benefit for an opponent to a self-only payoff, even without a protected engine", async () => {
    const unseeded = { ...settings, protect: new Set<string>(), cardPool: [source, payoff] };
    expect((await buildCandidates(unseeded)).some((c) => additions(c).length === 2)).toBe(true);
    const wrong = spell("Wrong recipient", "When this creature enters, target opponent gains 3 life.");
    const result = await buildCandidates({ ...unseeded, cardPool: [wrong, payoff] });
    expect(result.some((c) => additions(c).length === 2)).toBe(false);
  });

  it("blocks a 3+1 fifth copy from the feedback boost path and respects exact pins", async () => {
    const report = reportFromRuns([], main, { kind: "meta" });
    Object.assign(report, { gamesRaw: 40, games: 40, baseline: 0.5 });
    for (const c of report.cards) {
      if (c.oracleId === filler[0].oracleId) Object.assign(c, { samples: 30, castSamples: 25, impact: -0.3, winRateCast: 0.2 });
      if (c.oracleId === pinned.oracleId) Object.assign(c, { samples: 30, castSamples: 25, impact: 0.3, winRateCast: 0.8 });
    }
    const args = { ...settings, report, cardPool: [], pins: {} };
    expect((await buildCandidates(args)).flatMap(additions)).toContain(pinned.oracleId);
    expect(await buildCandidates({ ...args, side: [entry(pinned, 1, "side")] })).toEqual([]);
    expect(await buildCandidates({ ...args, pins: settings.pins })).toEqual([]);
  });

  it.each(["promoted", "rejected"])("requires fresh whole-list validation even if only the pair helps: %s", async (status) => {
    let staged = false;
    let challenges = 0;
    const tally = (p: number, n: number) => {
      const wins = Math.round(n * p);
      return { wins, losses: n - wins, rate: wins / n };
    };
    const result = await runAutoLoop({
      opponentCount: 1,
      propose: ({ count, tried }) => buildCandidates({ ...settings, count, tried, cardPool: [source, payoff] }),
      async measure(changes, games) {
        const both = [source, payoff].every((c) => changes.some((x) => x.oracleId === c.oracleId && x.delta > 0));
        return tally(both || (staged && status === "promoted") ? 0.8 : 0.5, games);
      },
      async measureOriginal(games) { challenges++; return tally(0.5, games); },
      keep() { staged = true; },
    }, { ...DEFAULT_AUTOLOOP, maxRounds: 1, candidatesPerRound: 2, target: 0.95 });
    expect(result.tested).toBe(2);
    expect(staged).toBe(true);
    expect(challenges).toBe(1);
    expect(result.validation?.status).toBe(status);
    expect(result.kept.flatMap(additions).sort()).toEqual(status === "promoted" ? [source.oracleId, payoff.oracleId].sort() : []);
  });
});

describe("anti-lifegain field proposals", () => {
  const hazards = { wardHexproofShare: 0, permanentExilePunishShare: 0, aggroSwarmShare: 0, lifegainScaleShare: 1, graveyardShare: 0 };
  it.each([
    "If a player would gain life, that player gains no life instead.",
    "If an opponent would gain life, that player loses that much life instead.",
    "Your opponents can't gain life.",
  ])("identifies opponent gain prevention: %s", (text) => {
    const card = spell("Counter", text);
    expect(scoreMetaCounterCard(card, hazards)?.reason).toContain("stops opponent lifegain");
    expect(scoreMetaCounterCard(card, { ...hazards, lifegainScaleShare: 0 })).toBeNull();
    expect(scoreMetaCounterCard({ ...card, cmc: 5 }, hazards)).toBeNull();
  });
  it.each([
    "If you would gain life, you lose that much life instead.",
    "If an opponent would gain life, you lose that much life instead.",
    "If a player would gain life, that player gains twice that much life instead.",
    "Whenever an opponent gains life, that player loses that much life.",
    "If you would gain life, you gain twice that much life instead.",
  ])("rejects self effects, amplifiers and post-gain triggers: %s", (text) => {
    expect(scoreMetaCounterCard(spell("Decoy", text), hazards)).toBeNull();
  });
});
