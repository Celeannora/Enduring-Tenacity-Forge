// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { ForgeSimPanel } from "../ForgeSimPanel";
import { useDeckStore } from "../../store/deckStore";
import { deckSignature, useTestStore } from "../../store/testStore";
import { failedAdds, useEvidence } from "../../lib/feedback/evidenceLedger";
import { card, capabilities } from "../../lib/engine/__tests__/fixtures";
import { finalizeRun, type MatchupRequest } from "../../lib/engine";
import { buildCandidates } from "../../lib/autoloop/candidates";
import type { DeckEntry } from "../../lib/legality";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

// Mock only the bridge and card discovery. Run the real gauntlet, search,
// independent challenge, deck validation and persistence through the buttons.
const play = vi.hoisted(() => vi.fn());
vi.mock("../../lib/cardLookup", () => ({ lookupCards: async () => [] }));
vi.mock("../../lib/autoloop/candidates", () => ({ buildCandidates: vi.fn() }));
vi.mock("../../lib/engine", async (original) => ({
  ...await original<typeof import("../../lib/engine")>(),
  fetchEngineSession: async () => ({ state: "ready", token: "mock", engine: "forge" }),
  SidecarEngine: class {
    capabilities = async () => capabilities();
    checkDeck = async () => [];
    runMatchup = play;
  },
  getGauntletSnapshot: () => ({
    updatedAt: "2026-01-01",
    archetypes: ["A", "B"].map((id, i) => ({
      id, name: id, colors: [], metaShare: i ? 0.1 : 0.9, main: [], side: [],
    })),
  }),
}));

const make = (name: string) => card({ name, legalitiesJson: '{"standard":"legal"}' });
const forest = make("Forest"), old = make("Old"), next = make("New"), side = make("Side");
const entries: DeckEntry[] = [
  { board: "main", quantity: 59, card: forest }, { board: "main", quantity: 1, card: old },
  { board: "side", quantity: 1, card: side },
];
const mainSignature = () => deckSignature(useDeckStore.getState().entries.filter((e) => e.board === "main"));
const changes = [
  { name: old.name, oracleId: old.oracleId, delta: -1 },
  { name: next.name, oracleId: next.oracleId, delta: 1, card: next },
];

describe("Forge optimization transactions", () => {
  let container: HTMLDivElement;
  let root: Root;
  let fail: string;
  let stagedInEditor: boolean;

  beforeEach(async () => {
    localStorage.clear();
    localStorage.setItem("etf-autoloop-v1", JSON.stringify({ maxRounds: 1 }));
    localStorage.setItem("etf-championship-ui-v1", JSON.stringify({ maxRounds: 1 }));
    useTestStore.setState({ ...useTestStore.getInitialState(), selected: ["A", "B"] });
    useDeckStore.setState({
      ...useDeckStore.getInitialState(), activeDeckId: "deck", entries, pins: { [forest.oracleId]: 59 },
    });
    useEvidence.setState({ decks: {} });
    vi.mocked(buildCandidates).mockResolvedValue([{ label: "Old to New", changes }]);
    fail = "";
    stagedInEditor = false;
    play.mockReset().mockImplementation(async (req: MatchupRequest) => {
      const { games, deck, opponent, seed, aiProfile } = req;
      const finalist = !deck.main.some((e) => e.card.oracleId === old.oracleId);
      const challenge = games >= 75;
      if (useDeckStore.getState().entries.some((e) => e.card.oracleId === next.oracleId)) stagedInEditor = true;
      if (challenge && finalist) {
        if (fail === "cancel") useTestStore.getState().abort?.abort();
        if (fail === "error") throw new Error("Engine unavailable");
        if (fail === "edit") useDeckStore.getState().setQuantity(old.oracleId, "main", 2);
        if (fail === "switch") useDeckStore.getState().newDeck();
      }
      // The weighted challenger wins with fewer pooled wins, or loses with more.
      const rate = !finalist ? 0.5 : !challenge ? (games === 20 ? 0.65 : 1) :
        fail === "reject" ? (opponent.name === "A" ? 0.4 : 0.8) : (opponent.name === "A" ? 0.7 : 0.2);
      const wins = Math.round(games * rate);
      return finalizeRun({
        engine: "forge", engineVersion: "test", games, wins, losses: games - wins,
        seed: fail === "invalid baseline" || (challenge && finalist && fail === "seed") ? seed + 1 : seed,
        aiProfile: challenge && finalist && fail === "pilot" ? "Wrong" : aiProfile,
        draws: 0, timeouts: 0, unsupportedCards: [], aiPoorCards: [], durationMs: 1,
        gameRecords: fail === "invalid baseline" ? [{
          game: 1, outcome: "win", turns: 1, onPlay: true,
          review: { pregame: [], turns: [{ turn: 1, active: "you", title: "Turn 1", events: [] }], truncated: false },
        }] : [],
      });
    });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => { root.render(<ForgeSimPanel />); });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function click(label: string) {
    const button = Array.from(container.querySelectorAll("button")).find((b) => b.textContent === label);
    expect(button?.disabled).toBe(false);
    await act(async () => { button!.click(); });
  }

  it("saves the last-round, below-target finalist's exact list, games and fresh weighted decision; restores in place", async () => {
    const original = mainSignature();
    expect(container.textContent).toContain("1200 extra games total");
    await click("Start auto-improve");
    expect(stagedInEditor).toBe(false);
    expect(container.textContent).toContain("Verified improvement in Forge");
    const requests = play.mock.calls.map(([req]) => req as MatchupRequest);
    expect(requests.every((req) => req.earlyStop === false)).toBe(true);
    expect(new Set(requests.map((req) => req.seed)).size).toBe(requests.length);
    expect(requests.slice(-4).map((req) => req.deck.main.some((e) => e.card.name === "New"))).toEqual([false, false, true, true]);
    const state = useTestStore.getState();
    expect(mainSignature()).not.toBe(original);
    expect(state.tested).toMatchObject({ games: 300, signature: mainSignature(), deckId: "deck" });
    expect(state.history.deck[0]).toMatchObject({
      wins: 270, losses: 330, signature: mainSignature(), changes: ["Old to New"],
      matchups: [{ id: "A", wins: 210 }, { id: "B", wins: 60 }],
    });
    expect(state.history.deck[0].weightedWinRate).toBeCloseTo(0.65);
    const { trials } = useEvidence.getState().decks.deck;
    expect(trials).toHaveLength(1);
    expect(trials[0]).toMatchObject({
      base: { wins: 300, losses: 300 }, variant: { wins: 270, losses: 330 }, outcome: "kept",
      promotion: { baseSignature: original, variantSignature: mainSignature(), sideSignature: deckSignature(entries.slice(2)) },
    });
    expect(trials[0].diff).toBeCloseTo(0.15);
    expect(trials[0].ci95).toEqual(trials[0].promotion?.decision.ci95);
    expect(useDeckStore.getState().entries).toContainEqual(entries[2]);
    await click("Restore the list from before");
    expect(useDeckStore.getState()).toMatchObject({ entries, activeDeckId: "deck", pins: { [forest.oracleId]: 59 } });
  });

  it.each(["reject", "seed", "pilot", "cancel", "error", "edit", "switch", "invalid baseline"])("does not commit after %s", async (failure) => {
    fail = failure;
    const original = mainSignature();
    await click("Start auto-improve");
    expect(stagedInEditor).toBe(false);
    const state = useDeckStore.getState();
    if (fail === "edit") expect(state.entries[1].quantity).toBe(2);
    else if (fail === "switch") expect(state.activeDeckId).not.toBe("deck");
    else expect(state.entries).toBe(entries);
    expect(state.previousVersion).toBeNull();
    expect(container.textContent).not.toContain("Verified improvement in Forge");
    const ev = useEvidence.getState().decks.deck;
    if (fail === "invalid baseline") expect(ev).toBeUndefined();
    expect(failedAdds(ev).size).toBe(0);
    if (fail === "reject") {
      expect(ev.trials[0].outcome).toBe("reverted");
      expect(ev.trials[0].diff).toBeCloseTo(-0.06);
      expect(useTestStore.getState().history.deck[0]).toMatchObject({ signature: original, wins: 300, losses: 300, changes: [] });
    } else if (fail === "pilot" || fail === "seed") {
      expect(ev.trials[0].outcome).toBe("inconclusive");
    } else {
      expect(ev?.trials ?? []).toHaveLength(0);
      expect(useTestStore.getState().history.deck).toBeUndefined();
    }
  });

  it("filters a fifth copy across main and side before any candidate games", async () => {
    const fullSet: DeckEntry[] = [
      { ...entries[0], quantity: 56 }, entries[1],
      { board: "main", quantity: 3, card: next }, { board: "side", quantity: 1, card: next },
    ];
    act(() => useDeckStore.setState({ entries: fullSet, pins: { [forest.oracleId]: 56 } }));
    await click("Start auto-improve");
    expect(play).toHaveBeenCalledTimes(2); // baseline only, one job per opponent
    expect(useDeckStore.getState().entries).toBe(fullSet);
    expect(useTestStore.getState().history.deck[0].changes).toEqual([]);
    expect(useEvidence.getState().decks.deck?.trials ?? []).toHaveLength(0);
  });

  it.each(["promote", "reject", "cancel"])("runs a staged championship: %s", async (outcome) => {
    fail = outcome;
    const original = mainSignature();
    await click("Auto-optimize championship");
    expect(stagedInEditor).toBe(false);
    expect(useDeckStore.getState().activeDeckId).toBe("deck");
    expect(useDeckStore.getState().pins).toEqual({ [forest.oracleId]: 59 });
    if (fail === "promote") {
      expect(container.textContent).toContain("Verified improvement in Forge");
      expect(useEvidence.getState().decks.deck.trials[0].promotion?.variantSignature).toBe(mainSignature());
      expect(mainSignature()).not.toBe(original);
      await click("Restore pre-championship list");
    } else {
      expect(container.textContent).not.toContain("Verified improvement in Forge");
      if (fail === "reject") expect(container.textContent).toContain("Final challenge failed");
    }
    expect(useDeckStore.getState().entries).toEqual(entries);
  });
});
