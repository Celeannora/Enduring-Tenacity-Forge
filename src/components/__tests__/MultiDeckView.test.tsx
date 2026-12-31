import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MultiDeckView } from "../MultiDeckView";
import { DeckListPanel } from "../DeckListPanel";
import { db, type SavedDeck } from "../../lib/db";
import type { CardRecord } from "../../lib/types";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;

const aura = {
  id: "printing-aura",
  oracleId: "oracle-aura",
  name: "Sheltered by Ghosts",
  typeLine: "Enchantment — Aura",
  cmc: 2,
  imageNormal: null,
} as CardRecord;
const creature = {
  id: "printing-creature",
  oracleId: "oracle-creature",
  name: "Optimistic Scavenger",
  typeLine: "Creature — Human Scout",
  cmc: 1,
  imageNormal: null,
} as CardRecord;
const savedDeck: SavedDeck = {
  id: "deck-a",
  name: "Aura Tempo",
  format: "standard",
  updatedAt: 1_700_000_000_000,
  mainboard: { [aura.oracleId]: 4, [creature.oracleId]: 4, "missing-oracle": 2 },
  sideboard: { [creature.oracleId]: 2 },
  wins: 8,
  losses: 3,
  draws: 1,
};

async function mount(onLoad = vi.fn(), onDelete = vi.fn(), onRename = vi.fn()) {
  await act(async () => {
    root.render(
      <MultiDeckView
        decks={[savedDeck]}
        activeDeckId={savedDeck.id}
        confirmingId={null}
        onLoad={onLoad}
        onDelete={onDelete}
        onRename={onRename}
      />
    );
  });
  await act(async () => {
    const deadline = Date.now() + 1_000;
    while (host.textContent?.includes("Loading card data…") && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  });
  return { onLoad, onDelete, onRename };
}

beforeEach(async () => {
  await db.cards.clear();
  await db.savedDecks.clear();
  await db.cards.bulkPut([aura, creature]);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  await db.cards.clear();
  await db.savedDecks.clear();
});

describe("MultiDeckView", () => {
  it("shows a saved decklist, counts, record, and sideboard in a comparison card", async () => {
    await mount();
    expect(host.textContent).toContain("Aura Tempo");
    expect(host.textContent).toContain("Standard");
    expect(host.textContent).toContain("10 cards · 3 names");
    expect(host.textContent).toContain("Sheltered by Ghosts");
    expect(host.textContent).toContain("Unknown card");
    expect(host.textContent).toContain("Sideboard · 2 cards");
    expect(host.textContent).toContain("8W · 3L · 1D");
    expect(host.textContent).toContain("Active");
  });

  it("switches the saved-decks page to the multi-deck layout", async () => {
    await db.savedDecks.put(savedDeck);
    await act(async () => root.render(<DeckListPanel variant="page" />));
    await act(async () => {
      const deadline = Date.now() + 1_000;
      while (!host.textContent?.includes("Aura Tempo") && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 10));
      }
    });
    const multiViewButton = [...host.querySelectorAll("button")].find(button => button.textContent?.trim() === "Multi-deck view");
    expect(multiViewButton).toBeTruthy();
    await act(async () => multiViewButton!.click());
    await act(async () => {
      const deadline = Date.now() + 1_000;
      while (host.textContent?.includes("Loading card data…") && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 10));
      }
    });
    expect(host.textContent).toContain("Mainboard");
    expect(host.textContent).toContain("Sheltered by Ghosts");
  });

  it("opens and uses the existing confirm-before-delete behavior", async () => {
    const { onLoad, onDelete } = await mount();
    await act(async () => host.querySelector<HTMLButtonElement>('[title="Open Aura Tempo"]')!.click());
    expect(onLoad).toHaveBeenCalledWith(savedDeck.id);

    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Delete Aura Tempo"]')!.click());
    expect(onDelete).toHaveBeenCalledTimes(1);
    await act(async () => root.render(
      <MultiDeckView
        decks={[savedDeck]}
        activeDeckId={savedDeck.id}
        confirmingId={savedDeck.id}
        onLoad={onLoad}
        onDelete={onDelete}
        onRename={vi.fn()}
      />
    ));
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Confirm delete Aura Tempo"]')!.click());
    expect(onDelete).toHaveBeenCalledTimes(2);
  });
});
