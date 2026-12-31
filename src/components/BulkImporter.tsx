import type React from "react";
import { appLog } from "../lib/appLog";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ImportProgress, ImportResult } from "../lib/types";
import { fetchOracleCardsManifestEntry, downloadScryfallBulkFile } from "../lib/scryfallBulk";
import { IconDownload, IconFolder } from "./ui/icons";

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
  const [busy, setBusy] = useState(false);

  const worker = useMemo(
    () => new Worker(new URL("../workers/importWorker.ts", import.meta.url), { type: "module" }),
    []
  );

  useEffect(() => () => worker.terminate(), [worker]);

  const attachWorkerHandlers = () => {
    worker.onmessage = (msg: MessageEvent) => {
      const { type, payload } = msg.data;
      if (type === "progress") setProgress(payload as ImportProgress);
      if (type === "done") {
        const imported = payload as ImportResult;
        setBusy(false);
        setResult(imported);
        appLog.success("cards", `Card data ready: ${imported.imported.toLocaleString()} cards.`);
        onImportDone?.(imported);
      }
      if (type === "error") {
        setBusy(false);
        setError(String(payload));
        appLog.error("cards", "Card data import failed.", String(payload));
      }
    };
    worker.onerror = (event) => {
      setBusy(false);
      setError(event.message || "The card data could not be processed.");
      appLog.error("cards", "Card data import worker failed.", event.message);
    };
  };

  const onPickFile = () => inputRef.current?.click();

  const onFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    setError(null);
    setResult(null);
    setProgress(null);
    setBusy(true);
    appLog.info("cards", `Importing card data from ${file.name}.`);
    attachWorkerHandlers();
    worker.postMessage(file);
    event.target.value = "";
  };

  const onDownloadFromScryfall = async () => {
    setError(null);
    setResult(null);
    setBusy(true);
    setProgress({
      phase: "reading",
      percent: 1,
      processed: 0,
      total: 0,
      message: "Connecting to Scryfall…"
    });

    try {
      appLog.info("cards", "Downloading card data from Scryfall.");
      const entry = await fetchOracleCardsManifestEntry();
      const file = await downloadScryfallBulkFile(entry, setProgress);

      attachWorkerHandlers();
      worker.postMessage(file);
    } catch (cause) {
      setBusy(false);
      setError(cause instanceof Error ? cause.message : String(cause));
      appLog.error("cards", "Card data download failed.", cause);
      setProgress(null);
    }
  };

  const progressLabel = progress?.message ?? "Preparing card data…";

  return (
    <section className={firstRun ? "first-run-data-panel" : "panel p-6 text-ink"} aria-labelledby="card-data-heading">
      <div className={firstRun ? "first-run-data-heading" : "mb-4"}>
        {firstRun && <span className="first-run-section-label">Step 1 · Card library</span>}
        <h2 id="card-data-heading" className={firstRun ? "first-run-data-title" : "text-lg font-semibold text-parchment"}>
          {firstRun ? "Get the card library" : "Card library"}
        </h2>
        <p className={firstRun ? "first-run-data-copy" : "mt-1 text-sm text-ink-muted"}>
          {firstRun
            ? "Download Scryfall’s card data once. The library uses about 150 MB of browser storage and stays on this device."
            : "Replace the local card data with a fresh download from Scryfall, or load an oracle_cards.json file you already have."}
        </p>
      </div>

      <input
        ref={inputRef}
        type="file"
        accept=".json,application/json"
        className="hidden"
        disabled={busy}
        onChange={onFileChange}
        aria-label="Choose a local card data JSON file"
      />

      <div className={firstRun ? "first-run-data-actions" : "flex flex-wrap gap-3"}>
        <button
          onClick={onDownloadFromScryfall}
          disabled={busy}
          className={firstRun ? "first-run-download glimmer" : "btn-primary"}
        >
          {firstRun && <IconDownload size={19} />}
          <span>{busy
            ? firstRun ? "Preparing your card library…" : "Working…"
            : firstRun ? "Download card data" : "Download from Scryfall"}</span>
          {firstRun && !busy && <>{" "}<small>One-time setup · about 150 MB stored</small></>}
        </button>
        <button
          onClick={onPickFile}
          disabled={busy}
          className={firstRun ? "first-run-choose" : "btn-secondary"}
        >
          {firstRun && <IconFolder size={17} />}
          {firstRun ? "Choose an existing JSON file" : "Choose Local File"}
        </button>
      </div>

      {firstRun ? (
        <p className="first-run-source-note">Card data and images are provided by Scryfall.</p>
      ) : (
        <p className="mt-3 text-sm text-ink-subtle">Nothing is uploaded. Card data and images by Scryfall.</p>
      )}

      {progress && (
        <div className={firstRun ? "first-run-progress" : "mt-6"}>
          <div className="mb-2 flex items-center justify-between gap-3 text-sm text-ink" aria-live="polite">
            <span>{progressLabel}</span>
            <span>{progress.percent}%</span>
          </div>
          <div
            className="h-3 overflow-hidden rounded-full bg-surface-2"
            role="progressbar"
            aria-label="Card data setup progress"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progress.percent}
            aria-valuetext={`${progress.percent}%: ${progressLabel}`}
          >
            <div className="h-full bg-gold transition-all duration-300" style={{ width: `${progress.percent}%` }} />
          </div>
        </div>
      )}

      {result && (
        <div className="mt-6 rounded-lg border border-flame-deep bg-flame-deep/30 p-4 text-sm" role="status">
          <div className="font-medium text-flame-light">Card data ready: {result.imported.toLocaleString()} cards</div>
          <div className="text-ink-muted">Skipped {result.skipped.toLocaleString()} of {result.totalSeen.toLocaleString()} entries · {result.timestamp}</div>
        </div>
      )}

      {error && (
        <div className="mt-6 rounded-lg border border-danger/50 bg-danger/15 p-4 text-sm text-danger-ink" role="alert">
          <strong>Card data could not be added.</strong>
          <p className="mt-1">{error} Try the download again or choose a different JSON file.</p>
        </div>
      )}
    </section>
  );
}
