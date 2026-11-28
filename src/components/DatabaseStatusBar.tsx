import { useEffect, useRef, useState } from "react";
import { db } from "../lib/db";
import type { DatabaseStatus } from "../hooks/useDBStatus";
import { requestPersistentStorage, estimateStorage, type PersistenceStatus } from "../lib/persistence";
import { UpdateDatabaseButton } from "./UpdateDatabaseButton";
import { useDBUpdateStore } from "../store/dbUpdateStore";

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
  const [usage, setUsage] = useState<{ usageMb: number; quotaMb: number } | null>(null);

  async function refresh() {
    try {
      const s = await loadStatus();
      setStatus(s);
      setUsage(await estimateStorage());
    } catch {
      // DB not yet initialised — silently ignore
    }
  }

  useEffect(() => {
    refresh();
    const id = setInterval(refresh, 60_000);
    const handler = (e: Event) => setPersistence((e as CustomEvent<PersistenceStatus>).detail);
    window.addEventListener("storage-persistence", handler);
    // Re-read card count after a manual DB update
    const dbRefreshHandler = () => { void refresh(); };
    window.addEventListener("db-refreshed", dbRefreshHandler);
    void requestPersistentStorage().then(setPersistence);
    return () => {
      clearInterval(id);
      window.removeEventListener("storage-persistence", handler);
      window.removeEventListener("db-refreshed", dbRefreshHandler);
    };
  }, []);

  const onClickPersist = async () => setPersistence(await requestPersistentStorage());

  const updatePhase = useDBUpdateStore((st) => st.phase);
  const updateProgress = useDBUpdateStore((st) => st.progress);
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (!wrapRef.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); };
  }, [open]);

  if (!status || status.isEmpty) return null;

  const updating = updatePhase === "downloading" || updatePhase === "importing" || updatePhase === "checking-manifest";
  const needsAttention = status.isStale || (persistence !== null && persistence !== "persisted");
  const pill = updating
    ? `Updating cards${updateProgress ? ` ${updateProgress.percent}%` : "…"}`
    : status.isStale ? "Card data may be outdated" : "Card data ready";

  return (
    <div ref={wrapRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-controls="card-data-status"
        className={`inline-flex min-h-[32px] items-center gap-2 rounded-full border px-3 text-xs transition-colors ${
          needsAttention ? "border-ember/60 text-ember-ink hover:bg-ember/10" : "border-line-strong text-ink-muted hover:bg-surface-2 hover:text-ink"}`}
      >
        <span className={`h-2 w-2 rounded-full ${updating ? "animate-pulse bg-gold" : needsAttention ? "bg-ember" : "bg-flame"}`} aria-hidden="true" />
        <span className="hidden sm:inline">{pill}</span>
        <span className="sm:hidden">{updating ? `${updateProgress?.percent ?? 0}%` : "Cards"}</span>
      </button>

      <div
        id="card-data-status"
        role="dialog"
        aria-label="Card data status"
        hidden={!open}
        className="absolute right-0 top-full z-40 mt-2 w-[min(92vw,360px)] space-y-3 rounded-xl border border-line-strong bg-surface-1 p-4 text-sm shadow-2xl"
      >
        <h2 className="text-sm font-semibold text-parchment">Card data</h2>
        <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
          <dt className="text-ink-subtle">Cards</dt><dd className="tabular-nums text-ink">{status.cardCount.toLocaleString()}</dd>
          <dt className="text-ink-subtle">Sets</dt><dd className="tabular-nums text-ink">{status.setCount.toLocaleString()}</dd>
          {status.lastImportedAt && (<><dt className="text-ink-subtle">Updated</dt><dd className="text-ink">{new Date(status.lastImportedAt).toLocaleDateString()}{status.isStale ? " (may be outdated)" : ""}</dd></>)}
          {usage && (<><dt className="text-ink-subtle">Storage used</dt><dd className="tabular-nums text-ink">{usage.usageMb.toFixed(0)} of {usage.quotaMb.toFixed(0)} MB</dd></>)}
          <dt className="text-ink-subtle">Storage</dt>
          <dd className="text-ink">{persistence === "persisted" ? "Kept by the browser" : persistence ? "May be cleared by the browser" : "Checking…"}</dd>
        </dl>
        {persistence && persistence !== "persisted" && (
          <button type="button" onClick={onClickPersist} className="btn-secondary w-full text-xs"
            title="Browser may evict the card database under storage pressure.">
            Ask the browser to keep card data
          </button>
        )}
        <div className="border-t border-line pt-3"><UpdateDatabaseButton /></div>
        {onRequestImport && (
          <button type="button" onClick={() => { setOpen(false); onRequestImport(); }} className="btn-ghost w-full justify-start text-xs">
            Load card data from a file…
          </button>
        )}
        <p className="text-[11px] text-ink-subtle">
          Card data and images by{" "}
          <a href="https://scryfall.com" target="_blank" rel="noopener noreferrer" className="text-flame-light underline hover:text-flame">Scryfall</a>. © Wizards of the Coast.
        </p>
      </div>
    </div>
  );
}
