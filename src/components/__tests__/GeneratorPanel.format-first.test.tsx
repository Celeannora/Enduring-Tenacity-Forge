import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GeneratorPanel } from "../GeneratorPanel";
import { db } from "../../lib/db";
import { useDeckStore } from "../../store/deckStore";
import { card } from "../../store/__tests__/generated.fixtures";
import { MockGeneratorWorker } from "./generator.worker.fixtures";

vi.mock("../../lib/meta/liveWinRate", () => ({ getLiveWinRateData: vi.fn().mockResolvedValue(null) }));
vi.mock("../../lib/generator/comboLookup", () => ({ getCommanderSpellbookCombos: vi.fn().mockResolvedValue([]) }));
vi.mock("../../lib/ai/factory", () => ({ makeProvider: vi.fn() }));
vi.mock("../../lib/ai/provider", () => ({ loadAISettings: vi.fn(() => ({ providerId: "none" })) }));
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;
const buttons = () => [...container.querySelectorAll("button")];
const button = (text: string) => buttons().find((b) => b.textContent === text);
const click = async (el: HTMLElement | undefined) => { await act(async () => el!.click()); };

beforeEach(async () => {
  useDeckStore.getState().newDeck();
  vi.spyOn(db.cards, "toArray").mockResolvedValue([card()]);
  vi.spyOn(db.meta, "get").mockResolvedValue({ key: "lastImportedAt", value: "ui-test" });
  vi.stubGlobal("Worker", MockGeneratorWorker);
  MockGeneratorWorker.instances = [];
  container = document.createElement("div"); document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(<GeneratorPanel />));
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("puts format first, the play style steps next, and Generate after More options", () => {
  const headings = [...container.querySelectorAll("h3")].map((h) => h.textContent);
  expect(headings.slice(0, 3)).toEqual(["1Choose a format", "2Choose your colors", "3Pick a play style"]);
  const more = container.querySelector('[data-testid="more-options"]')!;
  const gen = button("Generate Deck")!;
  expect(more.compareDocumentPosition(gen) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  const groups = [...more.querySelectorAll('[data-testid^="options-"]')].map((g) => g.getAttribute("data-testid"));
  expect(groups).toEqual(["options-budget", "options-engine"]);
});

it("builds a sideboard only for Bo3", async () => {
  await click(button("Red"));
  await click(button("Bo3"));
  await click(button("Generate Deck"));
  expect(MockGeneratorWorker.instances.at(-1)!.request!.options).toMatchObject({ playEnvironment: "bo3", generateSideboard: true });
  await click(button("Cancel generation"));
  await click(button("Bo1"));
  await click(button("Generate Deck"));
  expect(MockGeneratorWorker.instances.at(-1)!.request!.options).toMatchObject({ playEnvironment: "bo1", generateSideboard: false });
});

it("suggests strategy packages for the chosen style and keeps the rest behind Show all", async () => {
  const refine = container.querySelector('[data-testid="refine-style"]')!;
  const has = (name: string) => [...refine.querySelectorAll("button")].some((b) => b.textContent?.startsWith(name));
  await click([...container.querySelectorAll<HTMLElement>('[data-style="Aggro"]')][0]);
  expect(has("Stompy")).toBe(true);
  expect(has("Reanimator")).toBe(false);
  await click(container.querySelector<HTMLElement>('[data-testid="focus-show-all"]')!);
  expect(has("Reanimator")).toBe(true);
});

it("shows seed controls and Analyze deck only when the deck has cards to keep", async () => {
  expect(container.querySelector('[data-testid="seed-controls"]')).toBeNull();
  expect(container.querySelector('[data-testid="match-my-deck"]')).toBeNull();
  await act(async () => useDeckStore.getState().addCard(card("Input", { typeLine: "Creature", cmc: 2, colorIdentityJson: '["R"]' }), "main"));
  expect(button("Analyze deck")).toBeDefined();
  const startOver = buttons().find((b) => b.textContent?.startsWith("Start over"))!;
  const build = buttons().find((b) => b.textContent?.startsWith("Build around them"))!;
  await click(build);
  expect(container.querySelector('[data-testid="seed-controls"]')).not.toBeNull();
  await click(startOver);
  expect(container.querySelector('[data-testid="seed-controls"]')).toBeNull();
});

it("analyzes current mainboard cards to prefill colors, play style, and synergies", async () => {
  const tokenCard = (name: string) => card(name, {
    typeLine: "Creature — Goblin",
    manaCost: "{R}",
    cmc: 1,
    colorsJson: '["R"]',
    colorIdentityJson: '["R"]',
    oracleText: "Whenever this creature attacks, create a 1/1 red Goblin creature token.",
  });
  await act(async () => {
    for (const name of ["Token Scout", "Goblin Runner", "Banner Captain"]) {
      useDeckStore.getState().addCard(tokenCard(name), "main");
    }
  });

  await click(button("Analyze deck"));

  expect(button("Red")?.getAttribute("aria-pressed")).toBe("true");
  expect(container.querySelector('[data-style="Aggro"]')?.getAttribute("aria-checked")).toBe("true");
  const goWide = buttons().find((b) => b.textContent?.startsWith("Go-Wide Tokens"));
  expect(goWide?.getAttribute("aria-pressed")).toBe("true");
  expect(container.textContent).toContain("Detected Aggro");
});
