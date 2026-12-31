import { useState, useMemo, useEffect } from "react";
import { useDeckStore } from "../store/deckStore";
import { compareDecks } from "../lib/deckCompare";
import { loadCompareDeck } from "../lib/compareSource";
import { getGauntletSnapshot } from "../lib/engine/gauntletField";
import type { SimpleEntry, DeckCompareResult } from "../lib/deckCompare";
import type { DeckEntry } from "../lib/legality";

// ── helpers ──────────────────────────────────────────────────────────────

function deckEntriesToSimple(entries: DeckEntry[]): SimpleEntry[] {
  return entries
    .filter(e => e.board === "main")
    .map(e => ({
      name:     e.card.name,
      quantity: e.quantity,
      cmc:      e.card.cmc,
      typeLine: e.card.typeLine,
      setCode:  e.card.setCode?.toLowerCase(),
      enriched: true, // Deck A always comes from the local DB
    }));
}

const BAR_COLORS = { a: "bg-gold", b: "bg-rose" };

function BarRow({ label, valA, valB, max }: { label: string; valA: number; valB: number; max: number }) {
  const pA = max > 0 ? (valA / max) * 100 : 0;
  const pB = max > 0 ? (valB / max) * 100 : 0;
  return (
    <div className="grid grid-cols-[1fr_6rem_6rem] items-center gap-2 text-xs">
      <span className="truncate text-ink-muted">{label}</span>
      <div className="flex h-4 items-center gap-1">
        <div className="h-full rounded-sm bg-gold/20 w-full relative">
          <div className={`h-full rounded-sm ${BAR_COLORS.a} absolute left-0`} style={{ width: `${pA}%` }} />
        </div>
        <span className="w-5 text-right text-ink">{valA}</span>
      </div>
      <div className="flex h-4 items-center gap-1">
        <div className="h-full rounded-sm bg-rose/20 w-full relative">
          <div className={`h-full rounded-sm ${BAR_COLORS.b} absolute left-0`} style={{ width: `${pB}%` }} />
        </div>
        <span className="w-5 text-right text-ink">{valB}</span>
      </div>
    </div>
  );
}

// ── main component ───────────────────────────────────────────────────────────

export function DeckComparePanel() {
  const entries    = useDeckStore(s => s.entries);
  const deckNameA  = useDeckStore(s => s.deckName);

  const savedDecks    = useDeckStore(s => s.savedDecks);
  const activeDeckId  = useDeckStore(s => s.activeDeckId);
  const loadSavedDecks = useDeckStore(s => s.loadSavedDecks);

  /** "", "paste", "saved:<id>" or "bo1:<id>" / "bo3:<id>". */
  const [source, setSource]       = useState("");
  const [rawB, setRawB]           = useState("");
  const [error, setError]         = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<"overlap" | "curve" | "types">("overlap");

  const [deckBEnriched, setDeckBEnriched] = useState<SimpleEntry[]>([]);
  const [enriching, setEnriching]         = useState(false);

  const deckA: SimpleEntry[] = useMemo(() => deckEntriesToSimple(entries), [entries]);

  useEffect(() => { void loadSavedDecks().catch(() => { /* the other choices still work */ }); }, [loadSavedDecks]);

  const otherSaved = savedDecks.filter(d => d.id !== activeDeckId);
  const metaGroups = useMemo(() => (["bo1", "bo3"] as const).map(mode => ({
    mode,
    label: mode === "bo1" ? "Meta decks, Best of 1" : "Meta decks, Best of 3",
    decks: getGauntletSnapshot(mode).archetypes,
  })), []);
  const nameB = source === "paste" ? "Pasted deck"
    : otherSaved.find(d => source === `saved:${d.id}`)?.name
      ?? metaGroups.flatMap(g => g.decks.map(d => ({ key: `${g.mode}:${d.id}`, name: d.name }))).find(d => d.key === source)?.name
      ?? "Other deck";

  useEffect(() => {
    setDeckBEnriched([]);
    setError(null);
    if (!source || (source === "paste" && !rawB.trim())) { setEnriching(false); return; }
    let cancelled = false;
    setEnriching(true);
    loadCompareDeck(source, rawB)
      .then(deck => { if (!cancelled) setDeckBEnriched(deck); })
      .catch((e: unknown) => { if (!cancelled) setError(e instanceof Error ? e.message : "Could not load that deck."); })
      .finally(() => { if (!cancelled) setEnriching(false); });
    return () => { cancelled = true; };
  }, [source, rawB]);

  const result: DeckCompareResult | null = useMemo(() => {
    if (deckA.length === 0 || deckBEnriched.length === 0) return null;
    return compareDecks(deckA, deckBEnriched);
  }, [deckA, deckBEnriched]);

  const curvMax = result
    ? Math.max(...result.curve.map(c => Math.max(c.countA, c.countB)), 1)
    : 1;
  const typeMax = result
    ? Math.max(...result.types.map(t => Math.max(t.countA, t.countB)), 1)
    : 1;

  const parsedCount = deckBEnriched.reduce((s, e) => s + e.quantity, 0);

  return (
    <div className="flex h-full flex-col gap-4 p-4 overflow-y-auto">
      {/* Legend */}
      <div className="flex items-center gap-4 text-xs">
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-2.5 w-2.5 rounded-sm bg-gold" />
          <span className="text-ink">{deckNameA || "Deck A"} (current)</span>
        </span>
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-2.5 w-2.5 rounded-sm bg-rose" />
          <span className="text-ink">{nameB}</span>
        </span>
      </div>

      {/* Deck to compare with */}
      <div className="flex flex-col gap-2 rounded-lg border border-line bg-surface-1 p-3">
        <label htmlFor="compare-source" className="text-sm font-medium text-ink">Compare with</label>
        <select id="compare-source" value={source} onChange={e => setSource(e.target.value)} className="field w-full">
          <option value="">Choose a deck…</option>
          {otherSaved.length > 0 && (
            <optgroup label="Your saved decks">
              {otherSaved.map(d => <option key={d.id} value={`saved:${d.id}`}>{d.name}</option>)}
            </optgroup>
          )}
          {metaGroups.map(g => (
            <optgroup key={g.mode} label={g.label}>
              {g.decks.map(d => <option key={d.id} value={`${g.mode}:${d.id}`}>{d.name}</option>)}
            </optgroup>
          ))}
          <option value="paste">Paste a decklist…</option>
        </select>
        {source === "paste" && (
          <textarea
            aria-label="Decklist to compare"
            value={rawB}
            onChange={e => setRawB(e.target.value)}
            rows={7}
            placeholder={`4 Lightning Bolt\n3 Mountain\n...`}
            className="field w-full resize-y font-mono text-xs"
          />
        )}
        <p className="text-sm text-ink-subtle" role="status">
          {enriching ? "Looking up cards…" : parsedCount > 0 ? `${parsedCount} mainboard cards. Sideboards are not compared.` : ""}
        </p>
        {error && <p className="text-sm text-danger-ink" role="alert">{error}</p>}
      </div>

      {/* Unenriched warning banner */}
      {result && result.unenrichedB.length > 0 && (
        <div className="flex gap-2 rounded-lg border border-ember bg-ember/15 px-3 py-2">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
            className="h-4 w-4 shrink-0 mt-0.5 text-ember-ink">
            <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
            <line x1="12" y1="9" x2="12" y2="13" />
            <line x1="12" y1="17" x2="12.01" y2="17" />
          </svg>
          <div className="min-w-0">
            <p className="text-xs font-medium text-ember-ink">
              {result.unenrichedB.length} card{result.unenrichedB.length !== 1 ? "s" : ""} not found in your local database
            </p>
            <p className="text-sm text-ember-ink mt-0.5">
              Mana curve and card type charts may be inaccurate for:
            </p>
            <p className="text-sm text-ember-ink/80 mt-0.5 break-words">
              {result.unenrichedB.join(" · ")}
            </p>
            <p className="text-sm text-ember-ink mt-1">
              Update your card data in Settings to include these cards.
            </p>
          </div>
        </div>
      )}

      {/* No data state */}
      {!result && (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 text-ink-subtle">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="h-10 w-10">
            <rect x="2" y="3" width="9" height="14" rx="1" />
            <rect x="13" y="3" width="9" height="14" rx="1" />
            <path d="M6 21h12" strokeLinecap="round" />
          </svg>
          <p className="text-sm">
            {deckA.length === 0
              ? "Open or build a deck first, then compare it here"
              : source === "paste" ? "Paste a decklist above to compare" : "Choose a deck above to compare"}
          </p>
        </div>
      )}

      {/* Results */}
      {result && (
        <>
          <div className="grid grid-cols-3 gap-2">
            <div className="rounded-lg border border-line bg-surface-1 px-3 py-2 text-center">
              <p className="text-lg font-semibold text-flame">{result.overlapPct}%</p>
              <p className="text-xs text-ink-subtle">Overlap</p>
            </div>
            <div className="rounded-lg border border-line bg-surface-1 px-3 py-2 text-center">
              <p className="text-lg font-semibold text-ink">{result.onlyInA.length}</p>
              <p className="text-xs text-ink-subtle">Only in yours</p>
            </div>
            <div className="rounded-lg border border-line bg-surface-1 px-3 py-2 text-center">
              <p className="text-lg font-semibold text-ink">{result.onlyInB.length}</p>
              <p className="text-xs text-ink-subtle">Only in theirs</p>
            </div>
          </div>

          <div className="flex gap-1">
            {(["overlap", "curve", "types"] as const).map(tab => (
              <button
                key={tab}
                type="button"
                aria-pressed={activeTab === tab}
                onClick={() => setActiveTab(tab)}
                className={`min-h-[36px] rounded-full px-3 text-xs font-medium capitalize transition-colors ${
                  activeTab === tab
                    ? "bg-gold text-on-accent"
                    : "bg-surface-2 text-ink-muted hover:bg-surface-3"
                }`}
              >
                {tab === "overlap" ? "Cards" : tab === "curve" ? "Mana curve" : "Card types"}
              </button>
            ))}
          </div>

          {activeTab === "overlap" && (
            <div className="space-y-3">
              {result.shared.length > 0 && (
                <section>
                  <h3 className="mb-1.5 text-xs font-semibold text-ink-muted uppercase tracking-wider">Shared ({result.shared.length})</h3>
                  <div className="space-y-1">
                    {result.shared.map(c => (
                      <div key={c.name} className="flex items-center justify-between rounded border border-line bg-surface-1 px-2 py-1">
                        <span className="text-xs text-ink">{c.name}</span>
                        <span className="text-xs text-ink-subtle">
                          <span className="text-flame">{c.quantityA}</span>
                          {" / "}
                          <span className="text-rose">{c.quantityB}</span>
                        </span>
                      </div>
                    ))}
                  </div>
                </section>
              )}
              <div className="grid grid-cols-2 gap-3">
                {result.onlyInA.length > 0 && (
                  <section>
                    <h3 className="mb-1.5 text-xs font-semibold text-flame uppercase tracking-wider">Only in yours ({result.onlyInA.length})</h3>
                    <div className="space-y-1">
                      {result.onlyInA.map(e => (
                        <div key={e.name} className="flex justify-between rounded border border-line bg-surface-1 px-2 py-1">
                          <span className="min-w-0 break-words text-xs text-ink">{e.name}</span>
                          <span className="ml-2 shrink-0 text-xs text-ink-subtle">{e.quantity}</span>
                        </div>
                      ))}
                    </div>
                  </section>
                )}
                {result.onlyInB.length > 0 && (
                  <section>
                    <h3 className="mb-1.5 text-xs font-semibold text-rose uppercase tracking-wider">Only in theirs ({result.onlyInB.length})</h3>
                    <div className="space-y-1">
                      {result.onlyInB.map(e => (
                        <div key={e.name} className="flex justify-between rounded border border-line bg-surface-1 px-2 py-1">
                          <span className="min-w-0 break-words text-xs text-ink">{e.name}</span>
                          <span className="ml-2 shrink-0 text-xs text-ink-subtle">{e.quantity}</span>
                        </div>
                      ))}
                    </div>
                  </section>
                )}
              </div>
            </div>
          )}

          {activeTab === "curve" && (
            <div className="space-y-2">
              <div className="grid grid-cols-[1fr_6rem_6rem] gap-2 text-xs font-medium text-ink-subtle uppercase tracking-wider">
                <span>Mana value</span><span>Yours</span><span>Theirs</span>
              </div>
              {result.curve.map(c => (
                <BarRow key={c.cmc} label={c.cmc === 6 ? "6+" : String(c.cmc)}
                  valA={c.countA} valB={c.countB} max={curvMax} />
              ))}
              {result.unenrichedB.length > 0 && (
                <p className="text-sm text-ember-ink mt-2">
                  Curve data incomplete — {result.unenrichedB.length} card{result.unenrichedB.length !== 1 ? "s" : ""} in the other deck not found
                </p>
              )}
            </div>
          )}

          {activeTab === "types" && (
            <div className="space-y-2">
              <div className="grid grid-cols-[1fr_6rem_6rem] gap-2 text-xs font-medium text-ink-subtle uppercase tracking-wider">
                <span>Type</span><span>Yours</span><span>Theirs</span>
              </div>
              {result.types.map(t => (
                <BarRow key={t.type} label={t.type}
                  valA={t.countA} valB={t.countB} max={typeMax} />
              ))}
              {result.unenrichedB.length > 0 && (
                <p className="text-sm text-ember-ink mt-2">
                  Type data incomplete — {result.unenrichedB.length} card{result.unenrichedB.length !== 1 ? "s" : ""} in the other deck counted as “Other”
                </p>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
