import { describe, expect, it } from "vitest";
import { exportArena, displayName } from "../deckExporter";
import { parseDecklistText } from "../deckParser";
import { simulateHands, goldfishCard, type SimCard } from "../handSimulator";
import { buildSynergyProfile, axisLinks, cardMatchesTribe, cardGrantsTribalBenefit } from "../generator/synergyModel";
import { feedsEngine, givesOf, needsOf } from "../autoloop/synergy";
import { redundantCopyPenalty } from "../generator/weights";
import { generateSideboard } from "../generator/sideboard";
import { generateDeck } from "../generator/generator";
import { runGauntlet, nameOnlyCardRef, type GauntletArchetype } from "../engine/gauntlet";
import type { SimulationEngine } from "../engine/types";
import type { CardRecord } from "../types";
import type { DeckEntry } from "../legality";
import type { GenerateOptions } from "../generator/types";

function makeCard(overrides: Partial<CardRecord> & { name: string }): CardRecord {
  const oracleId = overrides.oracleId ?? overrides.name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  return {
    id: overrides.id ?? oracleId,
    oracleId,
    name: overrides.name,
    lang: "en",
    layout: overrides.layout ?? "normal",
    cardFacesJson: overrides.cardFacesJson ?? null,
    manaCost: overrides.manaCost ?? "{1}{B}",
    cmc: overrides.cmc ?? 2,
    colorsJson: overrides.colorsJson ?? '["B"]',
    colorIdentityJson: overrides.colorIdentityJson ?? '["B"]',
    typeLine: overrides.typeLine ?? "Creature — Demon",
    oracleText: overrides.oracleText ?? "",
    keywordsJson: overrides.keywordsJson ?? "[]",
    power: overrides.power ?? "2",
    toughness: overrides.toughness ?? "2",
    loyalty: null,
    producedManaJson: overrides.producedManaJson ?? "[]",
    legalityStandard: "legal",
    legalityFuture: "legal",
    bannedInStandard: 0,
    legalitiesJson: JSON.stringify({ standard: "legal" }),
    gamesJson: overrides.gamesJson,
    arenaId: overrides.arenaId,
    releasedAt: overrides.releasedAt,
    setCode: overrides.setCode ?? "DSK",
    setName: overrides.setName ?? "Duskmourn",
    setType: "expansion",
    collectorNumber: overrides.collectorNumber ?? "118",
    rarity: overrides.rarity ?? "rare",
    imageNormal: null,
    priceUsd: 1,
    priceUsdFoil: null,
    priceEur: null,
    edhrecRank: overrides.edhrecRank ?? 500,
    gameChanger: 0,
    flavorText: null,
    artist: null,
    searchText: `${overrides.name} ${overrides.oracleText ?? ""}`.toLowerCase(),
    importedAt: "2026-12-08T00:00:00Z",
  };
}

describe("session improvements regression suite", () => {
  it("1. exportArena preserves Split/Room full names, strips DFC/Adventure back faces, emits verified Arena (SET) NUM, and always includes About/Name", () => {
    const room = makeCard({
      name: "Unholy Annex // Ritual Chamber",
      layout: "split",
      typeLine: "Enchantment — Room // Enchantment — Room",
      setCode: "dsk",
      collectorNumber: "118",
      gamesJson: '["paper","mtgo","arena"]',
      oracleText: "At the beginning of your end step, draw a card. If you control a Demon, each opponent loses 2 life and you gain 2 life.",
    });
    const dfc = makeCard({
      name: "Aclazotz, Deepest Betrayal // Temple of the Dead",
      layout: "transform",
      typeLine: "Legendary Creature — Bat God // Land",
      setCode: "lci",
      collectorNumber: "88",
      gamesJson: '["paper","mtgo","arena"]',
    });
    const paperOnly = makeCard({
      name: "Bitter Triumph",
      layout: "normal",
      typeLine: "Instant",
      setCode: "trc",
      collectorNumber: "445",
      gamesJson: '["paper","mtgo"]',
    });
    const unreleasedFuture = makeCard({
      name: "Swamp",
      layout: "normal",
      typeLine: "Basic Land — Swamp",
      setCode: "mdd",
      collectorNumber: "296",
      gamesJson: '["paper","mtgo","arena"]',
      arenaId: null,
      releasedAt: "2099-04-09",
    });

    expect(displayName(room)).toBe("Unholy Annex // Ritual Chamber");
    expect(displayName(dfc)).toBe("Aclazotz, Deepest Betrayal");

    const exported = exportArena({
      name: "New Deck",
      mainboard: [
        { card: room, quantity: 4 },
        { card: dfc, quantity: 1 },
        { card: paperOnly, quantity: 2 },
        { card: unreleasedFuture, quantity: 3 },
      ],
      sideboard: [],
    });

    expect(exported.startsWith("About\nName ")).toBe(true);
    expect(exported).not.toContain("Name New Deck");
    expect(exported).toContain("4 Unholy Annex // Ritual Chamber (DSK) 118");
    expect(exported).toContain("1 Aclazotz, Deepest Betrayal (LCI) 88");
    // Paper-only TRC and unreleased/arenaId-null MDD printings fall back to bare names
    expect(exported).toContain("2 Bitter Triumph");
    expect(exported).not.toContain("(TRC)");
    expect(exported).toContain("3 Swamp");
    expect(exported).not.toContain("(MDD)");

    const reparsed = parseDecklistText(exported);
    expect(reparsed.unmatched).toEqual([]);
    expect(reparsed.mainboard).toHaveLength(4);
  });

  it("2. handSimulator enforces colored mana pips and supports Bo1 hand smoothing + Room/Split face costs", () => {
    const plainsOnlyDeck: SimCard[] = [
      ...Array.from({ length: 24 }, () => ({
        name: "Plains",
        cmc: 0,
        manaCost: null,
        isLand: true,
        colors: [],
        producesColors: ["W"] as ("W")[],
      })),
      ...Array.from({ length: 36 }, () => ({
        name: "Bloodletter of Aclazotz",
        cmc: 4,
        manaCost: "{1}{B}{B}{B}",
        isLand: false,
        colors: ["B"] as ("B")[],
      })),
    ];

    const summary = simulateHands(plainsOnlyDeck, 500, 7, 42);
    expect(summary.onCurveRates[4]).toBe(0);

    const gf = goldfishCard(plainsOnlyDeck, "Bloodletter of Aclazotz", 8, 500, true, 42);
    expect(gf.neverCastable).toBe(1);

    // Room card with combined CMC 8 ({2}{B} // {3}{B}{B}) is castable on Turn 3 with Swamps
    const swampRoomDeck: SimCard[] = [
      ...Array.from({ length: 26 }, () => ({
        name: "Swamp",
        cmc: 0,
        manaCost: null,
        isLand: true,
        colors: [],
        producesColors: ["B"] as ("B")[],
      })),
      ...Array.from({ length: 34 }, () => ({
        name: "Unholy Annex // Ritual Chamber",
        cmc: 8,
        manaCost: "{2}{B} // {3}{B}{B}",
        isLand: false,
        colors: ["B"] as ("B")[],
      })),
    ];
    const roomSummary = simulateHands(swampRoomDeck, 1000, 7, 42, 2, 5, { bo1Smooth: true });
    expect(roomSummary.onCurveRates[3]).toBeGreaterThan(0.5);
    const unsmoothed = simulateHands(swampRoomDeck, 2000, 7, 99, 2, 5, { bo1Smooth: false });
    const smoothed = simulateHands(swampRoomDeck, 2000, 7, 99, 2, 5, { bo1Smooth: true });
    expect(smoothed.keepRate).toBeGreaterThan(unsmoothed.keepRate);
  });

  it("3. synergyModel and autoloop/synergy detect donate, conditional Demon payoffs, and all-creature-types animators", () => {
    const iroh = makeCard({
      name: "Iroh, Tea Master",
      typeLine: "Legendary Creature — Human Noble Ally",
      oracleText: "When Iroh enters, create a Food token.\nAt the beginning of combat on your turn, you may have target opponent gain control of target permanent you control.",
    });
    const gambit = makeCard({
      name: "Greed's Gambit",
      typeLine: "Enchantment",
      oracleText: "At the beginning of your end step, you discard a card, lose 2 life, and sacrifice a creature.\nWhen this enchantment leaves the battlefield, you discard three cards, lose 6 life, and sacrifice three creatures.",
    });
    const annex = makeCard({
      name: "Unholy Annex // Ritual Chamber",
      layout: "split",
      typeLine: "Enchantment — Room // Enchantment — Room",
      oracleText: "At the beginning of your end step, draw a card. If you control a Demon, each opponent loses 2 life and you gain 2 life.",
    });
    const firdoch = makeCard({
      name: "Firdoch Core",
      typeLine: "Artifact",
      oracleText: "{T}: Add {C}.\n{3}: Until end of turn, this artifact becomes a 4/4 Scarecrow artifact creature with all creature types.",
    });

    const irohProf = buildSynergyProfile(iroh);
    const gambitProf = buildSynergyProfile(gambit);
    expect(irohProf.sourceTags.has("donate")).toBe(true);
    expect(gambitProf.payoffTags.has("donate")).toBe(true);
    expect(givesOf(iroh).has("donate")).toBe(true);
    expect(needsOf(gambit).has("donate")).toBe(true);
    expect(feedsEngine(gambit, [iroh])?.tags).toContain("donate");

    const annexProf = buildSynergyProfile(annex);
    const firdochProf = buildSynergyProfile(firdoch);
    expect(annexProf.payoffTags.has("typal")).toBe(true);
    expect(annexProf.typalRewards?.has("demon")).toBe(true);
    expect(firdochProf.typalSupplies?.has("*")).toBe(true);
    expect(axisLinks("typal", firdochProf, annexProf)).toBe(true);
    expect(cardMatchesTribe(firdoch, "Demon")).toBe(true);
    expect(cardGrantsTribalBenefit(annex, "Demon")).toBe(true);
    expect(feedsEngine(firdoch, [annex])?.tags).toContain("typal");
  });

  it("4. redundantCopyPenalty penalizes >2 copies of Paradigms and static tap-tax enchantments", () => {
    const authority = makeCard({
      name: "Authority of the Consuls",
      typeLine: "Enchantment",
      oracleText: "Creatures your opponents control enter tapped.\nWhenever a creature an opponent controls enters, you gain 1 life.",
    });
    const capstone = makeCard({
      name: "Improvisation Capstone",
      typeLine: "Sorcery — Paradigm",
      oracleText: "Paradigm (After this spell resolves, exile it.)",
    });

    expect(redundantCopyPenalty(authority, [{ card: authority, quantity: 1, board: "main" }])).toBe(0);
    expect(redundantCopyPenalty(authority, [{ card: authority, quantity: 2, board: "main" }])).toBeGreaterThan(0);
    expect(redundantCopyPenalty(capstone, [{ card: capstone, quantity: 2, board: "main" }])).toBeGreaterThan(0);
  });

  it("5. generateSideboard skips Bo1 unless mainboard uses Learn/Wish, and generator protects quantityLocked seeds over 1-of flex seeds", () => {
    const plainMain: DeckEntry[] = [{ card: makeCard({ name: "Bear", oracleText: "" }), quantity: 4, board: "main" }];
    const lessonMain: DeckEntry[] = [{ card: makeCard({ name: "Professor", oracleText: "When this creature enters, learn." }), quantity: 4, board: "main" }];
    const pool = Array.from({ length: 20 }, (_, i) => makeCard({ name: `Side ${i}`, oracleText: "Destroy target creature." }));
    const bo1Opts: GenerateOptions = { engine: "offline", format: "standard", playEnvironment: "bo1", archetype: "Midrange", colors: ["B"] };

    expect(generateSideboard(plainMain, pool, bo1Opts)).toEqual([]);
    expect(generateSideboard(lessonMain, pool, bo1Opts).length).toBeGreaterThan(0);

    // 38 flexible 1-ofs + 4 quantityLocked Iroh = 42 nonlands (> ~37 budget).
    // Previously Pass 1 skipped 1-ofs and trimmed Iroh from 4 down to 1!
    const flexSingles: DeckEntry[] = Array.from({ length: 38 }, (_, i) => ({
      card: makeCard({ name: `Flex OneOf ${i}`, oracleText: "Draw a card.", edhrecRank: 50 + i }),
      quantity: 1,
      board: "main",
    }));
    const lockedIroh = makeCard({
      name: "Iroh, Tea Master",
      oracleText: "Vanilla low rank test.",
      edhrecRank: 999999,
      colorsJson: '["B"]',
      colorIdentityJson: '["B"]',
    });
    const basicSwamp = makeCard({
      name: "Swamp",
      typeLine: "Basic Land — Swamp",
      manaCost: null,
      cmc: 0,
      colorsJson: "[]",
      colorIdentityJson: "[]",
      producedManaJson: '["B"]',
    });
    const gen = generateDeck(
      {
        engine: "offline",
        format: "standard",
        archetype: "Midrange",
        colors: ["B"],
        seedEntries: [...flexSingles, { card: lockedIroh, quantity: 4, board: "main", quantityLocked: true }],
      },
      [...flexSingles.map((e) => e.card), lockedIroh, basicSwamp],
    );
    expect(gen.entries.find((e) => e.card.oracleId === lockedIroh.oracleId)?.quantity).toBe(4);
  });

  it("6. runGauntlet fails fast when engine.checkDeck reports unsupported cards unless allowUnsupported is true", async () => {
    const engine: SimulationEngine = {
      id: "forge",
      capabilities: async () => { throw new Error("unused"); },
      checkDeck: async () => [{ oracleId: "name:MissingSOS", supported: false, aiPlayable: "unknown", reason: 'Forge has no card named "MissingSOS"' }],
      runMatchup: async () => { throw new Error("should not be reached"); },
    };
    const deck = { name: "Test", main: [{ quantity: 4, card: nameOnlyCardRef("MissingSOS") }], side: [] };
    const opp: GauntletArchetype = { id: "opp", name: "Opp", colors: [], metaShare: 0.2, sourceUrl: "https://magic.gg", main: [{ name: "Swamp", qty: 60 }], side: [] };

    await expect(
      runGauntlet(engine, deck, [{ archetype: opp, deck }], { games: 2, seed: 1, aiProfile: "Default" })
    ).rejects.toThrow(/unsupported engine card/i);
  });
});
