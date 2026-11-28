import { useCallback, useEffect, useId, useRef, useState } from "react";
import { searchCards, type CardFilters, type SortField } from "../lib/search";
import type { CardRecord, ManaColor } from "../lib/types";
import { useDeckStore } from "../store/deckStore";
import { computeSynergyScoreV2 } from "../lib/generator/synergyModel";
import { cardSynergyTags, quickSynergyView } from "../lib/analysis/reasoningView";
import { recommendSynergyCards, type SynergyCandidate } from "../lib/analysis/synergyRecommender";
import { CONSTRUCTED_FORMATS, type ConstructedFormat } from "../lib/formats";
import { ManaPip } from "./ui/brand";

// How many real synergistic cards to surface in the inline quick-check panel.
const QUICK_SYNERGY_LIMIT = 8;
// App-wide default format for synergy filtering (matches SynergyPreAnalysisPanel).
const DEFAULT_SYNERGY_FORMAT: ConstructedFormat = "standard";

const COLORS = ["W", "U", "B", "R", "G"];
const COLOR_LABEL: Record<string, string> = {
  W: "White", U: "Blue", B: "Black", R: "Red", G: "Green",
};
const RARITIES = ["common", "uncommon", "rare", "mythic"];

function ColorBadge({ colors }: { colors: string[] }) {
  if (!colors.length) return <span className="text-ink-subtle text-xs">Colorless</span>;
  return (
    <span className="flex gap-0.5 text-xs" aria-label={colors.map(c => COLOR_LABEL[c] ?? c).join(", ")}>
      {colors.map((c) => (
        <ManaPip key={c} color={c as ManaColor} size={14} />
      ))}
    </span>
  );
}

export function CardRow({
  card,
  deckCards,
  onAdd,
  onCardClick,
}: {
  card: CardRecord;
  deckCards: CardRecord[];
  onAdd: (card: CardRecord) => void;
  onCardClick?: (card: CardRecord) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [synergyOpen, setSynergyOpen] = useState(false);
  const panelId = useId();
  const synergyPanelId = useId();
  // Synergy: 0–30 (keyword overlap with deck fingerprint). null when deck is empty.
  const synergy = deckCards.length > 0
    ? computeSynergyScoreV2(card, deckCards.map(c => ({ card: c, quantity: 1, board: "main" as const })))
    : null;
  // Richer breakdown for the inline quick-check. Against a populated deck we show
  // partner synergy; with an empty deck we fall back to the card's own axis tags.
  const synergyDetail = synergyOpen && deckCards.length > 0
    ? quickSynergyView(card, deckCards)
    : null;
  const cardTags = synergyOpen && deckCards.length === 0
    ? cardSynergyTags(card)
    : null;
  const colors = JSON.parse(card.colorIdentityJson) as string[];

  // Real, named-card synergy suggestions for THIS card — the same engine the
  // Synergy tab uses, seeded with just this card. Deck-independent: it answers
  // "what other cards in the database synergize with this one?" regardless of
  // what's currently in the deck. Fetched lazily when the panel opens and cached
  // per card so reopening doesn't refetch.
  const [recs, setRecs] = useState<SynergyCandidate[] | null>(null);
  const [recsLoading, setRecsLoading] = useState(false);
  const [recsError, setRecsError] = useState<string | null>(null);
  // Legality format the recommendations are filtered to. Local per-panel state —
  // there is no shared/global format concept in the store — defaulting to the
  // app-wide default of "standard" so the quick-check never suggests cards that
  // are illegal in the format the user is building for.
  const [synergyFormat, setSynergyFormat] = useState<ConstructedFormat>(DEFAULT_SYNERGY_FORMAT);
  // Cache key includes the format so switching formats re-runs instead of showing
  // stale results filtered for a different format.
  const fetchedForRef = useRef<string | null>(null);

  useEffect(() => {
    if (!synergyOpen) return;
    const key = `${card.oracleId}::${synergyFormat}`;
    if (fetchedForRef.current === key) return; // already loaded for this card + format
    fetchedForRef.current = key;
    let cancelled = false;
    setRecsLoading(true);
    setRecsError(null);
    recommendSynergyCards([card], { limit: QUICK_SYNERGY_LIMIT, legalityFormat: synergyFormat })
      .then((rec) => { if (!cancelled) setRecs(rec.candidates); })
      .catch((e) => {
        if (!cancelled) {
          setRecsError(e instanceof Error ? e.message : String(e));
          fetchedForRef.current = null; // allow a retry when the panel is reopened
        }
      })
      .finally(() => { if (!cancelled) setRecsLoading(false); });
    return () => { cancelled = true; };
  }, [synergyOpen, card, synergyFormat]);

  return (
    <div className="flex flex-col gap-1 rounded-lg border border-line bg-surface-1 p-2 hover:border-line-strong">
      <div className="flex items-center gap-3">
        <button
          onClick={() => {
            if (onCardClick) onCardClick(card);
            else setExpanded((v) => !v);
          }}
          className="flex min-w-0 flex-1 items-center gap-3 text-left"
          aria-expanded={onCardClick ? undefined : expanded}
          aria-controls={onCardClick ? undefined : panelId}
        >
          {card.imageNormal ? (
            <img src={card.imageNormal} alt="" loading="lazy" className="h-11 w-14 shrink-0 rounded object-cover object-[50%_22%]" />
          ) : <span className="h-11 w-14 shrink-0 rounded bg-surface-2" aria-hidden="true" />}
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-2">
              <span className="truncate text-[15px] font-medium text-ink">{card.name}</span>
              <ColorBadge colors={colors} />
            </span>
            <span className="mt-0.5 block truncate text-xs text-ink-muted">
              {card.typeLine}{card.cmc > 0 && <> · MV {card.cmc}</>}
            </span>
            {synergy !== null && synergy > 0 && (
              <span className={`mt-0.5 block text-xs ${synergy >= 20 ? "text-ember-ink" : synergy >= 10 ? "text-flame-light" : "text-ink-subtle"}`}
                aria-label={`Synergy with your deck: ${synergy} out of 30`}>
                {synergy >= 20 ? "Strong" : synergy >= 10 ? "Good" : "Some"} synergy with your deck ({synergy}/30)
              </span>
            )}
          </span>
        </button>
        <button
          onClick={() => setSynergyOpen((v) => !v)}
          className={`shrink-0 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors ${
            synergyOpen
              ? "bg-flame-deep/40 text-flame-light"
              : "bg-surface-2 text-ink-muted hover:bg-surface-3 hover:text-ink"
          }`}
          aria-expanded={synergyOpen}
          aria-controls={synergyPanelId}
          aria-label={`${synergyOpen ? "Hide" : "Show"} synergy details for ${card.name}`}
          title="Check card synergy"
        >
          Why
        </button>
        <button
          onClick={() => onAdd(card)}
          className="shrink-0 rounded-md bg-gold px-3 py-1.5 text-sm font-semibold text-on-accent hover:bg-gold-light"
          aria-label={`Add ${card.name} to deck`}
        >
          <span aria-hidden="true">+ Add</span>
        </button>
      </div>

      {expanded && !onCardClick && (
        <div id={panelId} className="mt-1 border-t border-line pt-2 text-xs">
          {card.imageNormal && (
            <img
              src={card.imageNormal}
              alt={card.name}
              width={146}
              height={204}
              loading="lazy"
              className="mb-2 rounded-md"
            />
          )}
          <p className="whitespace-pre-wrap text-ink-muted">{card.oracleText}</p>
          {card.priceUsd !== null && card.priceUsd !== undefined && (
            <p className="mt-1 text-ink-subtle">${card.priceUsd.toFixed(2)}</p>
          )}
        </div>
      )}

      {synergyOpen && (
        <div id={synergyPanelId} className="mt-1 border-t border-line pt-2 text-xs">
          {/* PRIMARY: real synergistic cards from the database, seeded with this card. */}
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <span className="font-medium text-ink">Synergistic cards</span>
            <label className="flex items-center gap-1 text-[10px] text-ink-subtle">
              <span className="sr-only sm:not-sr-only">Format</span>
              <select
                value={synergyFormat}
                onChange={(e) => setSynergyFormat(e.target.value as ConstructedFormat)}
                aria-label={`Synergy format filter for ${card.name}`}
                className="rounded border border-line-strong bg-surface-1 px-1.5 py-0.5 text-[10px] text-ink"
              >
                {CONSTRUCTED_FORMATS.map((f) => (
                  <option key={f.id} value={f.id}>{f.label}</option>
                ))}
              </select>
            </label>
          </div>
          {recsLoading && (
            <p className="text-[11px] text-ink-subtle" aria-live="polite">Finding synergistic cards…</p>
          )}
          {recsError && (
            <p className="text-[11px] text-danger-ink">Couldn’t load synergy suggestions: {recsError}</p>
          )}
          {!recsLoading && !recsError && recs && recs.length === 0 && (
            <p className="text-[11px] text-ink-subtle">No synergistic cards found in the database for {card.name}.</p>
          )}
          {!recsLoading && recs && recs.length > 0 && (
            <ul className="space-y-1">
              {recs.map((cand) => (
                <li
                  key={cand.card.oracleId}
                  className="flex items-start justify-between gap-2 rounded border border-line bg-surface-1/60 px-2 py-1"
                >
                  <button
                    onClick={() => onCardClick?.(cand.card)}
                    className="min-w-0 flex-1 text-left"
                    title={onCardClick ? `View ${cand.card.name}` : undefined}
                  >
                    <span className="flex items-center gap-1.5">
                      <span className="truncate text-[11px] font-medium text-ink">{cand.card.name}</span>
                      <span className="shrink-0 font-mono text-[10px] text-ink-subtle" title="Synergy score">
                        {cand.score.toFixed(1)}
                      </span>
                    </span>
                    {cand.reasons[0] && (
                      <span className="mt-0.5 block text-[10px] leading-snug text-ink-subtle">{cand.reasons[0]}</span>
                    )}
                  </button>
                  <button
                    onClick={() => onAdd(cand.card)}
                    className="shrink-0 rounded bg-gold px-1.5 py-0.5 text-[11px] font-medium text-on-accent hover:bg-gold-light"
                    aria-label={`Add ${cand.card.name} to deck`}
                  >
                    <span aria-hidden="true">+</span>
                  </button>
                </li>
              ))}
            </ul>
          )}

          {/* SECONDARY: how this card relates to the current deck (supplementary). */}
          <div className="mt-2 border-t border-line/60 pt-2">
          {synergyDetail ? (
            <>
              <div className="mb-1.5 flex items-center gap-2">
                <span className="font-medium text-ink">Synergy with deck</span>
                <span className="text-ink-subtle">score {synergyDetail.score}/30</span>
              </div>

              {synergyDetail.sharedAxes.length > 0 ? (
                <div className="mb-1.5 flex flex-wrap items-center gap-1">
                  <span className="text-ink-subtle">Shared axes:</span>
                  {synergyDetail.sharedAxes.map((axis) => (
                    <span
                      key={axis}
                      className="rounded-full border border-flame-deep/60 bg-flame-deep/40 px-1.5 py-0.5 text-[10px] text-flame-light"
                    >
                      {axis}
                    </span>
                  ))}
                </div>
              ) : (
                <p className="mb-1.5 text-ink-subtle">No shared mechanic axes with the deck.</p>
              )}

              {synergyDetail.feeds.length > 0 && (
                <p className="text-[11px] leading-snug text-ink-muted">
                  <span className="text-ink-subtle">Feeds:</span> {synergyDetail.feeds.join(", ")}
                </p>
              )}
              {synergyDetail.fedBy.length > 0 && (
                <p className="text-[11px] leading-snug text-ink-muted">
                  <span className="text-ink-subtle">Fed by:</span> {synergyDetail.fedBy.join(", ")}
                </p>
              )}
              {synergyDetail.partnerCount === 0 && (
                <p className="text-[11px] leading-snug text-ink-subtle">
                  No direct source↔payoff partners in the deck yet.
                </p>
              )}
              {synergyDetail.partnerCount > 0 && (
                <p className="mt-1 text-[10px] text-ink-subtle">
                  {synergyDetail.partnerCount} synergy partner{synergyDetail.partnerCount === 1 ? "" : "s"} in deck
                </p>
              )}
            </>
          ) : cardTags ? (
            <>
              <div className="mb-1.5 font-medium text-ink">Card synergy tags</div>
              <p className="mb-1.5 text-[11px] leading-snug text-ink-subtle">
                Your deck is empty — add a few cards first to see partner synergy. Meanwhile, here is what this card brings on its own:
              </p>

              {cardTags.sourceAxes.length > 0 && (
                <div className="mb-1 flex flex-wrap items-center gap-1">
                  <span className="text-ink-subtle">Produces:</span>
                  {cardTags.sourceAxes.map((axis) => (
                    <span
                      key={`src-${axis}`}
                      className="rounded-full border border-flame-deep/60 bg-flame-deep/40 px-1.5 py-0.5 text-[10px] text-flame-light"
                    >
                      {axis}
                    </span>
                  ))}
                </div>
              )}
              {cardTags.payoffAxes.length > 0 && (
                <div className="mb-1 flex flex-wrap items-center gap-1">
                  <span className="text-ink-subtle">Pays off:</span>
                  {cardTags.payoffAxes.map((axis) => (
                    <span
                      key={`pay-${axis}`}
                      className="rounded-full border border-ember/60 bg-ember/15 px-1.5 py-0.5 text-[10px] text-ember-ink"
                    >
                      {axis}
                    </span>
                  ))}
                </div>
              )}
              {cardTags.sourceAxes.length === 0 && cardTags.payoffAxes.length === 0 && (
                <p className="mb-1 text-[11px] leading-snug text-ink-subtle">
                  No notable mechanic axes detected for this card.
                </p>
              )}
              <p className="mt-1 text-[10px] text-ink-subtle">Role: {cardTags.engineRole}</p>
            </>
          ) : null}
          </div>
        </div>
      )}
    </div>
  );
}

export function CardSearchPanel({ onCardClick }: { onCardClick?: (card: CardRecord) => void }) {
  const addCard   = useDeckStore((s) => s.addCard);
  const entries   = useDeckStore((s) => s.entries);
  const deckCards = entries.filter((e) => e.board === "main").map((e) => e.card);

  const [query, setQuery]       = useState("");
  const [colors, setColors]     = useState<string[]>([]);
  const [rarities, setRarities] = useState<string[]>([]);
  const [cmcMin, setCmcMin]     = useState<string>("");
  const [cmcMax, setCmcMax]     = useState<string>("");
  const [sortBy, setSortBy]     = useState<SortField>("name");
  const [results, setResults]   = useState<CardRecord[]>([]);
  const [page, setPage]         = useState(1);
  const [total, setTotal]       = useState(0);
  const [loading, setLoading]   = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const PER_PAGE = 30;

  const run = useCallback(
    async (pageNum: number) => {
      setLoading(true);
      const filters: CardFilters = {
        text:     query || undefined,
        colors:   colors.length   ? colors   : undefined,
        rarities: rarities.length ? rarities : undefined,
        cmcMin:   cmcMin !== ""   ? Number(cmcMin) : undefined,
        cmcMax:   cmcMax !== ""   ? Number(cmcMax) : undefined,
        sort:     sortBy,
        direction: "asc",
        page:     pageNum,
        perPage:  PER_PAGE,
      };
      const { cards, total: t } = await searchCards(filters);
      setResults((prev) => (pageNum === 1 ? cards : [...prev, ...cards]));
      setTotal(t);
      setLoading(false);
    },
    [query, colors, rarities, cmcMin, cmcMax, sortBy]
  );

  useEffect(() => {
    setPage(1);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => run(1), 300);
    return () => { if (timerRef.current) clearTimeout(timerRef.current); };
  }, [run]);

  const loadMore = () => {
    const next = page + 1;
    setPage(next);
    run(next);
  };

  const toggleColor  = (c: string) => setColors(prev => prev.includes(c) ? prev.filter(x => x !== c) : [...prev, c]);
  const toggleRarity = (r: string) => setRarities(prev => prev.includes(r) ? prev.filter(x => x !== r) : [...prev, r]);

  const resultAnnouncement = loading
    ? "Searching…"
    : results.length === 0
    ? "No cards found"
    : `${results.length} of ${total} card${total === 1 ? "" : "s"} shown`;

  const hasMore = results.length < total;

  return (
    <div className="flex h-full flex-col gap-3 p-3">
      {/* Search bar */}
      <div>
        <label htmlFor="card-search-input" className="sr-only">Search cards</label>
        <input
          id="card-search-input"
          data-shortcut="search"
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search cards…"
          className="w-full rounded-lg border border-line-strong bg-surface-1 px-3 py-2.5 text-[15px] text-ink placeholder-ink-subtle focus:border-gold focus:outline-none"
        />
      </div>

      {/* Color filters */}
      <div className="flex flex-wrap gap-2" role="group" aria-label="Filter by color">
        {COLORS.map((c) => (
          <button
            key={c}
            onClick={() => toggleColor(c)}
            aria-pressed={colors.includes(c)}
            className={`inline-flex min-h-[32px] items-center gap-1.5 rounded-full px-2.5 text-xs font-medium transition-colors ${
              colors.includes(c)
                ? "bg-gold text-on-accent"
                : "bg-surface-2 text-ink-muted hover:bg-surface-3"
            }`}
          >
            <ManaPip color={c as ManaColor} size={14} />{COLOR_LABEL[c]}
          </button>
        ))}
      </div>

      {/* Rarity filters */}
      <div className="flex flex-wrap gap-2" role="group" aria-label="Filter by rarity">
        {RARITIES.map((r) => (
          <button
            key={r}
            onClick={() => toggleRarity(r)}
            aria-pressed={rarities.includes(r)}
            className={`inline-flex min-h-[32px] items-center rounded-full px-3 text-xs font-medium capitalize transition-colors ${
              rarities.includes(r)
                ? "bg-gold text-on-accent"
                : "bg-surface-2 text-ink-muted hover:bg-surface-3"
            }`}
          >
            {r}
          </button>
        ))}
      </div>

      {/* CMC + sort */}
      <div className="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
        <span>Mana value</span>
        <label htmlFor="cmc-min" className="sr-only">Minimum mana value</label>
        <input
          id="cmc-min"
          type="number"
          min={0}
          value={cmcMin}
          onChange={(e) => setCmcMin(e.target.value)}
          placeholder="min"
          aria-label="Minimum converted mana cost"
          className="h-8 w-16 rounded-md border border-line-strong bg-surface-1 px-2 text-sm text-ink placeholder-ink-subtle"
        />
        <label htmlFor="cmc-max" className="sr-only">Maximum mana value</label>
        <input
          id="cmc-max"
          type="number"
          min={0}
          value={cmcMax}
          onChange={(e) => setCmcMax(e.target.value)}
          placeholder="max"
          aria-label="Maximum converted mana cost"
          className="h-8 w-16 rounded-md border border-line-strong bg-surface-1 px-2 text-sm text-ink placeholder-ink-subtle"
        />
        <span className="ml-auto flex items-center gap-2">
        <label htmlFor="sort-by">Sort by</label>
        <select
          id="sort-by"
          value={sortBy}
          onChange={(e) => setSortBy(e.target.value as SortField)}
          className="h-8 rounded-md border border-line-strong bg-surface-1 px-2 text-sm text-ink"
        >
          <option value="name">Name</option>
          <option value="cmc">Mana value</option>
          <option value="rarity">Rarity</option>
          <option value="priceUsd">Price</option>
          <option value="edhrecRank">Popularity</option>
        </select>
        </span>
      </div>

      {/* Live region for result count */}
      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {resultAnnouncement}
      </div>

      {/* Results */}
      <div className="flex-1 overflow-y-auto space-y-2 pr-1" aria-label="Search results">
        {results.map((card) => (
          <CardRow
            key={card.id}
            card={card}
            deckCards={deckCards}
            onAdd={(c) => addCard(c, "main")}
            onCardClick={onCardClick}
          />
        ))}
        {loading && (
          <p className="text-center text-xs text-ink-subtle py-4" aria-live="polite">Loading…</p>
        )}
        {!loading && hasMore && (
          <button
            onClick={loadMore}
            className="w-full py-2 text-xs text-ink-muted hover:text-ink"
          >
            Load more
          </button>
        )}
        {!loading && results.length === 0 && (
          <p className="text-center text-xs text-ink-subtle py-8">No cards found</p>
        )}
      </div>
    </div>
  );
}
