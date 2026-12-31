import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AutoImprovePanel } from "../AutoImprovePanel";
import type { AutoLoopEvent, AutoLoopResult } from "../../lib/autoloop/autoloop";
import { DEFAULT_AUTO_IMPROVE, type AutoImproveOptions } from "../../lib/autoloop/autoPlan";
import { consumeRainbowFishPipelineRequest, hasRainbowFishPipelineRequest, requestRainbowFishPipeline } from "../../lib/uiIntent";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const result: AutoLoopResult = { reason: "stalled", rate: null, startRate: null, rounds: 0, kept: [], tested: 0, screens: [] };
let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  consumeRainbowFishPipelineRequest();
  localStorage.clear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.clearAllMocks();
});

const panel = (props: Partial<Parameters<typeof AutoImprovePanel>[0]> = {}) => (
  <AutoImprovePanel blockedReason={null} pipelineBusy={false} pipelineStatus={null} busy={false} otherRunning={false} opponents={4}
    minutesFor={(games) => games / 230} onStart={async () => result} onBuildAndImprove={async () => result} onStop={() => {}} onRestore={() => {}} canRestore={false} {...props} />
);
const click = async (text: string) => act(async () => [...container.querySelectorAll("button")].find((b) => b.textContent === text)!.click());

it("runs with one click on automatic settings, with every setting folded away", async () => {
  const onStart = vi.fn(async (_opts: AutoImproveOptions, _onEvent: (e: AutoLoopEvent) => void) => result);
  await act(async () => root.render(panel({ onStart })));
  const visible = [...container.querySelectorAll("button, select, input")].filter((el) => !el.closest("details"));
  expect(visible.map((el) => el.textContent)).toEqual(["Improve my deck"]);
  await click("Improve my deck");
  expect(onStart.mock.calls[0][0]).toEqual(DEFAULT_AUTO_IMPROVE);
  expect(container.textContent).toContain("your deck is unchanged");
});

it("passes advanced settings and remembers them", async () => {
  const onStart = vi.fn(async (_opts: AutoImproveOptions, _onEvent: (e: AutoLoopEvent) => void) => result);
  await act(async () => root.render(panel({ onStart })));
  const time = container.querySelector("select")!;
  await act(async () => { time.value = "120"; time.dispatchEvent(new Event("change", { bubbles: true })); });
  await click("Improve my deck");
  expect(onStart.mock.calls[0][0]).toMatchObject({ maxMinutes: 120, targetWinRate: null });
  expect(JSON.parse(localStorage.getItem("etf-auto-improve-v2")!)).toMatchObject({ maxMinutes: 120 });
});

it("reports a gain only from the final check", async () => {
  const kept = [{ changes: [], label: "x" }];
  await act(async () => root.render(panel({ onStart: async () => ({ ...result, kept, startRate: 0.49, rate: 0.7, check: { games: 256, held: true } }) })));
  await click("Improve my deck");
  expect(container.textContent).toContain("Improved from 49% to 70% in a final check of 256 new games with each list.");
  await act(async () => root.render(panel({ onStart: async () => ({ ...result, reason: "cancelled", kept, startRate: 0.49, rate: 0.7 }) })));
  await click("Improve my deck");
  expect(container.textContent).toContain("the gain is not confirmed");
  await act(async () => root.render(panel({ onStart: async () => ({ ...result, startRate: 0.5, rate: 0.5, check: { games: 256, held: false } }) })));
  await click("Improve my deck");
  expect(container.textContent).toContain("your original deck was put back");
});

it("keeps a toolbar pipeline request queued until another test is no longer running, then asks for confirmation", async () => {
  const onBuildAndImprove = vi.fn(async (_opts: AutoImproveOptions, _onEvent: (e: AutoLoopEvent) => void) => result);
  const renderPanel = (otherRunning: boolean) => root.render(
    <AutoImprovePanel
      blockedReason={null}
      pipelineBusy={false}
      pipelineStatus={null}
      busy={false}
      otherRunning={otherRunning}
      opponents={2}
     
      minutesFor={() => 5}
      onStart={vi.fn(async () => result)}
      onBuildAndImprove={onBuildAndImprove}
      onStop={vi.fn()}
      onRestore={vi.fn()}
      canRestore={false}
    />,
  );

  await act(async () => renderPanel(true));
  await act(async () => requestRainbowFishPipeline());
  expect(onBuildAndImprove).not.toHaveBeenCalled();
  await act(async () => renderPanel(false));
  expect(onBuildAndImprove).not.toHaveBeenCalled();
  expect(container.textContent).toContain("Start the Rainbow Fish pipeline?");
  const confirm = [...container.querySelectorAll("button")].find((button) => button.textContent === "Start Rainbow Fish");
  expect(confirm).toBeDefined();
  await act(async () => confirm!.click());
  expect(onBuildAndImprove).toHaveBeenCalledOnce();
});

it("lets the user change the advanced settings in the confirmation before starting", async () => {
  const onBuildAndImprove = vi.fn(async (_opts: AutoImproveOptions, _onEvent: (e: AutoLoopEvent) => void) => result);
  await act(async () => root.render(panel({ onBuildAndImprove })));
  await act(async () => requestRainbowFishPipeline());
  const dialog = container.querySelector('[role="dialog"]')!;
  const time = dialog.querySelector("select")!;
  await act(async () => { time.value = "30"; time.dispatchEvent(new Event("change", { bubbles: true })); });
  await click("Start Rainbow Fish");
  expect(onBuildAndImprove.mock.calls[0][0]).toMatchObject({ maxMinutes: 30 });
});

it("cancels the queued pipeline without starting it", async () => {
  const onBuildAndImprove = vi.fn(async () => result);
  await act(async () => root.render(
    <AutoImprovePanel
      blockedReason={null}
      pipelineBusy={false}
      pipelineStatus={null}
      busy={false}
      otherRunning={false}
      opponents={2}
     
      minutesFor={() => 5}
      onStart={vi.fn(async () => result)}
      onBuildAndImprove={onBuildAndImprove}
      onStop={vi.fn()}
      onRestore={vi.fn()}
      canRestore={false}
    />,
  ));
  await act(async () => requestRainbowFishPipeline());
  const cancel = [...container.querySelectorAll("button")].find((button) => button.textContent === "Cancel");
  expect(cancel).toBeDefined();
  await act(async () => cancel!.click());
  expect(onBuildAndImprove).not.toHaveBeenCalled();
  expect(hasRainbowFishPipelineRequest()).toBe(false);
  expect(container.textContent).not.toContain("Start the Rainbow Fish pipeline?");
});

it("confirms the Rainbow Fish pipeline even when ordinary auto-improve is blocked", async () => {
  const onBuildAndImprove = vi.fn(async (_opts: AutoImproveOptions, _onEvent: (e: AutoLoopEvent) => void) => result);
  await act(async () => root.render(
    <AutoImprovePanel
      blockedReason="Add at least 40 cards to the main deck first."
      pipelineBusy={false}
      pipelineStatus={null}
      busy={false}
      otherRunning={false}
      opponents={2}
     
      minutesFor={() => 5}
      onStart={vi.fn(async () => result)}
      onBuildAndImprove={onBuildAndImprove}
      onStop={vi.fn()}
      onRestore={vi.fn()}
      canRestore={false}
    />,
  ));

  expect(onBuildAndImprove).not.toHaveBeenCalled();
  await act(async () => requestRainbowFishPipeline());
  expect(onBuildAndImprove).not.toHaveBeenCalled();
  const confirm = [...container.querySelectorAll("button")].find((button) => button.textContent === "Start Rainbow Fish");
  expect(confirm).toBeDefined();
  await act(async () => confirm!.click());
  expect(onBuildAndImprove).toHaveBeenCalledOnce();
  expect(onBuildAndImprove.mock.calls[0][0]).toEqual(DEFAULT_AUTO_IMPROVE);
});
