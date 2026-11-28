import type React from "react";
import { appLog } from "../lib/appLog";
import { useMemo, useRef, useState } from "react";
import type { ImportProgress, ImportResult } from "../lib/types";
import { fetchOracleCardsManifestEntry, downloadScryfallBulkFile } from "../lib/scryfallBulk";

interface BulkImporterProps {
  onImportDone?: (result: ImportResult) => void;
  /** "first-run" renders the one-time download as the page's single primary action. */
  variant?: "first-run" | "library";
}

export function BulkImporter({ onImportDone, variant = "library" }: BulkImporterProps = {}) {
  const firstRun = variant === "first-run";
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [progress, setProgress] = useState<ImportProgress | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);

  const worker = useMemo(
    () => new Worker(new URL("../workers/importWorker.ts", import.meta.url), { type: "module" }),
    []
  );

  const attachWorkerHandlers = () => {
    worker.onmessage = (msg: MessageEvent) => {
      const { type, payload } = msg.data;
      if (type === "progress") setProgress(payload as ImportProgress);
      if (type === "done") {
        const r = payload as ImportResult;
        setResult(r);
        appLog.success("cards", `Card data ready: ${r.imported.toLocaleString()} cards.`);
        onImportDone?.(r);
      }
      if (type === "error") { setError(String(payload)); appLog.error("cards", "Card data import failed.", String(payload)); }
    };
  };

  const onPickFile = () => inputRef.current?.click();

  const onFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setError(null);
    setResult(null);
    appLog.info("cards", `Importing card data from ${file.name}.`);
    attachWorkerHandlers();
    worker.postMessage(file);
  };

  const onDownloadFromScryfall = async () => {
    setError(null);
    setResult(null);
    setDownloading(true);
    try {
      setProgress({
        phase: "reading",
        percent: 1,
        processed: 0,
        total: 0,
        message: "Fetching Scryfall bulk-data manifest..."
      });

      appLog.info("cards", "Downloading card data from Scryfall.");
      const entry = await fetchOracleCardsManifestEntry();
      const file = await downloadScryfallBulkFile(entry, setProgress);

      attachWorkerHandlers();
      worker.postMessage(file);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      appLog.error("cards", "Card data download failed.", e);
      setProgress(null);
    } finally {
      setDownloading(false);
    }
  };

  return (
    <section className="panel p-6 text-ink" aria-labelledby="card-data-heading">
      <div className="mb-4">
        <h2 id="card-data-heading" className="text-lg font-semibold text-parchment">
          {firstRun ? "First, get the card data" : "Card library"}
        </h2>
        <p className="mt-1 text-sm text-ink-muted">
          {firstRun
            ? "The builder needs every Standard card on this computer. It downloads once from Scryfall, about 150 MB, and stays in your browser."
            : "Replace the local card data with a fresh download from Scryfall, or load an oracle_cards.json file you already have."}
        </p>
      </div>

      <input
        ref={inputRef}
        type="file"
        accept=".json,application/json"
        className="hidden"
        onChange={onFileChange}
      />

      <div className="flex flex-wrap gap-3">
        <button
          onClick={onDownloadFromScryfall}
          disabled={downloading}
          className={`btn-primary ${firstRun ? "glimmer min-h-[44px] px-6 text-base" : ""}`}
        >
          {downloading ? "Downloading…" : firstRun ? "Download card data (one time)" : "Download from Scryfall"}
        </button>
        <button
          onClick={onPickFile}
          disabled={downloading}
          className={firstRun ? "btn-ghost" : "btn-secondary"}
        >
          {firstRun ? "I have the file already" : "Choose Local File"}
        </button>
      </div>

      <p className="mt-3 text-xs text-ink-subtle">
        Nothing is uploaded. Card data and images by Scryfall.
      </p>

      {progress && (
        <div className="mt-6">
          <div className="mb-2 flex items-center justify-between text-sm text-ink">
            <span>{progress.message}</span>
            <span>{progress.percent}%</span>
          </div>
          <div className="h-3 overflow-hidden rounded-full bg-surface-2">
            <div
              className="h-full bg-gold transition-all duration-300"
              style={{ width: `${progress.percent}%` }}
            />
          </div>
        </div>
      )}

      {result && (
        <div className="mt-6 rounded-lg border border-flame-deep bg-flame-deep/30 p-4 text-sm">
          <div className="font-medium text-flame-light">Card data ready: {result.imported.toLocaleString()} cards</div>
          <div className="text-ink-muted">Skipped {result.skipped.toLocaleString()} of {result.totalSeen.toLocaleString()} entries · {result.timestamp}</div>
        </div>
      )}

      {error && (
        <div className="mt-6 rounded-lg border border-danger/50 bg-danger/15 p-4 text-sm text-danger-ink">
          {error}
        </div>
      )}
    </section>
  );
}
