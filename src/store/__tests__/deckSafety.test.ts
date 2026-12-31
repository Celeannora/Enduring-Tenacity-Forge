import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { db } from "../../lib/db";
import { setAutosaveSuspended, startAutosave } from "../autosave";
import { openSavedDeck, retrySave, startNewDeck, undoNewDeck } from "../deckSafety";
import { useDeckStore } from "../deckStore";
import { useSaveStatus } from "../saveStatus";
import { card } from "./generated.fixtures";

const deck = () => useDeckStore.getState();
const status = () => useSaveStatus.getState();
let stop: () => void;

beforeEach(async () => {
  localStorage.clear();
  await db.savedDecks.clear();
  await db.cards.clear();
  await db.cards.bulkPut([card("Alpha"), card("Beta")]);
  deck().newDeck("standard");
  useDeckStore.setState({ savedDecks: [] });
  useSaveStatus.setState({ status: "idle", unsaved: null, replaced: null });
  stop = await startAutosave();
});
afterEach(() => { stop(); setAutosaveSuspended(false); vi.restoreAllMocks(); });

it("saves the open deck before starting a new one, and Undo brings it back", async () => {
  useDeckStore.setState({ entries: [{ card: card("Alpha"), quantity: 3, board: "main" }] });
  deck().setDeckName("First");
  const id = deck().activeDeckId;
  expect(await startNewDeck()).toBe(true);
  expect(deck().entries).toHaveLength(0);
  expect((await db.savedDecks.get(id))?.mainboard).toEqual({ Alpha: 3 });
  undoNewDeck();
  expect(deck()).toMatchObject({ activeDeckId: id, deckName: "First" });
  expect(deck().entries[0].quantity).toBe(3);
  expect(status().replaced).toBeNull();
});

it("keeps the deck open when saving fails, and Retry clears the failure", async () => {
  useDeckStore.setState({ entries: [{ card: card("Alpha"), quantity: 2, board: "main" }] });
  const id = deck().activeDeckId;
  const put = vi.spyOn(db.savedDecks, "put").mockRejectedValue(new Error("disk full"));
  expect(await startNewDeck()).toBe(false);
  expect(deck().activeDeckId).toBe(id);
  expect(status()).toMatchObject({ status: "error", unsaved: { activeDeckId: id } });
  put.mockRestore();
  await retrySave();
  expect(status()).toMatchObject({ status: "saved", unsaved: null });
  expect(await db.savedDecks.get(id)).toBeDefined();
});

it("can retry a failed deck after another deck was opened", async () => {
  await db.savedDecks.put({ id: "other", name: "Other", format: "standard", updatedAt: 1, mainboard: { Beta: 4 }, sideboard: {}, wins: 0, losses: 0, draws: 0 });
  useDeckStore.setState({ entries: [{ card: card("Alpha"), quantity: 2, board: "main" }] });
  const id = deck().activeDeckId;
  const put = vi.spyOn(db.savedDecks, "put").mockRejectedValue(new Error("disk full"));
  await openSavedDeck("other");
  expect(deck().activeDeckId).toBe("other");
  expect(status().unsaved?.activeDeckId).toBe(id);
  put.mockRestore();
  await retrySave();
  expect((await db.savedDecks.get(id))?.mainboard).toEqual({ Alpha: 2 });
  expect((await db.savedDecks.get("other"))?.mainboard).toEqual({ Beta: 4 });
  expect(status().unsaved).toBeNull();
});

it("writes edits still waiting for the timer to the deck they belong to", async () => {
  useDeckStore.setState({ entries: [{ card: card("Alpha"), quantity: 2, board: "main" }] });
  const id = deck().activeDeckId;
  deck().newDeck("standard"); // switches without saving first
  await vi.waitFor(async () => expect((await db.savedDecks.get(id))?.mainboard).toEqual({ Alpha: 2 }));
});

it("does not write anything while local data is being erased", async () => {
  useDeckStore.setState({ entries: [{ card: card("Alpha"), quantity: 2, board: "main" }] });
  setAutosaveSuspended(true);
  window.dispatchEvent(new Event("pagehide"));
  await new Promise((r) => setTimeout(r, 50));
  expect(await db.savedDecks.count()).toBe(0);
});
