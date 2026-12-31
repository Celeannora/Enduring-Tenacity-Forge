/**
 * UpdateDatabaseButton.tsx — Manual "Update card database from Scryfall" control.
 *
 * Designed to live in the DatabaseStatusBar. Shows:
 *   • An "Update" button (disabled while busy or within cooldown).
 *   • An inline progress bar during download / import.
 *   • Success / error banners after completion.
 *   • The Scryfall dataset's own updated_at timestamp so users know
 *     whether a refresh is actually needed.
 */
import { appLog } from "../lib/appLog";

import { useEffect, useRef, useState } from "react";
import { ScryfallUpdateController, canRefreshNow } from "../lib/scryfallUpdate";
import { fetchOracleCardsManifestEntry } from "../lib/scryfallBulk";
import { useDBUpdateStore } from "../store/dbUpdateStore";
import { db } from "../lib/db";

const COOLDOWN_LABEL_MS = 30 * 60 * 1000;

export function UpdateDatabaseButton() {
  const {
    phase,
    progress,
    result,
    error,
    scryfallUpdatedAt,
    setPhase,
    setProgress,
    setResult,
    setError,
    setScryfallMeta,
    reset,
  } = useDBUpdateStore();

  const [localLastUpdated, setLocalLastUpdated] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [check, setCheck] = useState<{ kind: "idle" | "checking" | "up-to-date" | "available" | "error"; message?: string }>({ kind: "idle" });
  const controllerRef = useRef<ScryfallUpdateController | null>(null);

  // Read last-updated from DB on mount
  useEffect(() => {
    db.meta.get("lastImportedAt").then((row) => {
      if (row?.value) setLocalLastUpdated(row.value);
    });
  }, []);

  // Sync localLastUpdated after a successful update
  useEffect(() => {
    if (phase === "done" && result) {
      setLocalLastUpdated(new Date().toISOString());
    }
  }, [phase, result]);

  const isBusy = phase === "downloading" || phase === "importing" || phase === "checking-manifest";
  const cooldownActive = !canRefreshNow(localLastUpdated);
  const canStart = !isBusy && !cooldownActive;

  const handleUpdate = async () => {
    if (!canStart) return;
    reset();
    setCheck({ kind: "idle" });
    setExpanded(true);
    setPhase("checking-manifest");

    const controller = new ScryfallUpdateController();
    controllerRef.current = controller;

    controller.onScryfallMeta = (entry) => setScryfallMeta(entry);
    controller.onProgress = (p) => setProgress(p);
    controller.onDone = (r) => {
      setResult(r);
      appLog.success("cards", `Card data updated: ${r.imported.toLocaleString()} cards.`);
      // Dispatch the same event BulkImporter uses so the rest of the app refreshes
      window.dispatchEvent(new CustomEvent("db-refreshed"));
    };
    controller.onError = (msg) => { setError(msg); appLog.error("cards", "Card data update failed.", msg); };

    await controller.start();
    controllerRef.current = null;
  };

  /** Lightweight manifest-only check: no download, and the update cooldown does not apply. */
  const handleCheck = async () => {
    if (isBusy || check.kind === "checking") return;
    setCheck({ kind: "checking" });
    try {
      const entry = await fetchOracleCardsManifestEntry();
      setScryfallMeta(entry);
      const available = !entry.updated_at || !localLastUpdated
        || new Date(entry.updated_at).getTime() > new Date(localLastUpdated).getTime();
      if (available && entry.updated_at) {
        setCheck({ kind: "available", message: `Update available — Scryfall dataset updated ${new Date(entry.updated_at).toLocaleDateString()}.` });
        appLog.info("cards", `Card data update available (Scryfall dataset updated ${new Date(entry.updated_at).toLocaleDateString()}).`);
      } else if (available) {
        setCheck({ kind: "available", message: "Update available." });
        appLog.info("cards", "Card data update available.");
      } else {
        setCheck({ kind: "up-to-date", message: "Card data is up to date." });
        appLog.info("cards", "Checked for card data updates: up to date.");
      }
    } catch {
      setCheck({ kind: "error", message: "Could not check for updates. Check your connection and try again." });
      appLog.error("cards", "Card data update check failed.");
    }
  };

  const handleCancel = () => {
    controllerRef.current?.cancel();
    setPhase("cancelled");
    controllerRef.current = null;
  };

  const handleDismiss = () => {
    reset();
    setExpanded(false);
  };

  const progressPercent = progress?.percent ?? 0;
  const progressMsg = progress?.message ?? "";

  // ── Cooldown remaining ────────────────────────────────────────────────────
  const cooldownDisplay = (() => {
    if (!localLastUpdated || !cooldownActive) return null;
    const minsLeft = Math.ceil((COOLDOWN_LABEL_MS - (Date.now() - new Date(localLastUpdated).getTime())) / 60_000);
    return `(Available in ${minsLeft} minute${minsLeft === 1 ? "" : "s"})`;
  })();

  return (
    <div className="flex flex-wrap items-center gap-2">
      {/* ── Main update button ── */}
      {phase !== "downloading" && phase !== "importing" && phase !== "checking-manifest" && (
        <button
          onClick={handleUpdate}
          disabled={!canStart}
          title={
            cooldownActive
              ? `Card data was recently updated. ${cooldownDisplay ?? ""}`
              : "Download the latest oracle_cards dataset from Scryfall and replace the local database."
          }
          className="btn-secondary text-xs"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="h-3.5 w-3.5" aria-hidden="true">
            <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
            <path d="M3 3v5h5" />
          </svg>
          Update card data
          {cooldownDisplay && <span className="text-ink-subtle">{cooldownDisplay}</span>}
        </button>
      )}

      {/* ── Cancel button while busy ── */}
      {isBusy && (
        <button
          onClick={handleCancel}
          className="btn-ghost text-xs text-ember-ink"
        >
          Cancel update
        </button>
      )}

      {/* ── Check for updates (manifest only; no cooldown) ── */}
      {phase !== "downloading" && phase !== "importing" && phase !== "checking-manifest" && (
        <button
          onClick={handleCheck}
          disabled={isBusy || check.kind === "checking"}
          title="Fetch the Scryfall manifest and compare its dataset date with the local copy. No download."
          className="btn-ghost text-xs"
        >
          {check.kind === "checking" ? "Checking…" : "Check for updates"}
        </button>
      )}
      {check.kind !== "idle" && check.kind !== "checking" && check.message && (
        <span role="status" className={`text-xs ${check.kind === "available" ? "text-gold" : check.kind === "error" ? "text-danger-ink" : "text-ink-subtle"}`}>
          {check.message}
        </span>
      )}

      {/* ── Scryfall dataset meta (when we know it) ── */}
      {scryfallUpdatedAt && !isBusy && phase === "idle" && (
        <span className="text-ink-subtle text-xs" title={`Scryfall oracle_cards last updated: ${new Date(scryfallUpdatedAt).toLocaleDateString()}`}>
          · Scryfall: {new Date(scryfallUpdatedAt).toLocaleDateString()}
        </span>
      )}

      {/* ── Inline progress bar ── */}
      {(isBusy || expanded) && (
        <div className="flex items-center gap-2 min-w-0">
          {isBusy && (
            <>
              <div className="w-24 h-1.5 overflow-hidden rounded-full bg-surface-2 shrink-0">
                <div
                  className="h-full bg-gold transition-all duration-300"
                  style={{ width: `${progressPercent}%` }}
                />
              </div>
              <span className="text-xs text-ink-subtle truncate max-w-[140px]">{progressMsg}</span>
            </>
          )}

          {/* Done */}
          {phase === "done" && result && (
            <>
              <span className="text-xs text-flame-light">
                ✓ Update complete ({result.imported.toLocaleString()} cards)
              </span>
              <button
                onClick={handleDismiss}
                className="text-ink-subtle hover:text-ink-muted text-xs leading-none"
                aria-label="Dismiss"
              >
                ✕
              </button>
            </>
          )}

          {/* Error */}
          {phase === "error" && error && (
            <>
              <span className="text-xs text-danger-ink truncate max-w-[180px]" title={error}>
                ✕ {error}
              </span>
              <button
                onClick={handleDismiss}
                className="text-ink-subtle hover:text-ink-muted text-xs leading-none"
                aria-label="Dismiss"
              >
                ✕
              </button>
            </>
          )}

          {/* Cancelled */}
          {phase === "cancelled" && (
            <>
              <span className="text-xs text-ink-subtle">Update cancelled.</span>
              <button
                onClick={handleDismiss}
                className="text-ink-subtle hover:text-ink-muted text-xs leading-none"
                aria-label="Dismiss"
              >
                ✕
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
