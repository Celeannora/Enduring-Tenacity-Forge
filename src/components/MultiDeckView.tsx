import { useEffect, useState } from "react";
import type { SavedDeck } from "../lib/db";
import { db } from "../lib/db";
import { getFormatRules } from "../lib/formats";
import type { CardRecord } from "../lib/types";

interface Props {
  decks: SavedDeck[];
  activeDeckId: string;
  confirmingId: string | null;
  onLoad: (id: string) => void;
  onDelete: (id: string) => void;
  onRename: (id: string, name: string) => void;
}

interface DeckCardProps {
  deck: SavedDeck;
  cards: Map<string, CardRecord>;
  cardsLoading: boolean;
  isActive: boolean;
  confirming: boolean;
  onLoad: () => void;
  onDelete: () => void;
  onRename: (name: string) => void;
}

const SECTIONS = ["Creatures", "Planeswalkers", "Other spells", "Lands"] as const;
type DeckSection = (typeof SECTIONS)[number];

function sectionFor(card?: CardRecord): DeckSection {
  const type = card?.typeLine ?? "";
  if (type.includes("Land")) return "Lands";
  if (type.includes("Creature")) return "Creatures";
  if (type.includes("Planeswalker")) return "Planeswalkers";
  return "Other spells";
}

function entriesFor(board: Record<string, number>, cards: Map<string, CardRecord>) {
  return Object.entries(board)
    .filter(([, quantity]) => quantity > 0)
    .map(([oracleId, quantity]) => ({ oracleId, quantity, card: cards.get(oracleId) }))
    .sort((a, b) => {
      const sectionOrder = SECTIONS.indexOf(sectionFor(a.card)) - SECTIONS.indexOf(sectionFor(b.card));
      if (sectionOrder !== 0) return sectionOrder;
      const manaOrder = (a.card?.cmc ?? 0) - (b.card?.cmc ?? 0);
      return manaOrder || (a.card?.name ?? a.oracleId).localeCompare(b.card?.name ?? b.oracleId);
    });
}

function total(board: Record<string, number>) {
  return Object.values(board).reduce((sum, quantity) => sum + Math.max(0, quantity), 0);
}

function DeckCard({ deck, cards, cardsLoading, isActive, confirming, onLoad, onDelete, onRename }: DeckCardProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(deck.name);
  const main = entriesFor(deck.mainboard ?? {}, cards);
  const side = entriesFor(deck.sideboard ?? {}, cards);
  const mainCount = total(deck.mainboard ?? {});
  const sideCount = total(deck.sideboard ?? {});
  const mainGroups = SECTIONS.map(section => ({
    section,
    entries: main.filter(entry => sectionFor(entry.card) === section),
  })).filter(group => group.entries.length > 0);
  const recordTotal = deck.wins + deck.losses + deck.draws;
  const winRate = recordTotal > 0 ? `${Math.round((deck.wins / recordTotal) * 100)}%` : "—";

  useEffect(() => {
    if (!editing) setDraft(deck.name);
  }, [deck.name, editing]);

  const commitRename = () => {
    setEditing(false);
    const name = draft.trim();
    if (name && name !== deck.name) onRename(name);
    else setDraft(deck.name);
  };

  return (
    <article className={`flex min-w-0 flex-col overflow-hidden rounded-xl border bg-abyss shadow-sm ${isActive ? "border-gold/70 ring-1 ring-gold/25" : "border-line"}`}>
      <header className="flex items-start justify-between gap-2 border-b border-line bg-surface-1/70 p-3">
        <div className="min-w-0 flex-1">
          {editing ? (
            <input
              autoFocus
              value={draft}
              onChange={event => setDraft(event.target.value)}
              onBlur={commitRename}
              onKeyDown={event => {
                if (event.key === "Enter") { event.preventDefault(); commitRename(); }
                if (event.key === "Escape") { event.preventDefault(); setEditing(false); setDraft(deck.name); }
              }}
              className="w-full rounded border border-gold bg-surface-2 px-2 py-1 text-sm text-ink outline-none"
              aria-label="Rename deck"
            />
          ) : (
            <button onClick={onLoad} className="block max-w-full truncate text-left font-display-caps text-sm text-ink hover:text-gold" title={`Open ${deck.name}`}>
              {deck.name || "Untitled deck"}
            </button>
          )}
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-subtle">
            <span className="rounded-full border border-line-strong px-2 py-0.5 text-ink-muted">{getFormatRules(deck.format).label}</span>
            <span>{mainCount} main</span>
            {sideCount > 0 && <span>{sideCount} side</span>}
            {isActive && <span className="font-medium text-gold">Active</span>}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {!editing && <button type="button" onClick={() => { setDraft(deck.name); setEditing(true); }} className="rounded px-2 py-1 text-xs text-ink-subtle hover:bg-surface-2 hover:text-ink" aria-label={`Rename ${deck.name}`} title="Rename">✎</button>}
          <button type="button" onClick={onDelete} className={`rounded px-2 py-1 text-xs ${confirming ? "bg-danger/15 text-danger-ink" : "text-ink-subtle hover:bg-danger/10 hover:text-danger-ink"}`} aria-label={confirming ? `Confirm delete ${deck.name}` : `Delete ${deck.name}`} title={confirming ? "Click again to confirm" : "Delete deck"}>
            {confirming ? "Sure?" : "✕"}
          </button>
        </div>
      </header>

      <div className="flex items-center justify-between gap-2 border-b border-line px-3 py-2 text-xs">
        <div className="flex min-w-0 items-center gap-1.5" aria-label="Featured cards">
          {main.filter(entry => entry.card?.imageNormal).slice(0, 4).map(entry => (
            <img key={entry.oracleId} src={entry.card!.imageNormal!} alt={entry.card!.name} loading="lazy" className="h-12 w-9 rounded border border-line object-cover" />
          ))}
          {cardsLoading && <span className="text-ink-subtle">Loading card data…</span>}
          {!cardsLoading && main.length > 0 && !main.some(entry => entry.card) && <span className="text-ink-subtle">Card details unavailable</span>}
        </div>
        <div className="shrink-0 text-right">
          <span className="font-semibold text-flame">{winRate}</span>
          <span className="ml-1 text-ink-subtle">win rate</span>
          <div className="mt-0.5 text-ink-muted">{deck.wins}W · {deck.losses}L · {deck.draws}D</div>
        </div>
      </div>

      <div className="max-h-[min(48vh,420px)] min-h-24 flex-1 overflow-y-auto px-3 py-2" aria-label={`${deck.name} mainboard`}>
        <div className="mb-2 flex items-center justify-between text-xs font-semibold uppercase tracking-wide text-ink-subtle">
          <span>Mainboard</span><span>{mainCount} cards · {main.length} names</span>
        </div>
        {mainGroups.length > 0 ? mainGroups.map(group => (
          <section key={group.section} className="mb-2 last:mb-0">
            <h3 className="sticky top-0 z-[1] border-b border-line bg-abyss/95 py-1 text-xs font-semibold uppercase tracking-wider text-ink-subtle">{group.section}</h3>
            <ul>
              {group.entries.map(entry => (
                <li key={entry.oracleId} className="flex items-center justify-between gap-2 border-b border-line/60 py-1 text-xs last:border-b-0">
                  <span className="min-w-0 truncate text-ink" title={entry.card?.name ?? entry.oracleId}>{entry.card?.name ?? `Unknown card · ${entry.oracleId.slice(0, 8)}`}</span>
                  <span className="shrink-0 text-ink-muted">×{entry.quantity}</span>
                </li>
              ))}
            </ul>
          </section>
        )) : (
          <p className="py-4 text-center text-sm text-ink-subtle">This saved deck has no mainboard cards.</p>
        )}
      </div>

      {sideCount > 0 && (
        <details className="border-t border-line px-3 py-2">
          <summary className="cursor-pointer text-xs font-semibold text-ink-muted">Sideboard · {sideCount} cards</summary>
          <ul className="mt-2 max-h-32 overflow-y-auto">
            {side.map(entry => (
              <li key={entry.oracleId} className="flex items-center justify-between gap-2 border-b border-line/60 py-1 text-xs last:border-b-0">
                <span className="min-w-0 truncate text-ink">{entry.card?.name ?? `Unknown card · ${entry.oracleId.slice(0, 8)}`}</span>
                <span className="shrink-0 text-ink-muted">×{entry.quantity}</span>
              </li>
            ))}
          </ul>
        </details>
      )}

      <footer className="flex items-center justify-between gap-2 border-t border-line bg-surface-1/50 px-3 py-2 text-xs text-ink-subtle">
        <span>Updated {new Date(deck.updatedAt).toLocaleDateString()}</span>
        <button type="button" onClick={onLoad} className="btn-secondary px-3 py-1 text-xs">Open deck →</button>
      </footer>
    </article>
  );
}

export function MultiDeckView({ decks, activeDeckId, confirmingId, onLoad, onDelete, onRename }: Props) {
  const [cards, setCards] = useState<Map<string, CardRecord>>(() => new Map());
  const [cardsLoading, setCardsLoading] = useState(false);
  const cardsKey = [...new Set(decks.flatMap(deck => [
    ...Object.keys(deck.mainboard ?? {}),
    ...Object.keys(deck.sideboard ?? {}),
  ]))].sort().join("\u0000");

  useEffect(() => {
    const oracleIds = cardsKey ? cardsKey.split("\u0000") : [];
    if (oracleIds.length === 0) {
      setCards(new Map());
      setCardsLoading(false);
      return;
    }

    let cancelled = false;
    setCardsLoading(true);
    db.cards.where("oracleId").anyOf(oracleIds).toArray().then(records => {
      if (cancelled) return;
      setCards(new Map(records.map(card => [card.oracleId, card])));
      setCardsLoading(false);
    }).catch(() => {
      if (cancelled) return;
      setCards(new Map());
      setCardsLoading(false);
    });
    return () => { cancelled = true; };
  }, [cardsKey]);

  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,280px),1fr))] items-start gap-3">
      {decks.map(deck => (
        <DeckCard
          key={deck.id}
          deck={deck}
          cards={cards}
          cardsLoading={cardsLoading}
          isActive={deck.id === activeDeckId}
          confirming={confirmingId === deck.id}
          onLoad={() => onLoad(deck.id)}
          onDelete={() => onDelete(deck.id)}
          onRename={name => onRename(deck.id, name)}
        />
      ))}
    </div>
  );
}
