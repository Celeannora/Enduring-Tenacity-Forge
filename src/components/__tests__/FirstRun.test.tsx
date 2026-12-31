import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FirstRun } from "../FirstRun";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class MockWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  postMessage = vi.fn();
  terminate = vi.fn();
}

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("Worker", MockWorker);
  container = document.createElement("div");
  document.body.append(container);
});

afterEach(async () => {
  if (root) await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function renderFirstRun(onDone = vi.fn()) {
  root = createRoot(container);
  await act(async () => root.render(<FirstRun onDone={onDone} />));
  return onDone;
}

describe("FirstRun", () => {
  it("guides new users from card setup to deck building and testing", async () => {
    await renderFirstRun();

    expect(container.querySelector("h1")?.textContent).toBe("Enduring Tenacity");
    expect(container.textContent).toContain("Build, validate, and test Magic decks on this device.");
    expect(container.textContent).not.toContain("Standard decks");
    expect(container.querySelector('[aria-label="Getting started"]')?.children).toHaveLength(3);
    expect(container.querySelector('[aria-current="step"]')?.textContent).toContain("Get card data");
    expect(container.textContent).toContain("Build a deck");
    expect(container.textContent).toContain("Test your list");
    expect(container.textContent).toContain("Your deck stays here.");
  });

  it("offers download and local-file paths with a clear one-time size estimate", async () => {
    await renderFirstRun();

    const buttons = [...container.querySelectorAll("button")];
    expect(buttons.map(button => button.textContent?.replace(/\s+/g, " ").trim())).toEqual([
      "Download card data One-time setup · about 150 MB stored",
      "Choose an existing JSON file",
    ]);
    expect(container.querySelector<HTMLInputElement>('input[type="file"]')?.accept).toBe(".json,application/json");
  });
});
