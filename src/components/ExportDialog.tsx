import { useEffect, useMemo, useRef } from "react";
import { DeckExportPanel } from "./DeckExportPanel";
import { useDeckStore, useMainboardEntries, useSideboardEntries } from "../store/deckStore";
import { IconClose } from "./ui/icons";

export function ExportDialog({ onClose }: { onClose: () => void }) {
  const main = useMainboardEntries();
  const side = useSideboardEntries();
  const deckName = useDeckStore((s) => s.deckName);
  const ref = useRef<HTMLDivElement | null>(null);
  const deck = useMemo(() => ({
    name: deckName,
    mainboard: main.map((e) => ({ quantity: e.quantity, card: e.card })),
    sideboard: side.map((e) => ({ quantity: e.quantity, card: e.card })),
  }), [main, side, deckName]);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("keydown", onKey); prev?.focus(); };
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-abyss/70 backdrop-blur-sm sm:items-center" onClick={onClose}>
      <div ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Export deck"
        className="max-h-[90dvh] w-full max-w-2xl overflow-y-auto rounded-t-2xl border border-line-strong bg-surface-1 p-5 shadow-2xl focus:outline-none sm:rounded-2xl"
        onClick={(e) => e.stopPropagation()}>
        <div className="mb-2 flex justify-end">
          <button type="button" onClick={onClose} className="btn-ghost h-8 w-8 px-0" aria-label="Close export"><IconClose /></button>
        </div>
        <DeckExportPanel deck={deck} />
      </div>
    </div>
  );
}
