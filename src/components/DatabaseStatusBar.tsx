import { useEffect, useRef, useState } from "react";
import { db } from "../lib/db";
import type { DatabaseStatus } from "../hooks/useDBStatus";
import { requestPersistentStorage, type PersistenceStatus } from "../lib/persistence";
import { useDBUpdateStore } from "../store/dbUpdateStore";
import { CardDataStatusPanel } from "./CardDataStatusPanel";

const STALE_AFTER_MS = 30 * 24 * 60 * 60 * 1000;

async function loadStatus(): Promise<DatabaseStatus> {
  const cardCount = await db.cards.count();
  const lastImportedRow = await db.meta.get("lastImportedAt");
  const lastImportedAt = lastImportedRow?.value ?? null;

  let setCount = 0;
  if (cardCount > 0) {
    const sets = new Set<string>();
    await db.cards.each((c) => { if (c.setCode) sets.add(c.setCode); });
    setCount = sets.size;
  }

  const isStale = lastImportedAt
    ? Date.now() - new Date(lastImportedAt).getTime() > STALE_AFTER_MS
    : false;

  return { cardCount, setCount, lastImportedAt, isStale, isEmpty: cardCount === 0 };
}

interface Props {
  onRequestImport?: () => void;
}

export function DatabaseStatusBar({ onRequestImport }: Props) {
  const [status, setStatus] = useState<DatabaseStatus | null>(null);
  const [persistence, setPersistence] = useState<PersistenceStatus | null>(null);
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  async function refresh() {
    try {
      setStatus(await loadStatus());
    } catch {
      // DB not yet initialised — silently ignore
    }
  }

  useEffect(() => {
    refresh();
    const id = setInterval(refresh, 60_000);
    const handler = (e: Event) => setPersistence((e as CustomEvent<PersistenceStatus>).detail);
    window.addEventListener("storage-persistence", handler);
    const dbRefreshHandler = () => { void refresh(); };
    window.addEventListener("db-refreshed", dbRefreshHandler);
    void requestPersistentStorage().then(setPersistence);
    return () => {
      clearInterval(id);
      window.removeEventListener("storage-persistence", handler);
      window.removeEventListener("db-refreshed", dbRefreshHandler);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (!wrapRef.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const updatePhase = useDBUpdateStore((st) => st.phase);
  const updateProgress = useDBUpdateStore((st) => st.progress);

  if (!status || status.isEmpty) return null;

  const updating = updatePhase === "downloading" || updatePhase === "importing" || updatePhase === "checking-manifest";
  const needsAttention = status.isStale || (persistence !== null && persistence !== "persisted");
  // Condensed status word for the pill; the full sentence stays as the accessible name.
  const pill = updating
    ? updateProgress ? `Updating ${updateProgress.percent}%` : "Updating…"
    : status.isStale ? "Update required" : "Current";
  const pillLabel = updating
    ? "Card data is updating"
    : status.isStale ? "Card data requires updating" : "Card data is current";

  return (
    <div ref={wrapRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-controls="card-data-status"
        aria-label={pillLabel}
        className={`inline-flex min-h-[32px] items-center gap-2 rounded-full border px-3 text-xs transition-colors ${
          needsAttention ? "border-ember/60 text-ember-ink hover:bg-ember/10" : "border-line-strong text-ink-muted hover:bg-surface-2 hover:text-ink"}`}
      >
        <span className={`h-2 w-2 rounded-full ${updating ? "animate-pulse bg-gold" : needsAttention ? "bg-ember" : "bg-flame"}`} aria-hidden="true" />
        <span>{pill}</span>
      </button>

      <div
        id="card-data-status"
        role="dialog"
        aria-label="Card data status"
        hidden={!open}
        className="absolute right-0 top-full z-40 mt-2 w-[min(92vw,360px)] space-y-3 rounded-xl border border-line-strong bg-surface-1 p-4 text-sm shadow-2xl"
      >
        <h2 className="text-sm font-semibold text-parchment">Card data status</h2>
        <CardDataStatusPanel onRequestImport={onRequestImport ? () => { setOpen(false); onRequestImport(); } : undefined} />
      </div>
    </div>
  );
}
