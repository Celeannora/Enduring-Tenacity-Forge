import { act, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ErrorBoundary } from "../ErrorBoundary";
import { DeckNotices, SaveStatusLabel } from "../SaveStatus";
import { TestRunReset } from "../TestRunReset";
import { useDialog } from "../ui/useDialog";
import { useSaveStatus } from "../../store/saveStatus";
import { useTestStore } from "../../store/testStore";
import { useDeckStore } from "../../store/deckStore";
import { card } from "../../store/__tests__/generated.fixtures";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let container: HTMLDivElement;
const render = (node: ReactNode) => act(async () => root.render(node));
const button = (text: string) => [...container.querySelectorAll("button")].find((b) => b.textContent === text)!;
const click = (text: string) => act(async () => button(text).click());
const press = (key: string, shiftKey = false) =>
  act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true })); });

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  useSaveStatus.setState({ status: "idle", unsaved: null, replaced: null });
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.restoreAllMocks(); });

it("contains a crash to one area and recovers with Try again", async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  let broken = true;
  const Part = () => { if (broken) throw new Error("boom"); return <p>Working</p>; };
  await render(<><p>Rest of app</p><ErrorBoundary area="Test"><Part /></ErrorBoundary></>);
  expect(container.textContent).toContain("Rest of app");
  expect(container.querySelector("[role=alert]")?.textContent).toContain("Test hit a problem");
  expect(container.querySelector("details")?.open).toBe(false);
  broken = false;
  await click("Try again");
  expect(container.textContent).toContain("Working");
});

it("traps Tab, closes the top dialog on Escape and returns focus", async () => {
  function Dialog({ name, onClose, children }: { name: string; onClose: () => void; children?: ReactNode }) {
    const ref = useDialog(onClose);
    return <div ref={ref} role="dialog" tabIndex={-1}><button>{name} first</button>{children}<button>{name} last</button></div>;
  }
  function Demo() {
    const [outer, setOuter] = useState(false);
    const [inner, setInner] = useState(false);
    return <><button onClick={() => setOuter(true)}>Open</button>
      {outer && <Dialog name="outer" onClose={() => setOuter(false)}><button onClick={() => setInner(true)}>Nest</button></Dialog>}
      {inner && <Dialog name="inner" onClose={() => setInner(false)} />}</>;
  }
  await render(<Demo />);
  button("Open").focus();
  await click("Open");
  expect(document.activeElement?.textContent).toBe("outer first");
  await press("Tab", true);
  expect(document.activeElement?.textContent).toBe("outer last");
  await press("Tab");
  expect(document.activeElement?.textContent).toBe("outer first");
  button("Nest").focus();
  await click("Nest");
  await press("Escape");
  expect(button("inner first")).toBeUndefined();
  expect(document.activeElement?.textContent).toBe("Nest");
  await press("Escape");
  expect(button("outer first")).toBeUndefined();
  expect(document.activeElement?.textContent).toBe("Open");
});

it("shows a failed save with Retry and Export for that deck", async () => {
  const unsaved = { activeDeckId: "x", deckName: "Lost list", entries: [{ card: card("A"), quantity: 1, board: "main" as const }], pins: {}, format: "standard" as const };
  const onExport = vi.fn();
  await render(<><SaveStatusLabel /><DeckNotices onExport={onExport} /></>);
  await act(async () => useSaveStatus.setState({ status: "error", unsaved }));
  expect(container.textContent).toContain("Couldn't save \"Lost list\"");
  expect(button("Retry")).toBeDefined();
  await click("Export");
  expect(onExport).toHaveBeenCalledWith(unsaved);
});

it("resets the current run after confirmation, keeping setup, history and the deck", async () => {
  const history = { d1: [{ at: 1, signature: "s", scope: "Custom", wins: 1, losses: 0, weightedWinRate: 1, matchups: [] }] };
  const deckId = useDeckStore.getState().activeDeckId;
  useTestStore.setState({
    error: "Old failure", hasRunData: true, selected: ["a"], games: 7, history, abort: null, running: false,
    tested: { signature: "s", at: new Date(), scope: "Custom", games: 7, opponents: 1, deckId: "d1" },
  });
  await render(<TestRunReset />);
  await click("Reset run");
  expect(useTestStore.getState().tested).not.toBeNull();
  await click("Clear results");
  expect(useTestStore.getState()).toMatchObject({ tested: null, error: null, results: [], hasRunData: false, selected: ["a"], games: 7, history });
  expect(useDeckStore.getState().activeDeckId).toBe(deckId);
  expect(button("Reset run").disabled).toBe(true);
});

it("cannot reset while a run is active", async () => {
  useTestStore.setState({ error: "x", abort: new AbortController() });
  await render(<TestRunReset />);
  expect(button("Reset run").disabled).toBe(true);
  useTestStore.getState().resetRun();
  expect(useTestStore.getState().error).toBe("x");
  useTestStore.setState({ error: null, abort: null });
});
