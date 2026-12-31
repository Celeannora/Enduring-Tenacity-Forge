import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HomeView } from "../HomeView";
import { db } from "../../lib/db";
import { validateDeck, type DeckEntry } from "../../lib/legality";
import { useDeckStore } from "../../store/deckStore";
import { card } from "../../store/__tests__/generated.fixtures";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;
const handlers = {
  onGenerate: vi.fn(),
  onImport: vi.fn(),
  onContinue: vi.fn(),
  onEdit: vi.fn(),
  onTest: vi.fn(),
  onOpenSaved: vi.fn(),
  onAllDecks: vi.fn(),
};

function makeEntries(count: number): DeckEntry[] {
  return Array.from({ length: count }, (_, index) => {
    const isLand = index < 24;
    const isCreature = index >= 24 && index < 46;
    return {
      card: card(`Card ${index}`, {
        typeLine: isLand ? "Basic Land — Swamp" : isCreature ? "Creature — Test" : "Instant",
        colorIdentityJson: '["B"]',
      }),
      quantity: 1,
      board: "main" as const,
    };
  });
}

async function renderHome() {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root.render(<HomeView {...handlers} />);
    await Promise.resolve();
  });
}

beforeEach(async () => {
  vi.clearAllMocks();
  await db.savedDecks.clear();
  useDeckStore.getState().newDeck("standard");
  useDeckStore.setState({ savedDecks: [] });
});

afterEach(async () => {
  if (root) await act(async () => root.unmount());
  container?.remove();
});

describe("HomeView", () => {
  it("renders simple deck-start actions using the app's real format options", async () => {
    await renderHome();

    expect(container.querySelector("h1")?.textContent).toBe("Build your next deck.");
    expect(container.querySelectorAll("#home-format option")).toHaveLength(13);
    expect(container.textContent).toContain("Choose each card yourself.");
    expect(container.textContent).toContain("Create from scratch");
    expect(container.textContent).toContain("Already have a list?");
    expect(container.textContent).toContain("Saved decks will appear here when you save a list.");
    expect(container.querySelector(".home-reset-button")).toBeNull();
    expect(container.querySelector(".home-edit")).toBeNull();

    const format = container.querySelector<HTMLSelectElement>("#home-format")!;
    await act(async () => {
      format.value = "commander";
      format.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(useDeckStore.getState().format).toBe("commander");
    expect(container.textContent).toContain("100-card deck · no sideboard · singleton");

    const actions = container.querySelectorAll<HTMLButtonElement>(".home-start-options button");
    expect(actions).toHaveLength(3);
    await act(async () => actions[0].click());
    await act(async () => actions[1].click());
    await act(async () => actions[2].click());
    expect(handlers.onGenerate).toHaveBeenCalledOnce();
    expect(handlers.onContinue).toHaveBeenCalledOnce();
    expect(handlers.onImport).toHaveBeenCalledOnce();

    const sources = container.querySelectorAll<HTMLAnchorElement>(".home-sources a");
    expect(sources).toHaveLength(3);
    expect(sources[0].href).toBe("https://www.mtggoldfish.com/metagame");
    expect(sources[1].href).toBe("https://www.mtgtop8.com/");
    expect(sources[2].href).toBe("https://www.moxfield.com/decks");
    expect(sources[0].target).toBe("_blank");
    expect(sources[0].rel).toContain("noopener");
  });

  it("shows active deck progress, composition, and a build action from real entries", async () => {
    const entries = makeEntries(47);
    useDeckStore.setState({ entries, validation: validateDeck(entries, "standard"), deckName: "Tenacity Test" });
    await renderHome();

    expect(container.querySelector("#home-current-deck")?.textContent).toBe("Tenacity Test");
    expect(container.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("47");
    expect(container.textContent).toContain("22");
    expect(container.textContent).toContain("Creatures");
    expect(container.textContent).toContain("1");
    expect(container.textContent).toContain("Other spells");
    expect(container.textContent).toContain("24");
    expect(container.textContent).toContain("Lands");

    const continueButton = [...container.querySelectorAll("button")].find(button => button.textContent?.includes("Add 13 cards"));
    expect(continueButton).toBeDefined();
    await act(async () => continueButton!.click());
    expect(handlers.onContinue).toHaveBeenCalledOnce();
  });

  it("uses the selected format minimum for Commander progress and next steps", async () => {
    const entries = makeEntries(60);
    useDeckStore.setState({ entries, validation: validateDeck(entries, "commander"), format: "commander" });
    await renderHome();

    expect(container.querySelector('[role="progressbar"]')?.getAttribute("aria-valuemax")).toBe("100");
    expect(container.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("60");
    expect(container.textContent).toContain("Add 40 cards");
    expect(container.querySelector(".home-count-line")?.textContent).toContain("of 100 cards");
    expect(container.querySelectorAll(".home-progress i")).toHaveLength(20);
    const commanderProgressColumns = container.querySelector<HTMLDivElement>(".home-progress")?.style.gridTemplateColumns;

    const hintSlot = container.querySelector(".home-deck-hint");
    expect(hintSlot?.getAttribute("aria-hidden")).toBe("true");
    const format = container.querySelector<HTMLSelectElement>("#home-format")!;
    await act(async () => {
      format.value = "standard";
      format.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(container.querySelector(".home-deck-hint")).toBe(hintSlot);
    expect(container.querySelectorAll(".home-progress i")).toHaveLength(20);
    expect(container.querySelector<HTMLDivElement>(".home-progress")?.style.gridTemplateColumns).toBe(commanderProgressColumns);
    expect(hintSlot?.getAttribute("aria-hidden")).toBe("false");
    expect(hintSlot?.textContent).toContain("Ready to test");
  });

  it("keeps the deck preview compact and uses actual artwork from the working list", async () => {
    const entries = makeEntries(47);
    entries[0].card.imageNormal = "https://cards.example.test/preview.jpg";
    useDeckStore.setState({ entries, validation: validateDeck(entries, "standard"), deckName: "Preview Test" });
    await renderHome();

    const preview = container.querySelector<HTMLDivElement>(".home-card-preview");
    expect(preview?.querySelector("img")?.getAttribute("src")).toBe("https://cards.example.test/preview.jpg");
    expect(container.querySelector(".home-focus-select")).toBeNull();
    expect(container.querySelectorAll(".home-path-card")).toHaveLength(2);
    expect(container.querySelectorAll(".home-progress i")).toHaveLength(20);
  });

  it("saves the working deck, then starts an empty one in the same format", async () => {
    const entries = makeEntries(4);
    const originalDeckId = useDeckStore.getState().activeDeckId;
    useDeckStore.setState({
      entries,
      validation: validateDeck(entries, "commander"),
      deckName: "Working list",
      format: "commander",
    });
    await db.savedDecks.put({
      id: originalDeckId, name: "Working list", format: "commander", updatedAt: Date.now(),
      mainboard: { "Card 0": 4 }, sideboard: {}, wins: 0, losses: 0, draws: 0,
    });
    await renderHome();

    const newDeckButton = container.querySelector<HTMLButtonElement>(".home-reset-button");
    expect(newDeckButton?.textContent).toBe("New deck");
    await act(async () => newDeckButton!.click());
    await vi.waitFor(() => expect(useDeckStore.getState().entries).toHaveLength(0));
    expect(useDeckStore.getState().format).toBe("commander");
    expect(useDeckStore.getState().deckName).toBe("New Deck");
    expect(useDeckStore.getState().activeDeckId).not.toBe(originalDeckId);
    expect(await db.savedDecks.get(originalDeckId)).toMatchObject({ name: "Working list", format: "commander" });
  });

  it("offers testing when the current deck meets the selected format minimum", async () => {
    const entries = makeEntries(60);
    useDeckStore.setState({ entries, validation: validateDeck(entries, "standard"), deckName: "Ready List" });
    await renderHome();

    expect(container.textContent).toContain("Ready to test");
    const editButton = [...container.querySelectorAll("button")].find(button => button.textContent === "Edit deck");
    expect(editButton).toBeDefined();
    await act(async () => editButton!.click());
    expect(handlers.onEdit).toHaveBeenCalledOnce();
    const testButton = [...container.querySelectorAll("button")].find(button => button.textContent?.includes("Test this deck"));
    expect(testButton).toBeDefined();
    await act(async () => testButton!.click());
    expect(handlers.onTest).toHaveBeenCalledOnce();
  });

  it("lists actual saved decks and opens the selected one", async () => {
    await db.savedDecks.put({
      id: "saved-one", name: "Saved Control", format: "standard", updatedAt: Date.now(),
      mainboard: { Island: 60 }, sideboard: {}, wins: 3, losses: 2, draws: 0,
    });
    await renderHome();

    const savedButton = [...container.querySelectorAll("button")].find(button => button.textContent?.includes("Saved Control"));
    expect(savedButton).toBeDefined();
    expect(savedButton?.textContent).toContain("60 cards");
    await act(async () => savedButton!.click());
    expect(handlers.onOpenSaved).toHaveBeenCalledWith("saved-one");

    await act(async () => container.querySelector<HTMLButtonElement>(".home-all-decks")!.click());
    expect(handlers.onAllDecks).toHaveBeenCalledOnce();
  });
});
