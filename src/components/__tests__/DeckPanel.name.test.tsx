import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DeckPanel } from "../DeckPanel";
import { card } from "../../store/__tests__/generated.fixtures";
import { useDeckStore } from "../../store/deckStore";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;

async function renderPanel() {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root.render(<DeckPanel />);
    await Promise.resolve();
  });
}

beforeEach(() => {
  useDeckStore.getState().newDeck("standard");
});

afterEach(async () => {
  if (root) await act(async () => root.unmount());
  container?.remove();
});

describe("DeckPanel name suggestion", () => {
  it("uses the selected format's mainboard target", async () => {
    useDeckStore.getState().newDeck("commander");
    await renderPanel();

    expect(container.textContent).toContain("0/100");
    expect(container.textContent).toContain("100-card deck");
  });

  it("disables suggestions until the mainboard has cards", async () => {
    await renderPanel();

    const button = container.querySelector<HTMLButtonElement>("[aria-label='Suggest deck name from current cards']")!;
    expect(button.disabled).toBe(true);
  });

  it("suggests a format- and card-based name from the current mainboard", async () => {
    useDeckStore.setState({
      deckName: "New Deck",
      entries: [
        { card: card("Rat", { typeLine: "Creature — Rat", manaCost: "{B}", cmc: 1 }), quantity: 4, board: "main" },
        { card: card("Elf", { typeLine: "Creature — Elf", manaCost: "{G}", cmc: 1 }), quantity: 2, board: "side" },
      ],
    });
    await renderPanel();

    const button = container.querySelector<HTMLButtonElement>("[aria-label='Suggest deck name from current cards']")!;
    expect(button.disabled).toBe(false);
    await act(async () => button.click());

    expect(useDeckStore.getState().deckName).toBe("[S] Mono-Black Aggro - Rats");
  });
});
