// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChampionshipPanel, type ResolvedVariantExport } from "../ChampionshipPanel";
import type { CardRecord } from "../../lib/types";
import type { ChampionshipStanding } from "../../lib/autoloop/championship";
import { evaluatePromotion, measurementFromMatchups } from "../../lib/autoloop/promotion";

// Tell React 18 act() environment is active.
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function makeCard(name: string, setCode = "TLA", collectorNumber = "228"): CardRecord {
  return {
    id: `card-${name}`,
    oracleId: `ora-${name}`,
    name,
    lang: "en",
    layout: "normal",
    cardFacesJson: null,
    manaCost: "{R}{W}",
    cmc: 2,
    colorsJson: '["R","W"]',
    colorIdentityJson: '["R","W"]',
    typeLine: "Legendary Creature — Human Ally",
    oracleText: "Create a 1/1 token.",
    keywordsJson: "[]",
    power: "2",
    toughness: "2",
    loyalty: null,
    producedManaJson: "[]",
    legalityStandard: "legal",
    legalityFuture: null,
    bannedInStandard: 0,
    legalitiesJson: '{"standard":"legal"}',
    gamesJson: '["arena","paper"]',
    arenaId: 90001,
    releasedAt: "2025-11-21",
    setCode,
    setName: "Avatar: The Last Airbender",
    setType: "expansion",
    collectorNumber,
    rarity: "rare",
    imageNormal: null,
    priceUsd: null,
    priceUsdFoil: null,
    priceEur: null,
    edhrecRank: null,
    gameChanger: 0,
    flavorText: null,
    artist: null,
    searchText: name.toLowerCase(),
    importedAt: "",
  };
}

function makeStanding(id: string, name: string, wins: number, losses: number): ChampionshipStanding {
  const games = wins + losses;
  const rawWinRate = wins / games;
  return {
    id,
    name,
    wins,
    losses,
    draws: 0,
    rawWinRate,
    weightedWinRate: rawWinRate,
    ci95: [Math.max(0, rawWinRate - 0.06), Math.min(1, rawWinRate + 0.06)],
    seedRecords: [
      { seed: 20260417, wins: Math.ceil(wins / 2), losses: Math.floor(losses / 2), draws: 0 },
      { seed: 20260418, wins: Math.floor(wins / 2), losses: Math.ceil(losses / 2), draws: 0 },
    ],
    matchups: [
      {
        archetypeId: "boros-dragons-bo1",
        name: "Boros Dragons",
        metaShare: 0.097,
        wins,
        losses,
        draws: 0,
        withheld: false,
        winRate: rawWinRate,
      },
    ],
  };
}

describe("ChampionshipPanel", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    localStorage.clear();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it("renders championship controls, compares variants head-to-head, and displays standings + matchup breakdown", async () => {
    const applied: ResolvedVariantExport[] = [];
    const onRunBenchmark = vi.fn(async (cfg, onLog) => {
      onLog(`Running ${cfg.seeds.length} seeds across ${cfg.variants.length + 1} entrants`);
      const variantId = cfg.variants[0]?.id ?? "var-1";
      const standings = [
        makeStanding(variantId, "Challenger Brew", 42, 22),
        makeStanding("active-deck", "Active Deck", 34, 30),
      ];
      const card = makeCard("Iroh, Tea Master");
      const exports: Record<string, ResolvedVariantExport> = {
        [variantId]: { id: variantId, name: "Challenger Brew", main: [{ card, quantity: 4, board: "main" }], side: [] },
        "active-deck": { id: "active-deck", name: "Active Deck", main: [{ card, quantity: 4, board: "main" }], side: [] },
      };
      return { standings, exports };
    });

    await act(async () => {
      root.render(
        <ChampionshipPanel
          blockedReason={null}
          busy={false}
          otherRunning={false}
          opponents={8}
          fieldLabel="MTG Arena Bo1"
          minutesFor={() => 3}
          onRunBenchmark={onRunBenchmark}
          onRunOptimize={vi.fn()}
          onStop={vi.fn()}
          onApplyVariant={(v) => applied.push(v)}
          onRestore={vi.fn()}
          canRestore={false}
        />,
      );
    });

    expect(container.textContent).toContain("Multi-Seed Championship & Package Optimizer");
    expect(container.textContent).toContain("MTG Arena Bo1");

    const seedInput = container.querySelector<HTMLInputElement>('input[placeholder="20261210, 8844221"]')!;
    const setSeeds = async (value: string) => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(seedInput, value);
      seedInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    for (const invalid of ["42,42", "42,4294967338", "1.5"]) {
      await setSeeds(invalid);
      expect(container.textContent).toContain("distinct integer seeds");
      expect(container.querySelector<HTMLButtonElement>("button.btn-primary")!.disabled).toBe(true);
    }
    await setSeeds("0,4294967295");
    expect(container.textContent).toContain("Benchmark deck (2 seeds)");
    await setSeeds("");

    // Open comparison drawer and add a decklist variant.
    const compareBtn = Array.from(container.querySelectorAll("button")).find((b) => b.textContent?.includes("Compare variants"));
    expect(compareBtn).toBeTruthy();
    await act(async () => {
      compareBtn!.click();
    });

    const textarea = container.querySelector("textarea")!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      setter?.call(textarea, "About\nName Challenger Brew\n\nDeck\n4 Iroh, Tea Master (TLA) 228");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });

    const addVariantBtn = Array.from(container.querySelectorAll("button")).find((b) => b.textContent?.includes("Add variant to championship"));
    await act(async () => {
      addVariantBtn!.click();
    });

    expect(container.textContent).toContain("Benchmark 2 decks (4 seeds)");

    // Run multi-seed championship benchmark.
    const benchBtn = Array.from(container.querySelectorAll("button")).find((b) => b.textContent?.includes("Benchmark 2 decks"));
    await act(async () => {
      benchBtn!.click();
    });

    expect(onRunBenchmark).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("Exploratory Championship Standings");
    expect(container.textContent).toContain("608 fresh games per list");
    expect(container.textContent).toContain("Challenger Brew");
    expect(container.textContent).toContain("42-22");
    expect(container.textContent).toContain("65.6%");
    // #1 entrant auto-expands its per-matchup breakdown immediately.
    expect(container.textContent).toContain("Matchup Breakdown — Challenger Brew");
    expect(container.textContent).toContain("Boros Dragons");

    // Clicking #2 switches the per-matchup breakdown to Active Deck.
    const expandSecondBtn = Array.from(container.querySelectorAll("button")).find((b) => b.textContent?.includes("Active Deck"));
    await act(async () => {
      expandSecondBtn!.click();
    });
    expect(container.textContent).toContain("Matchup Breakdown — Active Deck");

    // Load winning challenger variant into active editor.
    const loadBtn = Array.from(container.querySelectorAll("button")).find((b) => b.textContent === "Load into editor");
    expect(loadBtn).toBeTruthy();
    await act(async () => {
      loadBtn!.click();
    });
    expect(applied).toHaveLength(1);
    expect(applied[0].name).toBe("Challenger Brew");
  });

  it("wires multi-round championship auto-optimization and promotion summary", async () => {
    const card = makeCard("Iroh, Tea Master");
    const standing = makeStanding("champion", "Infernal Tea-House", 410, 230);
    const initialStanding = makeStanding("baseline", "Infernal Tea-House", 350, 290);
    const holdout = evaluatePromotion(
      measurementFromMatchups(initialStanding.matchups), measurementFromMatchups(standing.matchups), 640, 1,
    );
    const onRestore = vi.fn();
    const onRunOptimize = vi.fn(async (_cfg, onLog) => {
      onLog("Round 1 promoted +2 Sheltered by Ghosts");
      return {
        result: {
          initialStanding, holdout,
          provisionalPromotions: [],
          seedPlan: { screen: [1], confirm: [2], holdout: [3], holdoutVariant: [4], holdoutGamesPerOpponentPerSeed: 640 },
          championStanding: standing,
          championMain: [{ card, quantity: 4, board: "main" as const }],
          promotions: [
            {
              round: 1,
              label: "+2 Sheltered by Ghosts",
              note: "package swap",
              changes: [],
              previousWeightedWinRate: 0.547,
              newWeightedWinRate: 0.641,
              standing,
            },
          ],
          testedCandidates: 6,
        },
        championExport: {
          id: standing.id,
          name: "Infernal Tea-House",
          main: [{ card, quantity: 4, board: "main" as const }],
          side: [],
        },
      };
    });

    await act(async () => {
      root.render(
        <ChampionshipPanel
          blockedReason={null}
          busy={false}
          otherRunning={false}
          opponents={8}
          fieldLabel="MTG Arena Bo1"
          minutesFor={() => 5}
          onRunBenchmark={vi.fn()}
          onRunOptimize={onRunOptimize}
          onStop={vi.fn()}
          onApplyVariant={vi.fn()}
          onRestore={onRestore}
          canRestore={true}
        />,
      );
    });

    const optBtn = Array.from(container.querySelectorAll("button")).find((b) => b.textContent === "Auto-optimize championship");
    expect(optBtn).toBeTruthy();
    await act(async () => {
      optBtn!.click();
    });

    expect(onRunOptimize).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("Promoted 1 upgrade");
    expect(container.textContent).toContain("54.7%");
    expect(container.textContent).toContain("64.1%");
    expect(container.textContent).toContain("410-230");
    expect(container.textContent).toContain("Verified improvement in Forge");
    expect(container.textContent).toContain("One-sided 95% lower bound");

    const restoreBtn = Array.from(container.querySelectorAll("button")).find((b) => b.textContent === "Restore pre-championship list");
    expect(restoreBtn).toBeTruthy();
    await act(async () => {
      restoreBtn!.click();
    });
    expect(onRestore).toHaveBeenCalledTimes(1);
  });
});
