import { openSavedDeck, startNewDeck } from "../store/deckSafety";
import { useEffect, useRef, useState } from "react";
import { useDeckStore } from "../store/deckStore";
import type { SavedDeck } from "../lib/db";
import { MultiDeckView } from "./MultiDeckView";

function winRate(d: SavedDeck): string {
  const total = d.wins + d.losses + d.draws;
  if (total === 0) return "—";
  return Math.round((d.wins / total) * 100) + "%";
}

function recordStr(d: SavedDeck): string {
  return `${d.wins}W ${d.losses}L ${d.draws}D`;
}

interface Props {
  onClose?: () => void;
  /** "page" fills its container (My decks view); default is the legacy side drawer. */
  variant?: "drawer" | "page";
}

// ── Inline rename row ──────────────────────────────────────────────────────

interface DeckRowProps {
  deck: SavedDeck;
  isActive: boolean;
  confirming: boolean;
  onLoad: () => void;
  onDelete: () => void;
  onRename: (name: string) => void;
}

function DeckRow({ deck, isActive, confirming, onLoad, onDelete, onRename }: DeckRowProps) {
  const [editing, setEditing]   = useState(false);
  const [draft, setDraft]       = useState(deck.name);
  const inputRef                = useRef<HTMLInputElement>(null);

  // Sync draft when deck name changes externally
  useEffect(() => { if (!editing) setDraft(deck.name); }, [deck.name, editing]);

  const startEdit = () => {
    setDraft(deck.name);
    setEditing(true);
    // Focus + select all on next tick after render
    setTimeout(() => { inputRef.current?.select(); }, 0);
  };

  const commit = () => {
    setEditing(false);
    if (draft.trim() && draft.trim() !== deck.name) onRename(draft.trim());
    else setDraft(deck.name);
  };

  const cancel = () => {
    setEditing(false);
    setDraft(deck.name);
  };

  return (
    <div
      className={`group flex items-start justify-between gap-2 px-3 py-2.5 border-b border-line hover:bg-surface-1 ${
        isActive ? "bg-surface-1 border-l-2 border-l-gold" : ""
      }`}
    >
      <div className="flex-1 min-w-0">
        {editing ? (
          <input
            ref={inputRef}
            value={draft}
            onChange={e => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={e => {
              if (e.key === "Enter")  { e.preventDefault(); commit(); }
              if (e.key === "Escape") { e.preventDefault(); cancel(); }
            }}
            className="w-full rounded border border-gold bg-surface-2 px-1.5 py-0.5 text-xs font-medium text-ink outline-none ring-1 ring-gold/40"
            aria-label="Rename deck"
          />
        ) : (
          <button
            onClick={onLoad}
            onDoubleClick={e => { e.stopPropagation(); startEdit(); }}
            className="w-full text-left"
          >
            <p className="truncate text-xs font-medium text-ink">{deck.name}</p>
            <p className="text-xs text-ink-subtle mt-0.5">
              <span className="text-flame font-medium">{winRate(deck)}</span>
              {" "}
              <span className="text-ink-subtle">{recordStr(deck)}</span>
            </p>
            <p className="text-xs text-ink-subtle">
              {new Date(deck.updatedAt).toLocaleDateString()}
            </p>
          </button>
        )}
      </div>

      {/* Action buttons — pencil + delete */}
      <div className="flex shrink-0 mt-0.5 gap-1">
        {!editing && (
          <button
            onClick={e => { e.stopPropagation(); startEdit(); }}
            className="rounded p-0.5 text-ink-subtle opacity-0 group-hover:opacity-100 hover:text-ink transition-opacity"
            title="Rename deck"
            aria-label="Rename deck"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="h-3 w-3">
              <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
              <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
            </svg>
          </button>
        )}
        <button
          onClick={onDelete}
          className={`shrink-0 rounded px-1.5 py-0.5 text-xs transition-colors ${
            confirming
              ? "bg-danger/15 text-danger-ink"
              : "text-ink-subtle hover:text-danger-ink"
          }`}
          title={confirming ? "Click again to confirm" : "Delete deck"}
        >
          {confirming ? "Sure?" : "✕"}
        </button>
      </div>
    </div>
  );
}

// ── Main panel ──────────────────────────────────────────────────────────────

export function DeckListPanel({ onClose, variant = "drawer" }: Props) {
  const {
    activeDeckId,
    deckName,
    savedDecks,
    loadSavedDecks,
    saveCurrentDeck,
    deleteSavedDeck,
    renameSavedDeck,
  } = useDeckStore();

  const [saving, setSaving]   = useState(false);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [savedDeckLayout, setSavedDeckLayout] = useState<"list" | "multi">("list");

  useEffect(() => { loadSavedDecks(); }, []);

  const handleSave = async () => {
    setSaving(true);
    try { await saveCurrentDeck(); } catch { /* shown by the save notice */ }
    setSaving(false);
  };

  const handleLoad = async (id: string) => {
    await openSavedDeck(id);
    onClose?.();
  };

  const handleDelete = async (id: string) => {
    if (confirm !== id) { setConfirm(id); return; }
    await deleteSavedDeck(id);
    setConfirm(null);
  };

  return (
    <aside className={`flex h-full flex-col bg-abyss ${variant === "page" ? "w-full" : "w-72 border-r border-line"}`}>
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-line">
        <h2 className="text-sm font-semibold text-ink">{variant === "page" ? "Saved on this computer" : "My Decks"}</h2>
        {variant !== "page" && <button onClick={onClose} className="text-ink-subtle hover:text-ink" aria-label="Close deck list">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="h-4 w-4">
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        </button>}
      </div>

      {/* Actions */}
      <div className="flex gap-2 px-3 py-2 border-b border-line">
        <button
          onClick={() => { void startNewDeck().then((started) => { if (started) onClose?.(); }); }}
          className="btn-secondary flex-1 text-xs"
        >
          New deck
        </button>
        <button
          onClick={handleSave}
          disabled={saving}
          className="btn-primary flex-1 text-xs"
        >
          {saving ? "Saving…" : "Save current deck"}
        </button>
      </div>

      {variant === "page" && savedDecks.length > 0 && (
        <div className="flex items-center justify-between gap-3 border-b border-line px-3 py-2">
          <span className="text-xs text-ink-subtle">Saved deck layout</span>
          <div role="group" aria-label="Saved deck layout" className="flex rounded-lg border border-line bg-abyss p-0.5">
            <button
              type="button"
              aria-pressed={savedDeckLayout === "list"}
              onClick={() => setSavedDeckLayout("list")}
              className={`rounded-md px-2.5 py-1 text-xs ${savedDeckLayout === "list" ? "bg-surface-2 text-gold" : "text-ink-subtle hover:text-ink"}`}
            >List</button>
            <button
              type="button"
              aria-pressed={savedDeckLayout === "multi"}
              onClick={() => setSavedDeckLayout("multi")}
              className={`rounded-md px-2.5 py-1 text-xs ${savedDeckLayout === "multi" ? "bg-surface-2 text-gold" : "text-ink-subtle hover:text-ink"}`}
            >Multi-deck view</button>
          </div>
        </div>
      )}

      {/* Deck list or side-by-side saved decklists */}
      {variant === "page" && savedDeckLayout === "multi" ? (
        <div className="min-h-0 flex-1 overflow-y-auto p-3">
          <MultiDeckView
            decks={savedDecks}
            activeDeckId={activeDeckId}
            confirmingId={confirm}
            onLoad={handleLoad}
            onDelete={handleDelete}
            onRename={(id, name) => renameSavedDeck(id, name)}
          />
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto">
          {savedDecks.length === 0 && (
            <div className="flex flex-col items-center justify-center gap-2 py-12 text-ink-subtle">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="h-8 w-8">
                <path d="M19 11H5m14 0a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-6a2 2 0 0 1 2-2m14 0V9a2 2 0 0 0-2-2M5 11V9a2 2 0 0 1 2-2m0 0V5a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v2M7 7h10" />
              </svg>
              <p className="text-xs">No saved decks yet</p>
            </div>
          )}
          {savedDecks.map(deck => (
            <DeckRow
              key={deck.id}
              deck={deck}
              isActive={deck.id === activeDeckId}
              confirming={confirm === deck.id}
              onLoad={() => handleLoad(deck.id)}
              onDelete={() => handleDelete(deck.id)}
              onRename={name => renameSavedDeck(deck.id, name)}
            />
          ))}
        </div>
      )}

      {/* Current deck hint */}
      <div className="px-3 py-2 border-t border-line text-xs text-ink-subtle">
        Active: <span className="text-ink-muted">{deckName}</span>
      </div>
    </aside>
  );
}
