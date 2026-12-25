import { describe, expect, it } from "vitest";
import type { CardRecord } from "../../types";
import type { DeckEntry } from "../../legality";
import {
  analyzeFieldHazards,
  discoverCoupledPackages,
  discoverMetaCounterSwaps,
  scoreMetaCounterCard,
  type OpponentArchetypeSummary,
} from "../packages";
import {
  applyTrialChanges,
  optimizeDeckChampionship,
  runMultiSeedChampionship,
} from "../championship";
import { finalizeRun, toEngineDeck, type GauntletArchetype, type SimulationEngine } from "../../engine";
import { capabilities, card } from "../../engine/__tests__/fixtures";

function syntheticCard(
  overrides: Partial<CardRecord> & { name: string; oracleId: string; colors?: string[] },
): CardRecord {
  const cols = overrides.colors ?? ["B"];
  const { colors: _unused, ...rest } = overrides;
  return card({
    manaCost: "{1}{B}",
    cmc: 2,
    typeLine: "Creature — Human",
    oracleText: "",
    colorsJson: JSON.stringify(cols),
    colorIdentityJson: JSON.stringify(cols),
    legalityStandard: "legal",
    legalitiesJson: JSON.stringify({ standard: "legal" }),
    setCode: "FDN",
    collectorNumber: "1",
    arenaId: 1000,
    gamesJson: '["arena","paper"]',
    ...rest,
  });
}

describe("universal field-hazard analysis & meta counter scoring (zero hardcoded card names)", () => {
  const syntheticOpponents: OpponentArchetypeSummary[] = [
    {
      id: "synth-voltron",
      name: "Synthetic Voltron",
      metaShare: 0.30,
      observedWinRate: 0.35, // Losing matchup -> weighted higher
      cards: [
        { qty: 4, typeLine: "Enchantment — Aura", cmc: 1, oracleText: "Enchant creature\nEnchanted creature gets +1/+1 and has ward {2}." },
        { qty: 4, typeLine: "Enchantment — Aura", cmc: 2, oracleText: "Enchant creature\nWhen this Aura enters, exile target nonland permanent an opponent controls until this Aura leaves the battlefield." },
        { qty: 12, typeLine: "Creature — Kor", cmc: 1, oracleText: "Hexproof from black" },
      ],
    },
    {
      id: "synth-lifegain-swarm",
      name: "Synthetic Lifegain Swarm",
      metaShare: 0.25,
      observedWinRate: 0.40,
      cards: [
        { qty: 16, typeLine: "Creature — Cleric", cmc: 1, oracleText: "Whenever you gain life, put a +1/+1 counter on this creature." },
        { qty: 8, typeLine: "Creature — Bat", cmc: 2, oracleText: "Flying, lifelink" },
      ],
    },
  ];

  it("extracts metagame hazard shares strictly from opponent oracle text, typeLine, and CMC", () => {
    const hazards = analyzeFieldHazards(syntheticOpponents);
    expect(hazards.wardHexproofShare).toBeGreaterThan(0.5);
    expect(hazards.permanentExilePunishShare).toBeGreaterThan(0.5);
    expect(hazards.aggroSwarmShare).toBeGreaterThan(0.3);
    expect(hazards.lifegainScaleShare).toBeGreaterThan(0.3);
  });

  it("scores ward-bypassing removal and mass sweepers higher than generic vanilla creatures", () => {
    const hazards = analyzeFieldHazards(syntheticOpponents);
    const wardBreaker = syntheticCard({
      oracleId: "ward-breaker",
      name: "Fictional Shadow Piercer",
      typeLine: "Enchantment",
      cmc: 2,
      oracleText: "Flash\nWhen this enchantment enters, target creature an opponent controls gets -3/-3 until end of turn.\nCreatures your opponents control can't have hexproof. Ward abilities of creatures your opponents control don't trigger.",
    });
    const sweeper = syntheticCard({
      oracleId: "low-sweeper",
      name: "Fictional Pulse Wave",
      typeLine: "Sorcery",
      cmc: 3,
      colors: ["W"],
      oracleText: "Destroy all tapped creatures.",
    });
    const vanilla = syntheticCard({
      oracleId: "vanilla-bear",
      name: "Fictional Grizzly",
      typeLine: "Creature — Bear",
      cmc: 2,
      oracleText: "",
    });

    const breakerHit = scoreMetaCounterCard(wardBreaker, hazards);
    const sweeperHit = scoreMetaCounterCard(sweeper, hazards);
    const vanillaHit = scoreMetaCounterCard(vanilla, hazards);

    expect(breakerHit).not.toBeNull();
    expect(breakerHit!.score).toBeGreaterThan(2.5);
    expect(sweeperHit).not.toBeNull();
    expect(vanillaHit).toBeNull();
  });
});

describe("universal coupled 2-card synergy package discovery", () => {
  it("discovers tap-enabler + tapped-sweeper and turn-shield + combat-engine packages from rules text", () => {
    const combatEngine = syntheticCard({
      oracleId: "combat-engine",
      name: "Fictional Unstoppable Raider",
      typeLine: "Creature — Zombie",
      cmc: 3,
      colors: ["B"],
      oracleText: "Deathtouch\nWhenever this creature deals combat damage to a player, they lose half their life, rounded up.",
    });
    const weakFillerA = syntheticCard({
      oracleId: "weak-a",
      name: "Slow Card A",
      typeLine: "Sorcery",
      cmc: 4,
      colors: ["W"],
      oracleText: "Scry 1.",
    });
    const weakFillerB = syntheticCard({
      oracleId: "weak-b",
      name: "Slow Card B",
      typeLine: "Sorcery",
      cmc: 4,
      colors: ["B"],
      oracleText: "Gain 2 life.",
    });
    const land = syntheticCard({
      oracleId: "wb-land",
      name: "Scrub Steppe",
      typeLine: "Land",
      cmc: 0,
      colors: ["W", "B"],
      oracleText: "{T}: Add {W} or {B}.",
    });

    const tapEnabler = syntheticCard({
      oracleId: "tap-lock",
      name: "Fictional Senate Decree",
      typeLine: "Enchantment",
      cmc: 1,
      colors: ["W"],
      oracleText: "Creatures your opponents control enter tapped. Whenever a creature an opponent controls enters, you gain 1 life.",
    });
    const tappedSweeper = syntheticCard({
      oracleId: "tap-sweeper",
      name: "Fictional Split Verdict",
      typeLine: "Sorcery",
      cmc: 3,
      colors: ["W"],
      oracleText: "Choose one —\n• Destroy all tapped creatures.\n• Destroy all untapped creatures.",
    });
    const turnShield = syntheticCard({
      oracleId: "turn-shield",
      name: "Fictional Peace Herald",
      typeLine: "Creature — Human Bard",
      cmc: 2,
      colors: ["W"],
      oracleText: "Mobilize 2\nYour opponents can't cast spells during your turn.",
    });

    const main: DeckEntry[] = [
      { quantity: 4, card: combatEngine, board: "main" },
      { quantity: 4, card: weakFillerA, board: "main" },
      { quantity: 4, card: weakFillerB, board: "main" },
      { quantity: 24, card: land, board: "main" },
    ];
    const pool = [combatEngine, weakFillerA, weakFillerB, land, tapEnabler, tappedSweeper, turnShield];
    const cuts = [weakFillerA, weakFillerB];
    const hazards = {
      wardHexproofShare: 0.2,
      permanentExilePunishShare: 0.3,
      aggroSwarmShare: 0.45,
      lifegainScaleShare: 0.2,
      graveyardShare: 0.1,
    };

    const packages = discoverCoupledPackages({
      pool,
      main,
      cuts,
      format: "standard",
      pins: {},
      exclude: new Set(),
      hazards,
    });

    expect(packages.length).toBeGreaterThanOrEqual(2);
    const addedIds = new Set(packages.flatMap((p) => p.changes.filter((c) => c.delta > 0).map((c) => c.oracleId)));
    expect(addedIds.has("tap-lock")).toBe(true);
    expect(addedIds.has("tap-sweeper")).toBe(true);
    expect(addedIds.has("turn-shield")).toBe(true);

    // Every package preserves exact 60-card count (net delta === 0)
    for (const pkg of packages) {
      const net = pkg.changes.reduce((sum, ch) => sum + ch.delta, 0);
      expect(net).toBe(0);
    }

    const counterSwaps = discoverMetaCounterSwaps({
      pool,
      main,
      cuts,
      format: "standard",
      pins: {},
      exclude: new Set(),
      hazards,
      limit: 3,
    });
    expect(counterSwaps.length).toBeGreaterThanOrEqual(1);
    expect(counterSwaps[0].changes.reduce((sum, ch) => sum + ch.delta, 0)).toBe(0);
  });
});

describe("multi-seed championship benchmark & universal optimizer", () => {
  const filler = syntheticCard({
    oracleId: "filler-slow",
    name: "Clunky Relic",
    typeLine: "Sorcery",
    cmc: 4,
    colors: ["B"],
    oracleText: "Draw a card.",
  });
  const counter = syntheticCard({
    oracleId: "ward-counter",
    name: "Shadow Bypass",
    typeLine: "Enchantment",
    cmc: 2,
    colors: ["B"],
    oracleText: "Flash\nWhen this enchantment enters, target creature an opponent controls gets -3/-3 until end of turn.\nCreatures your opponents control can't have hexproof. Ward abilities of creatures your opponents control don't trigger.",
  });
  const swamp = syntheticCard({
    oracleId: "basic-swamp",
    name: "Swamp",
    typeLine: "Basic Land — Swamp",
    cmc: 0,
    colors: ["B"],
    oracleText: "{T}: Add {B}.",
  });
  const oppAura = syntheticCard({
    oracleId: "opp-aura",
    name: "Spirit Mantle",
    typeLine: "Enchantment — Aura",
    cmc: 1,
    colors: ["W"],
    oracleText: "Enchant creature\nEnchanted creature gets +1/+1 and has ward {1}.",
  });

  const archA: GauntletArchetype = {
    id: "opp-auras",
    name: "Mono-White Auras",
    colors: ["W"],
    metaShare: 0.75,
    sourceUrl: "https://example.test",
    main: [{ name: "Spirit Mantle", qty: 60 }],
    side: [],
  };
  const archB: GauntletArchetype = {
    id: "opp-control",
    name: "Azorius Control",
    colors: ["W", "U"],
    metaShare: 0.25,
    sourceUrl: "https://example.test",
    main: [{ name: "Swamp", qty: 60 }],
    side: [],
  };

  const mockEngine: SimulationEngine = {
    id: "forge",
    capabilities: async () => capabilities(),
    checkDeck: async (deck) =>
      deck.main.map((e) => ({
        oracleId: e.card.oracleId,
        supported: true,
        aiPlayable: "yes" as const,
      })),
    runMatchup: async (req) => {
      const hasCounter = req.deck.main.some((e) => e.card.oracleId === "ward-counter" && e.quantity > 0);
      const isAuras = req.opponent.name === "Mono-White Auras";
      const winProb = hasCounter ? 0.75 : isAuras ? 0.25 : 0.75;
      const wins = Math.round(req.games * winProb);
      const losses = req.games - wins;
      return finalizeRun({
        engine: "forge",
        engineVersion: "2.0.16",
        aiProfile: req.aiProfile,
        seed: req.seed ?? 1,
        games: req.games,
        wins,
        losses,
        draws: 0,
        timeouts: 0,
        unsupportedCards: [],
        aiPoorCards: [],
        durationMs: 5,
      });
    },
  };

  it("computes multi-seed meta-weighted standings and promotes genuinely stronger decks", async () => {
    const baseMain: DeckEntry[] = [
      { quantity: 36, card: filler, board: "main" },
      { quantity: 24, card: swamp, board: "main" },
    ];
    const upgradedMain = applyTrialChanges(baseMain, [
      { oracleId: filler.oracleId, name: filler.name, delta: -2 },
      { oracleId: counter.oracleId, name: counter.name, delta: 2, card: counter },
    ]);

    const opponents = [
      { archetype: archA, deck: toEngineDeck({ name: archA.name, mainboard: [{ quantity: 60, card: oppAura }], sideboard: [] }), cards: [oppAura] },
      { archetype: archB, deck: toEngineDeck({ name: archB.name, mainboard: [{ quantity: 60, card: swamp }], sideboard: [] }), cards: [swamp] },
    ];

    const standings = await runMultiSeedChampionship(
      mockEngine,
      [
        { id: "base", name: "Baseline", deck: toEngineDeck({ name: "Baseline", mainboard: baseMain, sideboard: [] }) },
        { id: "up", name: "Upgraded", deck: toEngineDeck({ name: "Upgraded", mainboard: upgradedMain, sideboard: [] }) },
      ],
      opponents,
      { seeds: [101, 202], gamesPerOpponentPerSeed: 8 },
    );

    expect(standings[0].id).toBe("up");
    expect(standings[0].weightedWinRate).toBeCloseTo(0.75, 5);
    expect(standings[1].rawWinRate).toBeCloseTo(0.5, 5);
    expect(standings[1].weightedWinRate).toBeCloseTo(0.375, 5);

    const opt = await optimizeDeckChampionship({
      engine: mockEngine,
      deckName: "Baseline",
      main: baseMain,
      format: "standard",
      cardPool: [filler, counter, swamp],
      opponents,
      maxRounds: 1,
      candidatesPerRound: 4,
      screenSeeds: [101],
      confirmSeeds: [101, 202],
      gamesPerOpponentPerSeed: 8,
    });

    expect(opt.promotions.length).toBe(1);
    expect(opt.championStanding.weightedWinRate).toBeGreaterThan(opt.initialStanding.weightedWinRate! + 0.3);
    expect(opt.championMain.some((e) => e.card.oracleId === "ward-counter")).toBe(true);
  });
});
