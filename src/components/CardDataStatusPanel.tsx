import { useEffect, useState } from "react";
import { db } from "../lib/db";
import type { DatabaseStatus } from "../hooks/useDBStatus";
import { requestPersistentStorage, estimateStorage, type PersistenceStatus } from "../lib/persistence";
import { UpdateDatabaseButton } from "./UpdateDatabaseButton";

const STALE_AFTER_MS = 30 * 24 * 60 * 60 * 1000;

/** Human-readable storage size: MB below 1 GB, GB at or above it. */
function formatStorage(mb: number): string {
  return mb >= 1024
    ? `${(mb / 1024).toLocaleString(undefined, { maximumFractionDigits: 0 })} GB`
    : `${mb.toLocaleString(undefined, { maximumFractionDigits: 0 })} MB`;
}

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
  /** When provided, renders an "Import card data from a file…" button. */
  onRequestImport?: () => void;
}

/**
 * Card-data status, persistence, and update controls. Rendered inside the
 * header pill popover and, in full, on the Settings page.
 */
export function CardDataStatusPanel({ onRequestImport }: Props) {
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

  if (!status) return <p className="text-sm text-ink-muted">Checking card data…</p>;
  if (status.isEmpty) return <p className="text-sm text-ink-muted">No card data imported yet. Import a file below to get started.</p>;

  return (
    <div className="space-y-3 text-sm">
      <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
        <dt className="text-ink-subtle">Card count</dt><dd className="tabular-nums text-ink">{status.cardCount.toLocaleString()}</dd>
        <dt className="text-ink-subtle">Set count</dt><dd className="tabular-nums text-ink">{status.setCount.toLocaleString()}</dd>
        {status.lastImportedAt && (<><dt className="text-ink-subtle">Last updated</dt><dd className="text-ink">{new Date(status.lastImportedAt).toLocaleDateString()}{status.isStale ? " (requires updating)" : ""}</dd></>)}
        {usage && (<><dt className="text-ink-subtle">Storage used</dt><dd className="tabular-nums text-ink">{formatStorage(usage.usageMb)} of {formatStorage(usage.quotaMb)}</dd></>)}
        <dt className="text-ink-subtle">Persistence</dt>
        <dd className="text-ink">{persistence === "persisted" ? "Persisted by the browser" : persistence ? "Not persisted; may be cleared by the browser" : "Verifying persistence…"}</dd>
      </dl>
      {persistence && persistence !== "persisted" && (
        <button type="button" onClick={onClickPersist} className="btn-secondary w-full text-xs"
          title="The browser may evict the local card database under storage pressure.">
          Request persistent storage
        </button>
      )}
      <div className="border-t border-line pt-3"><UpdateDatabaseButton /></div>
      {onRequestImport && (
        <button type="button" onClick={onRequestImport} className="btn-ghost w-full justify-start text-xs">
          Import card data from a file…
        </button>
      )}
      <p className="text-sm text-ink-subtle">
        Card data and images provided by{" "}
        <a href="https://scryfall.com" target="_blank" rel="noopener noreferrer" className="text-flame-light underline hover:text-flame">Scryfall</a>. © Wizards of the Coast.
      </p>
    </div>
  );
}
