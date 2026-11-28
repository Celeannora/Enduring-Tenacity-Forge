import { useState } from "react";
import { parseDeckJSON, parseDecklistText, resolveDeckEntries } from "../lib/deckParser";
import { importFromMTGGoldfish, importFromMoxfield } from "../lib/deckImportSources";
import type { DeckImportResult } from "../lib/deckParser";
import { appLog } from "../lib/appLog";

interface Props {
  onImported: (result: DeckImportResult) => void;
}

type ImportTab = "text" | "url" | "json";

function logImport(res: DeckImportResult) {
  const n = res.resolved.reduce((sum, r) => sum + r.quantity, 0);
  if (res.unmatched.length) appLog.warn("deck", `Imported ${n} cards; ${res.unmatched.length} line${res.unmatched.length === 1 ? "" : "s"} did not match a card.`, res.unmatched.slice(0, 20).join(", "));
  else appLog.success("deck", `Imported ${n} cards.`);
}

export function DeckImportPanel({ onImported }: Props) {
  const [tab, setTab] = useState<ImportTab>("text");
  const [value, setValue] = useState("");
  const [result, setResult] = useState<DeckImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const handleText = async () => {
    setError(null); setLoading(true);
    try {
      const parsed = parseDecklistText(value);
      const res = await resolveDeckEntries([...parsed.mainboard, ...parsed.sideboard]);
      setResult(res);
      logImport(res);
      onImported(res);
    } catch (e) { setError((e as Error).message); appLog.error("deck", "Deck import failed.", e); }
    finally { setLoading(false); }
  };

  const handleURL = async () => {
    setError(null); setLoading(true);
    try {
      let res: DeckImportResult;
      if (value.includes("mtggoldfish")) res = await importFromMTGGoldfish(value);
      else if (value.includes("moxfield")) res = await importFromMoxfield(value);
      else throw new Error("Unsupported URL. Use MTGGoldfish or Moxfield.");
      setResult(res);
      logImport(res);
      onImported(res);
    } catch (e) { setError((e as Error).message); appLog.error("deck", "Deck import failed.", e); }
    finally { setLoading(false); }
  };

  const handleJSON = async () => {
    setError(null); setLoading(true);
    try {
      const allEntries = parseDeckJSON(value);
      const res = await resolveDeckEntries(allEntries);
      setResult(res);
      logImport(res);
      onImported(res);
    } catch (e) { setError((e as Error).message); appLog.error("deck", "Deck import failed.", e); }
    finally { setLoading(false); }
  };

  const handleImport = () => {
    if (tab === "text") handleText();
    else if (tab === "url") handleURL();
    else handleJSON();
  };

  const tabs: ImportTab[] = ["text", "url", "json"];

  return (
    <div className="rounded-xl border border-line bg-abyss p-5 text-ink space-y-4">
      <div>
        <h2 className="text-lg font-semibold">Import a deck list</h2>
        <p className="mt-1 text-sm text-ink-muted">
          {tab === "text"
            ? <>In Arena, open the deck and choose Export; then paste it here. Any list with one card per line (like &ldquo;4 Lightning Bolt&rdquo;) works.</>
            : tab === "url"
            ? "Paste a link to a deck on MTGGoldfish or Moxfield."
            : "Paste a deck exported from this app as JSON."}
        </p>
      </div>

      <div className="flex gap-2">
        {tabs.map((t) => (
          <button key={t} onClick={() => setTab(t)}
            className={`rounded-md px-3 py-1 text-sm font-medium transition-colors ${
              tab === t ? "bg-gold text-on-accent" : "bg-surface-2 text-ink hover:bg-surface-3"
            }`}>
            {t === "text" ? "Paste a list" : t === "url" ? "From a link" : "JSON"}
          </button>
        ))}
      </div>

      <textarea
        className="w-full h-40 rounded-lg bg-surface-1 p-3 text-sm font-mono text-ink placeholder-ink-subtle focus:outline-none focus:ring-1 focus:ring-gold"
        placeholder={
          tab === "text" ? "Example:\n4 Lightning Bolt\n4 Monastery Swiftspear\n\nSideboard\n3 Rending Volley" :
          tab === "url" ? "https://www.mtggoldfish.com/deck/123456" :
          '{"mainboard":[{"quantity":4,"name":"Lightning Bolt"}]}'
        }
        aria-label={tab === "text" ? "Deck list" : tab === "url" ? "Deck link" : "Deck JSON"}
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />

      <button onClick={handleImport} disabled={loading || !value.trim()}
        className="rounded-lg bg-gold text-on-accent px-4 py-2 text-sm font-medium hover:bg-gold-light disabled:opacity-40">
        {loading ? "Importing…" : "Import deck"}
      </button>

      {error && <p className="text-sm text-danger-ink">{error}</p>}

      {result && (
        <div className="space-y-2">
          <p className="text-sm text-flame-light">
            Resolved {result.resolved.length} card entries.
          </p>
          {result.unmatched.length > 0 && (
            <div className="rounded-lg border border-ember bg-ember/15 p-3">
              <p className="text-xs font-semibold text-ember-ink mb-1">Unmatched ({result.unmatched.length})</p>
              <ul className="text-xs text-ember-ink space-y-0.5">
                {result.unmatched.map((u, i) => <li key={i}>{u}</li>)}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
