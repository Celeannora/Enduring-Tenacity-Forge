import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AutoImprovePanel } from "../AutoImprovePanel";
import { DeckComparePanel } from "../DeckComparePanel";
import { loadCompareDeck } from "../../lib/compareSource";
import { getGauntletSnapshot } from "../../lib/engine/gauntletField";
import { db } from "../../lib/db";
import { useDeckStore } from "../../store/deckStore";
import type { AutoLoopEvent, AutoLoopResult } from "../../lib/autoloop/autoloop";
import type { AutoImproveOptions } from "../../lib/autoloop/autoPlan";
import type { CardRecord } from "../../lib/types";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root, box: HTMLDivElement;
const card = (name: string, typeLine = "Instant") =>
  ({ id: name, oracleId: `o-${name}`, name, typeLine, cmc: 1, setCode: "TST", lang: "en", imageNormal: null, colorIdentity: [], colors: [] }) as unknown as CardRecord;
const saved = (id: string, mainboard: Record<string, number>) => ({ id, name: `Deck ${id}`, updatedAt: 1, mainboard, sideboard: {}, wins: 0, losses: 0, draws: 0 });

beforeEach(async () => {
  await db.cards.clear(); await db.savedDecks.clear();
  await db.cards.bulkPut([card("Shock"), card("Opt"), card("Front // Back")]);
  await db.savedDecks.bulkPut([saved("mine", { "o-Shock": 4 }), saved("other", { "o-Shock": 2, "o-Opt": 4, gone: 1 })]);
  useDeckStore.setState({ entries: [{ card: card("Shock"), quantity: 4, board: "main" }], activeDeckId: "mine", deckName: "Mine", savedDecks: [] });
  box = document.createElement("div"); document.body.append(box); root = createRoot(box);
});
afterEach(async () => { await act(async () => root.unmount()); box.remove(); });

const pick = async (value: string) => act(async () => {
  const select = box.querySelector<HTMLSelectElement>("#compare-source")!;
  select.value = value; select.dispatchEvent(new Event("change", { bubbles: true }));
});

it("compares with a saved deck picked from the list, leaving out the open deck", async () => {
  await act(async () => root.render(<DeckComparePanel />));
  await vi.waitFor(() => expect(box.querySelector('option[value="saved:other"]')).not.toBeNull());
  expect(box.querySelector('option[value="saved:mine"]')).toBeNull();
  await pick("saved:other");
  await vi.waitFor(async () => { await act(async () => {}); expect(box.textContent).toContain("50%"); });
  expect(box.textContent).toContain("7 mainboard cards");
  expect(box.textContent).toContain("Unknown card 1");
});

it("loads meta decks and pasted lists, resolving case, set codes, faces and repeats", async () => {
  const meta = getGauntletSnapshot("bo1").archetypes[0];
  const deck = await loadCompareDeck(`bo1:${meta.id}`, "");
  expect(deck.reduce((n, e) => n + e.quantity, 0)).toBe(meta.main.reduce((n, c) => n + c.qty, 0));
  const pasted = await loadCompareDeck("paste", "Deck\n2 shock\n2 Shock (TST) 12\n3 Front\n\nSideboard\n4 Opt");
  expect(pasted.map((e) => [e.name, e.quantity, e.enriched])).toEqual([["Shock", 4, true], ["Front // Back", 3, true]]);
  await expect(loadCompareDeck("paste", "hello")).rejects.toThrow("No cards found");
});

it("shows a kept swap with cards out, cards in and the win-rate change", async () => {
  const changes = [{ oracleId: "o-Shock", name: "Shock", delta: -1 }, { oracleId: "o-Opt", name: "Opt", delta: 1 }];
  const result: AutoLoopResult = { reason: "stalled", rate: 0.58, startRate: 0.52, rounds: 1, kept: [{ changes, label: "x" }], tested: 1, screens: [] };
  const onStart = async (_: AutoImproveOptions, onEvent: (e: AutoLoopEvent) => void) => {
    onEvent({ kind: "kept", round: 1, text: "Kept x", rate: 0.58, swap: { changes, before: 0.52, after: 0.58, gain: 0.06 } });
    return result;
  };
  await act(async () => root.render(<AutoImprovePanel blockedReason={null} pipelineBusy={false} pipelineStatus={null} busy={false} otherRunning={false}
    opponents={2} minutesFor={() => 5} onStart={onStart} onBuildAndImprove={onStart} onStop={() => {}} onRestore={() => {}} canRestore={false} />));
  await act(async () => [...box.querySelectorAll("button")].find((b) => b.textContent === "Improve my deck")!.click());
  const row = box.querySelector('[data-testid="kept-swap"]')!;
  expect(row.textContent).toContain("Out1 Shock");
  expect(row.textContent).toContain("In1 Opt");
  expect(row.textContent).toContain("52%");
  expect(row.textContent).toContain("+6 pts");
  expect(box.textContent).toContain("Kept 1 change, shown above.");
});
