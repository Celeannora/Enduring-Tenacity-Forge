import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DeckPanel } from "../DeckPanel";
import { CardDetailDrawer } from "../CardDetailDrawer";
import { CardRow } from "../CardSearchPanel";
import { card } from "../../store/__tests__/generated.fixtures";
import { useDeckStore } from "../../store/deckStore";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
const rat = card("Rat", { typeLine: "Creature — Rat", manaCost: "{1}{B}", cmc: 2 });
const elf = card("Elf", { typeLine: "Creature — Elf", manaCost: "{G}", cmc: 1 });

const render = (node: ReactNode) => act(async () => root.render(node));
const label = (name: string) => host.querySelector<HTMLButtonElement>(`[aria-label="${name}"]`)!;
const text = (name: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === name)!;
const click = (el: HTMLElement) => act(async () => el.click());
const quantity = (id: string) => useDeckStore.getState().entries.find((e) => e.card.oracleId === id)?.quantity ?? 0;

beforeEach(() => {
  localStorage.clear();
  useDeckStore.getState().newDeck("standard");
  useDeckStore.setState({ entries: [{ card: rat, quantity: 4, board: "main" }, { card: elf, quantity: 2, board: "main" }] });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("deck views", () => {
  it("defaults to the list and remembers another choice", async () => {
    await render(<DeckPanel />);
    expect(text("List").getAttribute("aria-pressed")).toBe("true");
    await click(text("Curve"));
    expect(host.textContent).toContain("2 mana");
    expect(localStorage.getItem("etf.deckView")).toBe("curve");
  });

  it("stops at the copy limit", async () => {
    await render(<DeckPanel />);
    expect(label("Add one Rat").disabled).toBe(true);
    expect(label("Add one Elf").disabled).toBe(false);
  });

  it("removes every copy and restores them with undo", async () => {
    await render(<DeckPanel />);
    await click(label("Remove all copies of Rat"));
    expect(quantity(rat.oracleId)).toBe(0);
    await click(text("Undo"));
    expect(quantity(rat.oracleId)).toBe(4);
  });

  it("undoes clearing without changing which saved deck is open", async () => {
    await render(<DeckPanel />);
    const id = useDeckStore.getState().activeDeckId;
    await click(label("More deck actions"));
    await click(text("Clear deck"));
    expect(useDeckStore.getState().entries).toHaveLength(0);
    await click(text("Undo"));
    expect(useDeckStore.getState().entries).toHaveLength(2);
    expect(useDeckStore.getState().activeDeckId).toBe(id);
  });

  it("withdraws undo once the deck changes again", async () => {
    await render(<DeckPanel />);
    await click(label("Remove all copies of Rat"));
    await click(label("Add one Elf"));
    expect(text("Undo")).toBeUndefined();
  });
});

describe("card details", () => {
  it("removes a copy even when the printing id differs", async () => {
    await render(<CardDetailDrawer card={{ ...rat, id: "another-printing" }} onClose={() => {}} />);
    await click(label("Remove one copy from Mainboard"));
    expect(quantity(rat.oracleId)).toBe(3);
  });

  it("flips a two-sided card", async () => {
    const faces = [{ name: "Front", oracle_text: "{T}: Add {G}." }, { name: "Back", oracle_text: "Flying" }];
    await render(<CardDetailDrawer card={{ ...rat, cardFacesJson: JSON.stringify(faces) }} onClose={() => {}} />);
    expect(host.querySelector('[aria-label="Tap"]')).not.toBeNull();
    await click(text("Show Back"));
    expect(host.textContent).toContain("Flying");
  });
});

it("search shows copies in the deck and blocks a fifth", async () => {
  const onAdd = vi.fn();
  await render(<CardRow card={rat} deckCards={[]} onAdd={onAdd} />);
  expect(host.textContent).toContain("4/4 in deck");
  expect(label("Rat: maximum of 4 in deck").disabled).toBe(true);
});
