import { useEffect, useState } from "react";
import { useDeckStore } from "../store/deckStore";
import { useSaveStatus, type DeckSnapshot } from "../store/saveStatus";
import { retrySave, undoNewDeck } from "../store/deckSafety";
import { IconClose } from "./ui/icons";

/** Small header label. Failures are announced by the notice below, so this stays quiet. */
export function SaveStatusLabel() {
  const status = useSaveStatus((s) => s.status);
  if (status === "idle") return null;
  return (
    <span className={`whitespace-nowrap text-xs ${status === "error" ? "text-danger-ink" : "text-ink-muted"}`} data-testid="save-status">
      {status === "saving" ? "Saving…" : status === "saved" ? "Saved" : "Couldn't save"}
    </span>
  );
}

/** Notices that need an action: a deck that could not be saved, and Undo after starting a new deck. */
export function DeckNotices({ onExport }: { onExport: (deck: DeckSnapshot) => void }) {
  const unsaved = useSaveStatus((s) => s.unsaved);
  const replaced = useSaveStatus((s) => s.replaced);
  const activeDeckId = useDeckStore((s) => s.activeDeckId);
  const isEmpty = useDeckStore((s) => s.entries.length === 0);
  const [retrying, setRetrying] = useState(false);

  // Undo is offered until the new deck has cards or another deck is opened.
  useEffect(() => {
    if (!isEmpty) useSaveStatus.setState({ replaced: null });
  }, [isEmpty, activeDeckId]);

  const retry = async () => { setRetrying(true); await retrySave(); setRetrying(false); };

  return (
    <>
      {unsaved && (
        <div role="alert" className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-danger/50 bg-danger/15 px-4 py-2 text-sm text-danger-ink">
          <span className="min-w-0 flex-1 basis-56">Couldn&apos;t save &quot;{unsaved.deckName || "Untitled deck"}&quot;. Try again, or export a copy before you close the app.</span>
          <button type="button" className="btn-secondary min-h-[36px] px-3 text-sm" disabled={retrying} onClick={() => void retry()}>{retrying ? "Saving…" : "Retry"}</button>
          <button type="button" className="btn-secondary min-h-[36px] px-3 text-sm" onClick={() => onExport(unsaved)}>Export</button>
        </div>
      )}
      <div role="status" className={replaced ? "flex shrink-0 items-center gap-3 border-b border-line-strong bg-surface-2 px-4 py-1.5 text-sm text-ink" : "sr-only"}>
        {replaced && (
          <>
            <span className="min-w-0 flex-1">Saved &quot;{replaced.deckName || "Untitled deck"}&quot; and started a new deck.</span>
            <button type="button" className="min-h-[36px] px-2 font-semibold text-gold hover:text-gold-light" onClick={undoNewDeck}>Undo</button>
            <button type="button" className="btn-ghost h-9 w-9 shrink-0 px-0" aria-label="Dismiss" onClick={() => useSaveStatus.setState({ replaced: null })}><IconClose size={14} /></button>
          </>
        )}
      </div>
    </>
  );
}
