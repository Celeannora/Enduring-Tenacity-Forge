import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MatchupOutcome } from "../../lib/engine";
import { card } from "../../store/__tests__/generated.fixtures";
import { useDeckStore } from "../../store/deckStore";
import { useTestStore } from "../../store/testStore";

vi.mock("../../lib/engine", async (original) => {
  const real = await original<typeof import("../../lib/engine")>();
  const caps = { protocol: 1, engine: "forge", engineVersion: "test", engineCommit: "x", bridgeVersion: "x", aiProfiles: ["Default"], formats: ["standard"], features: { deckCheck: true, matchups: true, lineVerify: false }, limits: { maxGamesPerJob: 100, maxConcurrentJobs: 1 } };
  class FakeEngine { capabilities = async () => caps; checkDeck = async () => []; pool = async () => null; }
  return { ...real, fetchEngineSession: async () => ({ state: "ready", engine: "forge", token: "t" }), SidecarEngine: FakeEngine };
});
import { ForgeSimPanel } from "../ForgeSimPanel";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let box: HTMLDivElement;
const outcome = (wins: number, losses: number, ci95: [number, number]) => ({
  archetypeId: "a", name: "Mono Red", metaShare: 0.2,
  run: { wins, losses, draws: 0, timeouts: 0, winRate: wins / (wins + losses), ci95, gameRecords: [] },
  assessment: { status: "ok", reasons: [] },
}) as unknown as MatchupOutcome;
const run = () => [...box.querySelectorAll("button")].find((b) => /^Run \d+ matchup/.test(b.textContent!))!;
const show = async () => { await act(async () => root.render(<ForgeSimPanel />)); await act(async () => { await new Promise((r) => setTimeout(r, 20)); }); };
const before = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

beforeEach(() => {
  box = document.createElement("div"); document.body.append(box); root = createRoot(box);
  useTestStore.setState({ results: [], tested: null, error: null, running: false });
  useDeckStore.setState({ format: "standard", entries: [{ card: card("Mountain"), quantity: 60, board: "main" }] });
});
afterEach(async () => { await act(async () => root.unmount()); box.remove(); useTestStore.setState({ results: [], running: false }); });

it("keeps Run locked below the format's minimum and says why", async () => {
  useDeckStore.setState({ entries: [{ card: card("Mountain"), quantity: 45, board: "main" }] });
  await show();
  expect(run().disabled).toBe(true);
  expect(box.querySelector("#run-blocked")?.textContent).toContain("45 of the 60 cards");
});

it("explains missing opponents and offers a way to choose them", async () => {
  await show();
  expect(run().disabled).toBe(false);
  await act(async () => useTestStore.setState({ selected: [] }));
  expect(run().disabled).toBe(true);
  expect(box.querySelector("#run-blocked")?.textContent).toContain("Choose at least one opponent.");
  await act(async () => box.querySelector<HTMLButtonElement>("#run-blocked button")!.click());
  expect(box.querySelector("#run-blocked button")).not.toBeNull();
});

it("puts results first and folds setup away after a run", async () => {
  useTestStore.setState({ results: [outcome(40, 10, [0.67, 0.89])] });
  await show();
  const results = box.querySelector("#sim-results")!;
  const setup = box.querySelector("#sim-setup")!.closest("details")!;
  expect(results.textContent).toBe("Your deck is ahead of these opponents");
  expect(before(results, run())).toBe(true);
  expect(before(run(), setup)).toBe(true);
  expect(setup.open).toBe(false);
  await act(async () => setup.querySelector("summary")!.click());
  expect(setup.open).toBe(true);
});

it("does not call a close result a win", async () => {
  useTestStore.setState({ results: [outcome(11, 9, [0.34, 0.74])] });
  await show();
  expect(box.querySelector("#sim-results")?.textContent).toBe("Too close to call");
});
