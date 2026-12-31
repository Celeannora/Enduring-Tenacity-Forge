import { describe, expect, it } from "vitest";
import type { DeckEntry } from "../../legality";
import type { CardRecord } from "../../types";
import { finalizeRun, toEngineDeck, type GauntletArchetype, type SimulationEngine } from "../../engine";
import { capabilities, card } from "../../engine/__tests__/fixtures";
import { landSpeedCandidates, mergeCandidates } from "../candidates";
import { DEFAULT_AUTO_IMPROVE, planAutoImprove } from "../autoPlan";
import { optimizeDeckChampionship } from "../championship";

const make = (o: Partial<CardRecord> & { name: string; oracleId: string }): CardRecord => card({
  manaCost: "{1}{W}", cmc: 2, typeLine: "Creature — Human", oracleText: "", power: "2", toughness: "2",
  colorsJson: '["W"]', colorIdentityJson: '["W"]', legalityStandard: "legal", legalitiesJson: '{"standard":"legal"}',
  setCode: "FDN", collectorNumber: "1", arenaId: 1, gamesJson: '["arena","paper"]', ...o,
});
const plains = make({ name: "Plains", oracleId: "plains", manaCost: "", cmc: 0, typeLine: "Basic Land — Plains", power: null, toughness: null });
const seed = make({ name: "Seed", oracleId: "seed", oracleText: "Whenever you gain life, put a +1/+1 counter on this creature." });
const weak = Array.from({ length: 8 }, (_, i) => make({ name: `Weak ${i}`, oracleId: `weak-${i}` }));
const strong = make({ name: "Strong", oracleId: "strong", oracleText: "Lifelink", power: "3" });
const main: DeckEntry[] = [
  { card: seed, quantity: 4, board: "main" },
  ...weak.map((c) => ({ card: c, quantity: 4, board: "main" as const })),
  { card: plains, quantity: 24, board: "main" },
];
const arch: GauntletArchetype = { id: "opp", name: "Opp", colors: ["W"], metaShare: 1, sourceUrl: "https://example.test", main: [{ name: "Strong", qty: 60 }], side: [] };
const opponents = [{ archetype: arch, deck: toEngineDeck({ name: "Opp", mainboard: [{ quantity: 60, card: strong }], sideboard: [] }), cards: [strong] }];

/** Win rate comes from `rate`, which sees the copies of Strong and the seed. */
const engineWith = (rate: (copies: number, seed: number) => number): SimulationEngine => ({
  id: "forge",
  capabilities: async () => capabilities(),
  checkDeck: async (deck) => deck.main.map((e) => ({ oracleId: e.card.oracleId, supported: true, aiPlayable: "yes" as const })),
  runMatchup: async (req) => {
    const copies = req.deck.main.find((e) => e.card.oracleId === "strong")?.quantity ?? 0;
    const wins = Math.round(req.games * rate(copies, req.seed ?? 0));
    return finalizeRun({ engine: "forge", engineVersion: "t", aiProfile: req.aiProfile, seed: req.seed ?? 1, games: req.games, wins, losses: req.games - wins, draws: 0, timeouts: 0, unsupportedCards: [], aiPoorCards: [], durationMs: 1 });
  },
});
const base = { deckName: "T", main, format: "standard", protect: new Set(["seed"]), opponents, confirmSeeds: [1, 2], gamesPerOpponentPerSeed: 20 };

describe("championship optimizer promotion", () => {
  it("promotes a whole-slot upgrade, never cuts a protected seed, and verifies on held-out seeds", async () => {
    const r = await optimizeDeckChampionship({ ...base, engine: engineWith((n) => 0.4 + n * 0.08), cardPool: [strong, plains], maxRounds: 1 });
    expect(r.promotions).toHaveLength(1);
    expect(r.championMain.find((e) => e.card.oracleId === "strong")?.quantity).toBe(4);
    expect(r.championMain.find((e) => e.card.oracleId === "seed")?.quantity).toBe(4);
    expect(r.championMain.reduce((n, e) => n + e.quantity, 0)).toBe(60);
    expect(r.verification?.held).toBe(true);
  });

  it("keeps deck names within the engine's 200-character limit when merged labels are long", async () => {
    const names: string[] = [];
    const pool = Array.from({ length: 6 }, (_, i) => make({ name: `Alt ${i} ${"x".repeat(90)}`, oracleId: `alt-${i}`, oracleText: "Lifelink" }));
    const inner = engineWith(() => 0.5);
    const engine: SimulationEngine = { ...inner, runMatchup: async (req) => {
      names.push(req.deck.name);
      const alts = req.deck.main.filter((e) => e.card.oracleId.startsWith("alt-")).length;
      const wins = Math.round(req.games * (0.4 + alts * 0.15));
      return finalizeRun({ engine: "forge", engineVersion: "t", aiProfile: req.aiProfile, seed: req.seed ?? 1, games: req.games, wins, losses: req.games - wins, draws: 0, timeouts: 0, unsupportedCards: [], aiPoorCards: [], durationMs: 1 });
    } };
    const r = await optimizeDeckChampionship({ ...base, engine, cardPool: pool, maxRounds: 1, candidatesPerRound: 6 });
    expect(r.promotions[0].label.length).toBeGreaterThan(200);
    expect(Math.max(...names.map((n) => n.length))).toBeLessThanOrEqual(200);
  });

  it("keeps trying new candidates after a round without a promotion", async () => {
    const log: string[] = [];
    const pool = Array.from({ length: 20 }, (_, i) => make({ name: `Alt ${i}`, oracleId: `alt-${i}`, oracleText: "Lifelink" }));
    const r = await optimizeDeckChampionship({ ...base, engine: engineWith(() => 0.5), cardPool: pool, maxRounds: 3, candidatesPerRound: 2, onProgress: (m) => log.push(m) });
    expect(r.promotions).toHaveLength(0);
    expect(log.some((l) => l.startsWith("Round 3: screening"))).toBe(true);
    expect(r.testedCandidates).toBeGreaterThan(2);
  });

  it("restores the original list when the upgrade does not hold on held-out seeds", async () => {
    let restored = false;
    // Looks good for the baseline, screen and confirm blocks, then collapses on the later seeds.
    const engine = engineWith((n, s) => (n === 0 ? 0.5 : s > 7919 * 2.5 ? 0.3 : 0.9));
    const r = await optimizeDeckChampionship({ ...base, engine, cardPool: [strong, plains], maxRounds: 1, onRevert: () => { restored = true; } });
    expect(r.promotions).toHaveLength(1);
    expect(r.verification?.held).toBe(false);
    expect(restored).toBe(true);
    expect(r.championMain.some((e) => e.card.oracleId === "strong")).toBe(false);
  });

  /** Win rate from the copies of each named card in the deck. */
  const scored = (score: (qty: (id: string) => number) => number, onGame?: () => void): SimulationEngine => ({ ...engineWith(() => 0.5), runMatchup: async (req) => {
    onGame?.();
    const rate = score((id) => req.deck.main.find((e) => e.card.oracleId === id)?.quantity ?? 0);
    const wins = Math.round(req.games * Math.min(1, Math.max(0, rate)));
    return finalizeRun({ engine: "forge", engineVersion: "t", aiProfile: req.aiProfile, seed: req.seed ?? 1, games: req.games, wins, losses: req.games - wins, draws: 0, timeouts: 0, unsupportedCards: [], aiPoorCards: [], durationMs: 1 });
  } });
  const alts = (n: number) => Array.from({ length: n }, (_, i) => make({ name: `Alt ${i}`, oracleId: `alt-${i}`, oracleText: "Lifelink" }));

  it("takes a winning merge apart and drops the part that holds it back", async () => {
    // Each card helps alone, but Alt 1 drags the deck down once Alt 0 is there.
    const engine = scored((q) => 0.4 + (q("alt-0") ? 0.3 : 0) + (q("alt-1") ? (q("alt-0") ? -0.1 : 0.05) : 0));
    const log: string[] = [];
    const r = await optimizeDeckChampionship({ ...base, engine, cardPool: alts(2), maxRounds: 1, candidatesPerRound: 6, finalists: 1, minConfirmLift: 0.02, onProgress: (m) => log.push(m), });
    const has = (id: string) => r.championMain.some((e) => e.card.oracleId === id);
    expect(r.promotions).toHaveLength(1);
    expect(has("alt-0")).toBe(true);
    expect(has("alt-1")).toBe(false);
  });

  it("gives the better half of a round more games than the worst half", async () => {
    const log: string[] = [];
    await optimizeDeckChampionship({ ...base, confirmSeeds: [1, 2, 3, 4], engine: scored((q) => 0.5 + q("alt-0") * 0.05), cardPool: alts(12), maxRounds: 1, candidatesPerRound: 10, onProgress: (m) => log.push(m) });
    const dropped = log.filter((l) => l.includes("screen [") && / 10-10, /.test(l)), longer = log.filter((l) => l.includes("screen [") && !dropped.includes(l));
    expect(dropped.length).toBeGreaterThanOrEqual(5);
    expect(longer.length).toBeGreaterThanOrEqual(4);
  });

  it("still runs the final check when time runs out, and never proposes a change that lost before", async () => {
    let plays = 0, promoted = false;
    const engine = scored((q) => 0.4 + q("strong") * 0.08, () => { plays++; });
    const slow: SimulationEngine = { ...engine, runMatchup: async (req, o) => {
      const run = await engine.runMatchup(req, o);
      await new Promise((r) => setTimeout(r, promoted ? 400 : 0));
      return run;
    } };
    const r = await optimizeDeckChampionship({ ...base, engine: slow, cardPool: [strong, plains, ...alts(30)], maxRounds: 500, maxSearchMs: 1000, onPromotion: () => { promoted = true; }, onEvent: (e) => { if (e.kind === "verify") promoted = false; } });
    expect(r.stopReason).toBe("time");
    expect(r.verification?.held).toBe(true);
    expect(plays).toBeGreaterThan(0);

    const first = r.promotions[0];
    const key = first.changes.map((x) => `${x.oracleId}:${x.delta}`).sort().join("|");
    const again = await optimizeDeckChampionship({ ...base, engine, cardPool: [strong], maxRounds: 1, avoid: new Set([key]) });
    expect(again.promotions.some((p) => p.changes.map((x) => `${x.oracleId}:${x.delta}`).sort().join("|") === key)).toBe(false);
  });
});

describe("automatic plan", () => {
  it("plans enough games per decision and leaves room for two rounds, or says so", () => {
    for (const [opponents, perMinute] of [[4, 230], [8, 60], [1, 230], [4, 4]] as const) {
      const p = planAutoImprove(DEFAULT_AUTO_IMPROVE, opponents, (n) => n / perMinute);
      expect(p.fits).toBe(true);
      expect(p.maxSearchMs / 60_000 + 1).toBeGreaterThan(2 * p.roundMinutes);
      if (perMinute >= 60) { expect(p.confirmSeeds.length * p.gamesPerOpponentPerSeed * opponents).toBeGreaterThanOrEqual(64); expect(p.totalMinutes).toBeLessThanOrEqual(60); }
    }
    expect(planAutoImprove({ ...DEFAULT_AUTO_IMPROVE, maxMinutes: 15 }, 4, (n) => n / 4).fits).toBe(false);
  });
});

describe("candidate builders", () => {
  it("merges only candidates that touch different cards", () => {
    const c = (cut: number, add: CardRecord) => ({ label: "", changes: [
      { oracleId: `weak-${cut}`, name: "w", delta: -4 }, { oracleId: add.oracleId, name: add.name, delta: 4, card: add }] });
    const other = make({ name: "Other", oracleId: "other" });
    expect(mergeCandidates([c(0, strong), c(0, other)], main, "standard")).toBeNull();
    expect(mergeCandidates([c(0, strong), c(1, other)], main, "standard")?.changes).toHaveLength(4);
  });

  it("trades always-tapped lands for basics but leaves conditional ones", () => {
    const land = (name: string, oracleText: string) => make({ name, oracleId: name, manaCost: "", cmc: 0, typeLine: "Land", oracleText });
    const deck: DeckEntry[] = [...main,
      { card: land("Slow", "This land enters tapped.\n{T}: Add {W} or {U}."), quantity: 4, board: "main" },
      { card: land("Check", "This land enters tapped unless you control a Plains."), quantity: 4, board: "main" }];
    const [first] = landSpeedCandidates(deck, {}, []);
    expect(first.changes.map((x) => [x.name, x.delta])).toEqual([["Slow", -4], ["Plains", 4]]);
  });
});
