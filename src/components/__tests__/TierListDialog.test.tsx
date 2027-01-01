import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { card } from "../../store/__tests__/generated.fixtures";
import { useDeckStore } from "../../store/deckStore";
import { useTestStore } from "../../store/testStore";
import { useCustomOpponents } from "../../lib/customOpponents";
import { getGauntletSnapshot, setTierField } from "../../lib/engine/gauntletField";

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
const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent === text)!;
const click = async (text: string) => { await act(async () => button(text).click()); };

beforeEach(async () => {
  box = document.createElement("div"); document.body.append(box); root = createRoot(box);
  setTierField(null);
  useCustomOpponents.setState({ opponents: [] });
  useTestStore.setState({ results: [], tested: null, error: null, running: false, scope: "quick", selected: [], gauntletMode: "auto" });
  useDeckStore.setState({ format: "standard", entries: [{ card: card("Mountain"), quantity: 60, board: "main" }] });
  await act(async () => root.render(<ForgeSimPanel />));
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
});
afterEach(async () => { await act(async () => root.unmount()); box.remove(); setTierField(null); });

it("turns a pasted tier list into the Bo1 opponents, then removes it", async () => {
  await click("Use a tier list");
  const area = document.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area, "Temur Kona\n56%\n700\nMade Up Deck\n51%\n300");
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click("Read tier list");
  expect(document.body.textContent).toContain("1 of 2 decks have a list to play, covering 70.0% of matches.");
  expect(document.querySelector('[aria-label="Add a list for Made Up Deck"]')).not.toBeNull();

  // A list the user adds for the missing deck is picked up and counted.
  await act(async () => useCustomOpponents.setState({ opponents: [{ id: "custom-1", name: "Made Up Deck", colors: [], metaShare: 0, sourceUrl: "", main: [{ name: "Plains", qty: 60 }], side: [] }] }));
  expect(document.body.textContent).toContain("2 of 2 decks have a list to play");
  await click("Use these opponents");
  expect(getGauntletSnapshot("bo1").archetypes.slice(0, 2).map((a) => [a.id, a.metaShare])).toEqual([["bo1-temur-kona", 0.7], ["tier-made-up-deck", 0.3]]);
  expect(useTestStore.getState().gauntletMode).toBe("bo1");
  expect(useTestStore.getState().selected.slice(0, 2)).toEqual(["bo1-temur-kona", "tier-made-up-deck"]);
  await click("Remove tier list");
  expect(getGauntletSnapshot("bo1").archetypes.some((a) => a.id === "tier-made-up-deck")).toBe(false);
});
