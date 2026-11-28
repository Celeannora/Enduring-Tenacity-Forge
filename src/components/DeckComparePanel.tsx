import { useState, useMemo, useEffect } from "react";
import { useDeckStore } from "../store/deckStore";
import { compareDecks, parsePlainDecklist } from "../lib/deckCompare";
import { db } from "../lib/db";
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

/**
 * Look up each Deck B entry by name in Dexie and fill in cmc / typeLine.
 * Marks enriched:true for hits, leaves enriched:false for misses so
 * compareDecks can surface the unenrichedB list.
 */
async function enrichFromDB(entries: SimpleEntry[]): Promise<SimpleEntry[]> {
  if (entries.length === 0) return entries;
  const names   = entries.map(e => e.name);
  const records  = await db.cards.where("name").anyOf(names).toArray();
  // Keep only one record per name (any printing gives correct cmc/typeLine)
  const byName   = new Map<string, typeof records[number]>();
  for (const r of records) {
    if (!byName.has(r.name.toLowerCase())) byName.set(r.name.toLowerCase(), r);
  }
  return entries.map(e => {
    const rec = byName.get(e.name.toLowerCase());
    if (!rec) return e; // enriched stays false — card not in local DB
    return {
      ...e,
      cmc:      rec.cmc,
      typeLine: rec.typeLine,
      setCode:  rec.setCode?.toLowerCase(),
      enriched: true,
    };
  });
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

  const [rawB, setRawB]           = useState("");
  const [nameB, setNameB]         = useState("Deck B");
  const [activeTab, setActiveTab] = useState<"overlap" | "curve" | "types">("overlap");

  const [deckBEnriched, setDeckBEnriched] = useState<SimpleEntry[]>([]);
  const [enriching, setEnriching]         = useState(false);

  const deckA: SimpleEntry[] = useMemo(() => deckEntriesToSimple(entries), [entries]);

  useEffect(() => {
    const parsed = parsePlainDecklist(rawB);
    if (parsed.length === 0) { setDeckBEnriched([]); return; }
    let cancelled = false;
    setEnriching(true);
    enrichFromDB(parsed).then(enriched => {
      if (!cancelled) { setDeckBEnriched(enriched); setEnriching(false); }
    });
    return () => { cancelled = true; };
  }, [rawB]);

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

      {/* Deck B input */}
      <div className="flex flex-col gap-2 rounded-lg border border-line bg-surface-1 p-3">
        <div className="flex items-center gap-2">
          <label className="text-xs font-medium text-ink-muted">Deck B name</label>
          <input
            value={nameB}
            onChange={e => setNameB(e.target.value)}
            className="flex-1 rounded border border-line-strong bg-transparent px-2 py-0.5 text-xs text-ink focus:outline-none focus:border-gold"
          />
        </div>
        <label className="text-xs text-ink-subtle">
          Paste a decklist (one card per line, e.g. &ldquo;4 Lightning Bolt&rdquo;):
        </label>
        <textarea
          value={rawB}
          onChange={e => setRawB(e.target.value)}
          rows={7}
          placeholder={`4 Lightning Bolt\n3 Mountain\n...`}
          className="w-full resize-none rounded border border-line-strong bg-abyss px-2 py-1.5 font-mono text-xs text-ink focus:outline-none focus:border-gold"
        />
        {parsedCount > 0 && (
          <p className="text-xs text-ink-subtle">
            {parsedCount} cards parsed
            {enriching
              ? " — looking up…"
              : result && result.unenrichedB.length > 0
                ? ` — ${result.unenrichedB.length} not in local DB`
                : " — enriched from DB"}
          </p>
        )}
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
            <p className="text-xs text-ember-ink mt-0.5">
              Mana curve and card type charts may be inaccurate for:
            </p>
            <p className="text-xs text-ember-ink/80 mt-0.5 break-words">
              {result.unenrichedB.join(" · ")}
            </p>
            <p className="text-xs text-ember-ink mt-1">
              Re-import your card database to include these cards.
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
          <p className="text-xs">
            {deckA.length === 0
              ? "Build a deck in the Deck Builder first"
              : "Paste a second decklist above to compare"}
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
              <p className="text-xs text-ink-subtle">Only in A</p>
            </div>
            <div className="rounded-lg border border-line bg-surface-1 px-3 py-2 text-center">
              <p className="text-lg font-semibold text-ink">{result.onlyInB.length}</p>
              <p className="text-xs text-ink-subtle">Only in B</p>
            </div>
          </div>

          <div className="flex gap-1">
            {(["overlap", "curve", "types"] as const).map(tab => (
              <button
                key={tab}
                onClick={() => setActiveTab(tab)}
                className={`rounded-full px-3 py-0.5 text-xs font-medium capitalize transition-colors ${
                  activeTab === tab
                    ? "bg-gold text-on-accent"
                    : "bg-surface-2 text-ink-muted hover:bg-surface-3"
                }`}
              >
                {tab === "overlap" ? "Card Overlap" : tab === "curve" ? "Mana Curve" : "Card Types"}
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
                    <h3 className="mb-1.5 text-xs font-semibold text-flame uppercase tracking-wider">Only A ({result.onlyInA.length})</h3>
                    <div className="space-y-1">
                      {result.onlyInA.map(e => (
                        <div key={e.name} className="flex justify-between rounded border border-line bg-surface-1 px-2 py-1">
                          <span className="truncate text-xs text-ink">{e.name}</span>
                          <span className="ml-2 shrink-0 text-xs text-ink-subtle">{e.quantity}</span>
                        </div>
                      ))}
                    </div>
                  </section>
                )}
                {result.onlyInB.length > 0 && (
                  <section>
                    <h3 className="mb-1.5 text-xs font-semibold text-rose uppercase tracking-wider">Only B ({result.onlyInB.length})</h3>
                    <div className="space-y-1">
                      {result.onlyInB.map(e => (
                        <div key={e.name} className="flex justify-between rounded border border-line bg-surface-1 px-2 py-1">
                          <span className="truncate text-xs text-ink">{e.name}</span>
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
                <span>CMC</span><span>A</span><span>B</span>
              </div>
              {result.curve.map(c => (
                <BarRow key={c.cmc} label={c.cmc === 6 ? "6+" : String(c.cmc)}
                  valA={c.countA} valB={c.countB} max={curvMax} />
              ))}
              {result.unenrichedB.length > 0 && (
                <p className="text-xs text-ember-ink mt-2">
                  Curve data incomplete — {result.unenrichedB.length} Deck B card{result.unenrichedB.length !== 1 ? "s" : ""} missing from DB
                </p>
              )}
            </div>
          )}

          {activeTab === "types" && (
            <div className="space-y-2">
              <div className="grid grid-cols-[1fr_6rem_6rem] gap-2 text-xs font-medium text-ink-subtle uppercase tracking-wider">
                <span>Type</span><span>A</span><span>B</span>
              </div>
              {result.types.map(t => (
                <BarRow key={t.type} label={t.type}
                  valA={t.countA} valB={t.countB} max={typeMax} />
              ))}
              {result.unenrichedB.length > 0 && (
                <p className="text-xs text-ember-ink mt-2">
                  Type data incomplete — {result.unenrichedB.length} Deck B card{result.unenrichedB.length !== 1 ? "s" : ""} bucketed as “Other / CMC 0”
                </p>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
