import { useEffect, useState } from "react";
import type { KeptSwap } from "../lib/autoloop/autoloop";
import { db } from "../lib/db";

const rate = (x: number | null) => (x == null ? null : Math.round(x * 100));

/** Card pictures by oracle id. A missing picture is fine: the name is always shown. */
function useCardImages(swaps: readonly KeptSwap[]): ReadonlyMap<string, string> {
  const [images, setImages] = useState<ReadonlyMap<string, string>>(new Map());
  const ids = [...new Set(swaps.flatMap((s) => s.changes.map((c) => c.oracleId)))].sort().join("|");
  useEffect(() => {
    if (!ids) return;
    let live = true;
    void (async () => {
      try {
        const cards = await db.cards.where("oracleId").anyOf(ids.split("|")).toArray();
        const found = new Map<string, string>();
        for (const c of cards) if (c.imageNormal && !found.has(c.oracleId)) found.set(c.oracleId, c.imageNormal);
        if (live) setImages(found);
      } catch { /* names alone are enough */ }
    })();
    return () => { live = false; };
  }, [ids]);
  return images;
}

/** Swaps Auto-improve kept: what left, what came in, and how the win rate moved. */
export function SwapList({ swaps }: { swaps: readonly KeptSwap[] }) {
  const images = useCardImages(swaps);
  if (swaps.length === 0) return null;
  return (
    <section aria-label="Changes kept" className="space-y-2">
      <h3 className="text-sm font-semibold text-ink">Changes kept ({swaps.length})</h3>
      <ol className="space-y-2">
        {swaps.map((swap, i) => {
          const before = rate(swap.before), after = rate(swap.after);
          const gain = before != null && after != null ? after - before : Math.round(swap.gain * 100);
          return (
            <li key={i} className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-line bg-surface-1 p-3" data-testid="kept-swap">
              <div className="grid min-w-0 flex-1 basis-64 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2">
                <Side label="Out" changes={swap.changes.filter((c) => c.delta < 0)} images={images} />
                <span aria-hidden className="text-ink-subtle">→</span>
                <Side label="In" changes={swap.changes.filter((c) => c.delta > 0)} images={images} />
              </div>
              <p className="text-sm tabular-nums text-ink-muted">
                {before != null && after != null && <>{before}% <span aria-hidden>→</span><span className="sr-only">to</span> {after}% </>}
                <strong className={gain > 0 ? "text-flame" : "text-ink"}>{gain > 0 ? "+" : ""}{gain} pts</strong>
              </p>
            </li>
          );
        })}
      </ol>
      <p className="text-xs text-ink-subtle">Each change was compared with the list before it on fresh games. The gains are estimates and do not add up exactly.</p>
    </section>
  );
}

function Side({ label, changes, images }: { label: "Out" | "In"; changes: KeptSwap["changes"]; images: ReadonlyMap<string, string> }) {
  return (
    <div className="min-w-0 space-y-1">
      <p className={`text-xs font-semibold ${label === "In" ? "text-flame" : "text-rose"}`}>{label}</p>
      {changes.map((c) => {
        const image = c.card?.imageNormal ?? images.get(c.oracleId);
        return (
          <div key={c.oracleId} className="flex min-w-0 items-center gap-2">
            {image && <img src={image} alt="" loading="lazy" className={`h-12 w-9 shrink-0 rounded border border-line object-cover ${label === "Out" ? "opacity-60" : ""}`} />}
            <span className="min-w-0 break-words text-sm text-ink">{Math.abs(c.delta)} {c.name}</span>
          </div>
        );
      })}
    </div>
  );
}
