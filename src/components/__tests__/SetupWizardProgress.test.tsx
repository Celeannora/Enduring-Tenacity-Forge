import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SetupWizardProgress } from "../SetupWizardProgress";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;
const handlers = { onTest: vi.fn(), onFinish: vi.fn() };

beforeEach(() => {
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.append(container);
});

afterEach(async () => {
  if (root) await act(async () => root.unmount());
  container.remove();
});

async function renderProgress(step: "build" | "test", isOnTestView = false) {
  root = createRoot(container);
  await act(async () => root.render(
    <SetupWizardProgress step={step} isOnTestView={isOnTestView} {...handlers} />
  ));
}

describe("SetupWizardProgress", () => {
  it("marks deck building as the active step and explains the available paths", async () => {
    await renderProgress("build");

    expect(container.querySelector('[aria-current="step"]')?.textContent).toContain("Build a deck");
    expect(container.textContent).toContain("generate a deck, import a list, or add cards yourself");
    expect(container.querySelector("button")?.textContent).toBe("Skip guide");
  });

  it("offers an explicit transition to testing once the deck is ready", async () => {
    await renderProgress("test");

    expect(container.querySelector('[aria-current="step"]')?.textContent).toContain("Test your list");
    const testButton = [...container.querySelectorAll("button")].find(button => button.textContent === "Test this deck");
    expect(testButton).toBeTruthy();
    await act(async () => testButton?.click());
    expect(handlers.onTest).toHaveBeenCalledOnce();
  });

  it("explains how to finish when already on the test view", async () => {
    await renderProgress("test", true);

    expect(container.textContent).toContain("Run your first test below");
    expect([...container.querySelectorAll("button")].some(button => button.textContent === "Test this deck")).toBe(false);
  });
});
