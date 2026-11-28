import { useEffect, useState } from "react";
import { exportArena, exportCSV, exportJSON, exportMTGO, exportShareableLink, generateDeckName } from "../lib/deckExporter";
import type { ExportDeck } from "../lib/deckExporter";

interface Props {
  deck: ExportDeck;
}

/** Derive a display name: use stored name if set, otherwise auto-generate from deck contents. */
function autoName(deck: ExportDeck): string {
  if (deck.name && deck.name.trim() && deck.name.trim() !== "New Deck" && deck.name.trim() !== "Imported Deck") {
    return deck.name.trim();
  }
  return generateDeckName(deck);
}

export function DeckExportPanel({ deck }: Props) {
  const [copied, setCopied] = useState<string | null>(null);
  const [deckName, setDeckName] = useState(() => autoName(deck));

  // Re-sync when the deck prop changes (e.g. after a new generation)
  useEffect(() => { setDeckName(autoName(deck)); }, [deck]);

  const copy = async (label: string, text: string) => {
    await navigator.clipboard.writeText(text);
    setCopied(label);
    setTimeout(() => setCopied(null), 2000);
  };

  const download = (filename: string, content: string, mime = "text/plain") => {
    const blob = new Blob([content], { type: mime });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  // Use the (possibly user-edited) local name for filenames
  const safeName = (deckName || "deck").replace(/[^a-z0-9]/gi, "_").toLowerCase();
  // Provide a named copy of the deck for export functions
  const namedDeck: ExportDeck = { ...deck, name: deckName || "Deck" };

  return (
    <div className="rounded-xl border border-line bg-abyss p-5 text-ink space-y-3">
      <h2 className="text-lg font-semibold">Export Deck</h2>

      {/* Editable deck name */}
      <div>
        <label className="mb-1 block text-xs font-medium text-ink-muted">Deck name</label>
        <input
          type="text"
          value={deckName}
          onChange={(e) => setDeckName(e.target.value)}
          placeholder="My Deck"
          className="w-full rounded-md border border-line-strong bg-surface-1 px-2 py-1.5 text-xs text-ink placeholder:text-ink-subtle focus:border-gold focus:outline-none"
        />
        <p className="mt-0.5 text-[11px] text-ink-subtle">Used as the filename for downloads.</p>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <button onClick={() => download(`${safeName}.txt`, exportMTGO(namedDeck))}
          className="rounded-lg bg-surface-2 px-3 py-2 text-sm hover:bg-surface-3 text-left">
          <span className="block font-medium">MTGO Text</span>
          <span className="text-xs text-ink-subtle">.txt download</span>
        </button>

        <button onClick={() => copy("arena", exportArena(namedDeck))}
          className="rounded-lg bg-surface-2 px-3 py-2 text-sm hover:bg-surface-3 text-left">
          <span className="block font-medium">{copied === "arena" ? "Copied!" : "Arena Format"}</span>
          <span className="text-xs text-ink-subtle">Copy to clipboard</span>
        </button>

        <button onClick={() => download(`${safeName}.json`, exportJSON(namedDeck), "application/json")}
          className="rounded-lg bg-surface-2 px-3 py-2 text-sm hover:bg-surface-3 text-left">
          <span className="block font-medium">JSON Export</span>
          <span className="text-xs text-ink-subtle">.json download</span>
        </button>

        <button onClick={() => download(`${safeName}.csv`, exportCSV(namedDeck), "text/csv")}
          className="rounded-lg bg-surface-2 px-3 py-2 text-sm hover:bg-surface-3 text-left">
          <span className="block font-medium">CSV Export</span>
          <span className="text-xs text-ink-subtle">.csv download</span>
        </button>

        <button onClick={() => copy("link", exportShareableLink(namedDeck))}
          className="col-span-2 rounded-lg bg-flame-deep/50 border border-flame-deep px-3 py-2 text-sm hover:bg-gold/50 text-left">
          <span className="block font-medium">{copied === "link" ? "Link copied!" : "Share Link"}</span>
          <span className="text-xs text-flame">Base64-encoded URL, no server needed</span>
        </button>
      </div>
    </div>
  );
}
