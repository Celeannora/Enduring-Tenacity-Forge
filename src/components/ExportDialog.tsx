import { useMemo } from "react";
import { DeckExportPanel } from "./DeckExportPanel";
import { useDeckStore, useMainboardEntries, useSideboardEntries } from "../store/deckStore";
import type { DeckSnapshot } from "../store/saveStatus";
import { useDialog } from "./ui/useDialog";
import { IconClose } from "./ui/icons";

/** Exports the open deck, or `snapshot` when a deck that could not be saved needs rescuing. */
export function ExportDialog({ onClose, snapshot }: { onClose: () => void; snapshot?: DeckSnapshot | null }) {
  const activeMain = useMainboardEntries();
  const activeSide = useSideboardEntries();
  const activeName = useDeckStore((s) => s.deckName);
  const ref = useDialog(onClose);
  const deck = useMemo(() => {
    const main = snapshot ? snapshot.entries.filter((e) => e.board === "main") : activeMain;
    const side = snapshot ? snapshot.entries.filter((e) => e.board === "side") : activeSide;
    return {
      name: snapshot ? snapshot.deckName : activeName,
      mainboard: main.map((e) => ({ quantity: e.quantity, card: e.card })),
      sideboard: side.map((e) => ({ quantity: e.quantity, card: e.card })),
    };
  }, [activeMain, activeSide, activeName, snapshot]);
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
