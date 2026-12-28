import { beforeEach, describe, expect, it, vi } from "vitest";
import { capabilities, card, deck } from "../../engine/__tests__/fixtures";
import { finalizeRun, type MatchupRequest, type SimulationRunWire } from "../../engine";
import { buildCandidates } from "../candidates";
import { applyTrialChanges, championshipHoldoutGames, optimizeDeckChampionship, runMultiSeedChampionship, type ChampionshipOptimizeInput } from "../championship";

vi.mock("../candidates", () => ({ buildCandidates: vi.fn() }));

const starter = card({ name: "Starter" });
const first = card({ name: "First" });
const second = card({ name: "Second" });
const proposal = (addition: typeof starter) => ({
  label: addition.name,
  changes: [
    { oracleId: starter.oracleId, name: starter.name, delta: -1 },
    { oracleId: addition.oracleId, name: addition.name, delta: 1, card: addition },
  ],
});

beforeEach(() => {
  vi.mocked(buildCandidates).mockReset()
    .mockResolvedValueOnce([proposal(first)])
    .mockResolvedValueOnce([proposal(second)]);
});

/** Search likes both tentative swaps. Only the final challenge can release them. */
function fixture(alter?: (run: SimulationRunWire, req: MatchupRequest, upgrades: number) => void) {
  const requests: MatchupRequest[] = [];
  const onPromotion = vi.fn();
  const input: ChampionshipOptimizeInput = {
    engine: {
      id: "forge",
      capabilities: async () => capabilities(),
      checkDeck: async () => [],
      runMatchup: async (req) => {
        requests.push(req);
        const upgrades = req.deck.main.length - 1;
        // The challenger actually loses on pooled wins, but improves on the field.
        const p = req.games === 20 ? 0.2 + upgrades * 0.35
          : !upgrades ? 0.5 : req.opponent.name === "A" ? 0.8 : 0;
        const wins = Math.round(req.games * p);
        const run: SimulationRunWire = {
          engine: "forge", engineVersion: "1", aiProfile: req.aiProfile, seed: req.seed,
          games: req.games, wins, losses: req.games - wins, draws: 0, timeouts: 0,
          unsupportedCards: [], aiPoorCards: [], durationMs: 1,
          gameRecords: [{
            game: 1, turns: 1, outcome: "win", onPlay: true,
            review: { pregame: [], truncated: false, turns: [{
              turn: 1, title: "First", active: "you",
              events: [{ type: "stack_add", text: "You cast Starter", card: "Starter" }],
            }] },
          }],
        };
        alter?.(run, req, upgrades);
        return finalizeRun(run);
      },
    },
    opponents: ["A", "B"].map((name) => ({
      archetype: {
        id: name, name, colors: [], metaShare: name === "A" ? 0.9 : 0.1,
        sourceUrl: "", main: [], side: [],
      },
      deck: deck(name, [name]),
    })),
    main: [{ card: starter, quantity: 4, board: "main" }],
    side: [{ card: card({ name: "Side" }), quantity: 1, board: "side" }],
    format: "standard", deckName: "Original", maxRounds: 2,
    aiProfile: "Reckless", perGameTimeoutSec: 45, gamesPerOpponentPerSeed: 20,
    // Deliberate collisions, including a gauntlet offset and uint32 wraparound.
    confirmSeeds: [77, 0xffffffff], screenSeeds: [77 + 7919, 7918],
    holdoutSeeds: [77, 77 + 7919, 202, 0xffffffff], onPromotion,
  };
  return { input, requests, onPromotion };
}

describe("championship final challenge", () => {
  it("uses disjoint effective seeds, freezes a whole list, and promotes once on weighted evidence", async () => {
    const { input, requests, onPromotion } = fixture();
    const result = await optimizeDeckChampionship(input);
    const plan = result.seedPlan;
    const effective = [plan.confirm, plan.screen, plan.holdout, plan.holdoutVariant]
      .flatMap((seeds) => seeds.flatMap((s) => [s, (s + 7919) >>> 0]));
    expect(new Set(effective).size).toBe(effective.length);
    expect(new Set(requests.map((r) => r.seed))).toEqual(new Set(effective));
    expect(requests.every((r) => !r.earlyStop && r.aiProfile === "Reckless"
      && r.perGameTimeoutSec === 45 && r.deck.side[0].card.name === "Side")).toBe(true);
    expect(plan.holdoutGamesPerOpponentPerSeed).toBe(75);
    expect(championshipHoldoutGames(8)).toBe(19);
    const fresh = requests.filter((r) => r.games === 75);
    expect(fresh).toHaveLength(16);
    expect(fresh.slice(0, 8).every((r) => r.deck.main.length === 1)).toBe(true);
    expect(fresh.slice(8).every((r) => r.deck.main.length === 3)).toBe(true);
    expect(result.holdout?.status).toBe("promoted");
    expect(result.initialStanding.seedRecords.map((r) => r.seed)).toEqual(plan.holdout);
    expect(result.championStanding.seedRecords.map((r) => r.seed)).toEqual(plan.holdoutVariant);
    expect(result.championStanding.rawWinRate).toBeCloseTo(0.4);
    expect(result.initialStanding.weightedWinRate).toBeCloseTo(38 / 75);
    expect(result.holdout?.diff).toBeCloseTo(0.72 - 38 / 75);
    expect(result.holdout?.low).toBeGreaterThan(0);
    expect(result.provisionalPromotions).toHaveLength(2);
    expect(result.promotions).toHaveLength(1);
    expect(onPromotion).toHaveBeenCalledExactlyOnceWith(result.promotions[0], result.championMain);
    expect(applyTrialChanges(input.main, result.promotions[0].changes)).toEqual(result.championMain);
    expect(input.main[0].quantity).toBe(4);
    // Each confirmed search list has two opponents x two seeds with one review.
    const reports = vi.mocked(buildCandidates).mock.calls.map(([args]) => args.report);
    expect(reports.map((r) => r.cards[0].castSamples)).toEqual([4, 8]);
    expect(JSON.stringify(result)).not.toContain("You cast Starter");
  });

  it("rolls back both tentative winners on fresh evidence, without trying another finalist", async () => {
    const { input, requests, onPromotion } = fixture((run, req, upgrades) => {
      if (req.games === 75 && upgrades) {
        run.wins = req.opponent.name === "A" ? 25 : 75;
        run.losses = 75 - run.wins;
      }
    });
    const result = await optimizeDeckChampionship(input);
    expect(result.holdout?.status).toBe("rejected");
    expect(result.holdout?.variant.wins).toBeGreaterThan(result.holdout!.base.wins);
    expect(result.holdout?.diff).toBeLessThan(0);
    expect(result.championStanding).toBe(result.initialStanding);
    expect(result.initialStanding.weightedWinRate).toBeCloseTo(38 / 75);
    expect(result.championMain).toEqual(input.main);
    expect(result.provisionalPromotions).toHaveLength(2);
    expect(result.promotions).toEqual([]);
    expect(requests.filter((r) => r.games === 75)).toHaveLength(16);
    expect(onPromotion).not.toHaveBeenCalled();
  });

  it.each(["timeout", "withheld", "early stop", "wrong seed", "wrong pilot"])(
    "withholds a comparison if one seed in one matchup is compromised: %s", async (problem) => {
      let damaged = false;
      const { input, onPromotion } = fixture((run, req, upgrades) => {
        if (damaged || req.games !== 75 || !upgrades) return;
        damaged = true;
        if (problem === "timeout") { run.timeouts++; run.losses--; }
        if (problem === "withheld") run.unsupportedCards.push("Unknown");
        if (problem === "early stop") run.stoppedEarly = true;
        if (problem === "wrong seed") run.seed = 77;
        if (problem === "wrong pilot") run.aiProfile = "Default";
      });
      const result = await optimizeDeckChampionship(input);
      expect(result.holdout?.status).toBe("inconclusive");
      expect(result.holdout?.variant.matchups?.[0].withheld).toBe(true);
      expect(result.championMain).toEqual(input.main);
      expect(onPromotion).not.toHaveBeenCalled();
    },
  );

  it("keeps a small challenge exploratory even when the benefit is large", async () => {
    const { input, onPromotion } = fixture();
    const result = await optimizeDeckChampionship({ ...input, holdoutGamesPerOpponentPerSeed: 10 });
    expect(result.holdout?.status).toBe("inconclusive");
    expect(result.championMain).toEqual(input.main);
    expect(onPromotion).not.toHaveBeenCalled();
  });

  it("avoids a challenge without an eligible search winner", async () => {
    const { input, requests, onPromotion } = fixture((run, req, upgrades) => {
      if (req.games === 20 && upgrades) run.unsupportedCards.push("Unknown");
    });
    const result = await optimizeDeckChampionship(input);
    expect(requests.every((r) => r.games === 20)).toBe(true);
    expect(result.holdout).toBeNull();
    expect(result.championMain).toEqual(input.main);
    expect(onPromotion).not.toHaveBeenCalled();
  });

  it("propagates cancellation even at the last progress event without applying a list", async () => {
    const { input, onPromotion } = fixture();
    const ctrl = new AbortController();
    const onProgress = (msg: string) => { if (msg.startsWith("Final challenge promoted")) ctrl.abort(); };
    await expect(optimizeDeckChampionship({ ...input, signal: ctrl.signal, onProgress }))
      .rejects.toMatchObject({ name: "AbortError" });
    expect(onPromotion).not.toHaveBeenCalled();
    expect(input.main[0].quantity).toBe(4);
  });

  it("rejects ambiguous fields before simulation", async () => {
    const { input, requests } = fixture();
    const opponents = [input.opponents[0], input.opponents[0]];
    await expect(optimizeDeckChampionship({ ...input, opponents })).rejects.toThrow(/unique opponent/);
    expect(requests).toHaveLength(0);
  });

  it("rejects invalid or repeated effective streams in standalone benchmarks", async () => {
    const { input, requests } = fixture();
    const entrant = { id: "one", name: "Original", deck: deck("Original", ["a"]) };
    for (const seeds of [[42, 42], [42, 42 + 2 ** 32], [42, 42 + 7919], [2.5], [-1]]) {
      await expect(runMultiSeedChampionship(input.engine, [entrant], input.opponents, { seeds })).rejects.toThrow(/seeds/);
    }
    expect(requests).toHaveLength(0);
  });

  it("does not test an extra copy that would put main plus side over the legal limit", async () => {
    const { input, onPromotion } = fixture();
    const result = await optimizeDeckChampionship({
      ...input,
      main: [...input.main, { card: first, quantity: 3, board: "main" }],
      side: [{ card: first, quantity: 1, board: "side" }],
    });
    expect(result.testedCandidates).toBe(0);
    expect(result.holdout).toBeNull();
    expect(onPromotion).not.toHaveBeenCalled();
  });
});
