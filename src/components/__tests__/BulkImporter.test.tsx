import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ImportProgress, ImportResult } from "../../lib/types";

const bulkMocks = vi.hoisted(() => ({
  fetchManifest: vi.fn(),
  downloadFile: vi.fn(),
}));

vi.mock("../../lib/scryfallBulk", () => ({
  fetchOracleCardsManifestEntry: bulkMocks.fetchManifest,
  downloadScryfallBulkFile: bulkMocks.downloadFile,
}));

import { BulkImporter } from "../BulkImporter";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const workers: MockWorker[] = [];

class MockWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  postMessage = vi.fn();
  terminate = vi.fn();

  constructor() {
    workers.push(this);
  }
}
let root: Root;
let container: HTMLDivElement;
const importResult: ImportResult = {
  imported: 100,
  skipped: 2,
  totalSeen: 102,
  timestamp: "2026-01-01T00:00:00.000Z",
};

beforeEach(() => {
  vi.clearAllMocks();
  workers.length = 0;
  vi.stubGlobal("Worker", MockWorker);
  bulkMocks.fetchManifest.mockResolvedValue({ type: "oracle_cards" });
  bulkMocks.downloadFile.mockImplementation(async (_entry: unknown, onProgress: (progress: ImportProgress) => void) => {
    onProgress({ phase: "reading", percent: 18, processed: 18, total: 100, message: "Downloading card data…" });
    return new File(["{}"], "oracle-cards.jsonl", { type: "application/x-ndjson" });
  });
  container = document.createElement("div");
  document.body.append(container);
});

afterEach(async () => {
  if (root) await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function renderImporter(onImportDone = vi.fn()) {
  root = createRoot(container);
  await act(async () => root.render(<BulkImporter variant="first-run" onImportDone={onImportDone} />));
  return onImportDone;
}

describe("BulkImporter first-run workflow", () => {
  it("keeps setup actions locked through download and parsing, then reports completion", async () => {
    const onImportDone = await renderImporter();
    const worker = workers[0];
    const [downloadButton, chooseFileButton] = container.querySelectorAll<HTMLButtonElement>("button");

    await act(async () => {
      downloadButton.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(bulkMocks.fetchManifest).toHaveBeenCalledOnce();
    expect(bulkMocks.downloadFile).toHaveBeenCalledOnce();
    expect(worker.postMessage).toHaveBeenCalledOnce();
    expect(downloadButton.disabled).toBe(true);
    expect(chooseFileButton.disabled).toBe(true);
    expect(container.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("18");

    await act(async () => {
      worker.onmessage?.(new MessageEvent("message", {
        data: { type: "progress", payload: { phase: "parsing", percent: 65, processed: 65, total: 100, message: "Adding cards…" } },
      }));
    });
    expect(container.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("65");

    await act(async () => {
      worker.onmessage?.(new MessageEvent("message", { data: { type: "done", payload: importResult } }));
    });
    expect(downloadButton.disabled).toBe(false);
    expect(chooseFileButton.disabled).toBe(false);
    expect(onImportDone).toHaveBeenCalledWith(importResult);
    expect(container.textContent).toContain("Card data ready: 100 cards");
  });

  it("re-enables setup actions and gives a recovery path after download failure", async () => {
    bulkMocks.fetchManifest.mockRejectedValueOnce(new Error("Network unavailable"));
    await renderImporter();
    const downloadButton = container.querySelector<HTMLButtonElement>("button")!;

    await act(async () => {
      downloadButton.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(downloadButton.disabled).toBe(false);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Try the download again");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Network unavailable");
  });
});
