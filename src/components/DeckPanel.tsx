import { useEffect, useRef, useState } from "react";
import { useDeckStore } from "../store/deckStore";
import type { DeckEntry } from "../lib/legality";
import { parseDecklistText, resolveDeckEntries } from "../lib/deckParser";
import { CONSTRUCTED_FORMATS, getFormatRules, type ConstructedFormat } from "../lib/formats";
import { generateDeckName } from "../lib/deckExporter";
import { suggestCuts, type SuggestCutsResult } from "../lib/generator/suggestCuts";
import { Tabs } from "./ui/Tabs";
import { trapFocus } from "./ui/trapFocus";
import { DeckCurveView, DeckEntryRow, DeckOverview } from "./DeckViews";
import { copyStatus as cardCopyStatus, loadDeckView, saveDeckView, type DeckView } from "./deckViewState";
import { IconArrowRight, IconClose, IconLock, IconMore, IconPin, IconSearch, IconSparkle } from "./ui/icons";

type Board = "main" | "side";
type DeckSection = "Creatures" | "Planeswalkers" | "Noncreature Spells" | "Lands";

const SECTION_ORDER: Record<DeckSection, number> = {
  Creatures: 0,
  Planeswalkers: 1,
  "Noncreature Spells": 2,
  Lands: 3,
};

function deckSection(entry: DeckEntry): DeckSection {
  if (entry.card.typeLine.includes("Land")) return "Lands";
  if (entry.card.typeLine.includes("Creature")) return "Creatures";
  if (entry.card.typeLine.includes("Planeswalker")) return "Planeswalkers";
  return "Noncreature Spells";
}

function DeckEntryTile({
  entry,
  pinned,
  canPin,
  canLockQuantity,
  atLimit,
  onIncrement,
  onDecrement,
  onRemove,
  onMove,
  onTogglePin,
  onToggleQuantityLock,
  onCardClick,
}: {
  entry: DeckEntry;
  pinned: boolean;
  canPin: boolean;
  canLockQuantity: boolean;
  atLimit: boolean;
  onIncrement: () => void;
  onDecrement: () => void;
  onRemove: () => void;
  onMove: () => void;
  onTogglePin: () => void;
  onToggleQuantityLock: () => void;
  onCardClick?: (card: DeckEntry["card"]) => void;
}) {
  const manaValue = entry.card.cmc || "";

  return (
    <article className={`group relative overflow-hidden rounded-xl border bg-abyss shadow-sm transition hover:shadow-abyss/40 ${pinned ? "border-ember/80 ring-1 ring-ember/40" : "border-line hover:border-gold/70"}`}>
      <button
        className="block w-full text-left"
        onClick={() => onCardClick?.(entry.card)}
        title={entry.card.name}
      >
        {entry.card.imageNormal ? (
          <img
            src={entry.card.imageNormal}
            alt={entry.card.name}
            loading="lazy"
            className="aspect-[488/680] w-full bg-surface-1 object-cover"
          />
        ) : (
          <div className="flex aspect-[488/680] w-full flex-col justify-between bg-gradient-to-br from-surface-2 to-abyss p-2">
            <div className="text-xs uppercase tracking-wide text-ink-subtle">
              No image
            </div>
            <div>
              <div className="line-clamp-3 text-xs font-semibold text-ink">
                {entry.card.name}
              </div>
              <div className="mt-1 line-clamp-2 text-xs text-ink-subtle">
                {entry.card.typeLine}
              </div>
            </div>
          </div>
        )}
      </button>

      <div className="pointer-events-none absolute left-1.5 top-1.5 flex items-center gap-1">
        <span className="rounded-full bg-gold px-2 py-0.5 text-xs font-bold text-on-accent shadow">
          ×{entry.quantity}
        </span>
        {pinned && (
          <span className="rounded-full bg-ember px-1.5 py-0.5 text-xs font-bold text-on-accent shadow" title="Pinned — locked from optimizer swaps">
            <IconPin size={11} />
          </span>
        )}
        {entry.quantityLocked && (
          <span className="rounded-full bg-flame px-1.5 py-0.5 text-xs font-bold text-on-accent shadow" title="Quantity locked — exact count protected during generator overflow">
            <IconLock size={11} />
          </span>
        )}
      </div>

      <div className="absolute right-1.5 top-1.5 flex gap-1 opacity-100 sm:opacity-0 sm:transition-opacity sm:group-hover:opacity-100 sm:group-focus-within:opacity-100">
        {canLockQuantity && (
          <button
            onClick={onToggleQuantityLock}
            className={`h-8 w-8 rounded-full text-xs shadow ${entry.quantityLocked ? "bg-flame text-on-accent hover:bg-flame-light" : "bg-abyss/85 text-ink hover:bg-surface-3 hover:text-flame-light"}`}
            title={entry.quantityLocked ? "Quantity locked (click to allow the generator to flex this count as a seed)" : "Card locked, quantity flexible (click to pin the exact imported count as a seed)"}
            aria-label={entry.quantityLocked ? "Unlock quantity" : "Lock quantity"}
          >
            <IconLock size={13} className="mx-auto" />
          </button>
        )}
        {canPin && (
          <button
            onClick={onTogglePin}
            className={`h-8 w-8 rounded-full text-xs shadow ${pinned ? "bg-ember text-on-accent hover:bg-ember" : "bg-abyss/85 text-ink hover:bg-surface-3 hover:text-ember-ink"}`}
            title={pinned ? "Unpin (allow optimizer to swap this card)" : "Pin (lock this card from optimizer swaps)"}
            aria-label={pinned ? "Unpin card" : "Pin card"}
          >
            <IconPin size={13} className="mx-auto" />
          </button>
        )}
        <button
          onClick={onDecrement}
          className="h-8 w-8 rounded-full bg-abyss/85 text-sm text-ink shadow hover:bg-surface-3 hover:text-ink"
          aria-label="Decrease quantity"
        >
          −
        </button>
        <button
          onClick={onIncrement}
          disabled={atLimit}
          title={atLimit ? "You have the maximum number of copies" : undefined}
          className="h-8 w-8 rounded-full bg-abyss/85 text-sm text-ink shadow hover:bg-surface-3 hover:text-ink disabled:cursor-not-allowed disabled:text-ink-subtle"
          aria-label="Increase quantity"
        >
          +
        </button>
      </div>

      <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-abyss via-abyss/85 to-transparent p-2 pt-8">
        <button
          className="line-clamp-2 w-full text-left text-xs font-semibold leading-tight text-ink hover:text-flame-light"
          onClick={() => onCardClick?.(entry.card)}
        >
          {entry.card.name}
        </button>
        <div className="mt-1 flex items-center justify-between gap-1 text-xs text-ink-muted">
          <span>{entry.card.typeLine.includes("Land") ? "Land" : `MV ${manaValue || 0}`}</span>
          <div className="flex items-center gap-1">
            <button
              onClick={onMove}
              className="rounded bg-surface-1/90 px-1.5 py-0.5 text-ink-muted hover:text-flame-light"
              title={`Move to ${entry.board === "main" ? "sideboard" : "main deck"}`}
            >
              <span aria-hidden="true">⇄</span><span className="sr-only">Move to {entry.board === "main" ? "sideboard" : "main deck"}</span>
            </button>
            <button
              onClick={onRemove}
              className="rounded bg-surface-1/90 px-1.5 py-0.5 text-ink-muted hover:text-danger-ink"
              title="Remove all copies"
              aria-label={`Remove all copies of ${entry.card.name}`}
            >
              <IconClose size={11} />
            </button>
          </div>
        </div>
      </div>
    </article>
  );
}

interface DeckPanelProps {
  onCardClick?: (card: DeckEntry["card"]) => void;
  /** Flow callbacks; all optional so the panel still works on its own (tests). */
  onGoGenerate?: () => void;
  /** Which Build tool is open beside the deck, so the empty state can point at it. */
  toolTab?: "cards" | "generate" | "health";
  onGoSearch?: () => void;
  onGoTest?: () => void;
  onOpenExport?: () => void;
}

export function DeckPanel({ onCardClick, onGoGenerate, onGoSearch, onGoTest, onOpenExport, toolTab }: DeckPanelProps) {
  const { deckName, setDeckName, entries, format, validation, setFormat, restoreDeck, setQuantity, moveCard, clearDeck, importEntries } =
    useDeckStore();
  const pins = useDeckStore((s) => s.pins);
  const pinCard = useDeckStore((s) => s.pinCard);
  const unpinCard = useDeckStore((s) => s.unpinCard);
  const toggleQuantityLock = useDeckStore((s) => s.toggleQuantityLock);
  const [activeBoard, setActiveBoard] = useState<Board>("main");
  const [view, setView] = useState<DeckView>(loadDeckView);
  // Undo is offered only until the deck changes again, so it can never discard later edits.
  const [undo, setUndo] = useState<{ label: string; before: Parameters<typeof restoreDeck>[0]; after: DeckEntry[] } | null>(null);
  const canUndo = undo !== null && undo.after === entries;
  const withUndo = (label: string, change: () => void) => {
    const { entries: oldEntries, pins: oldPins, activeDeckId } = useDeckStore.getState();
    change();
    setUndo({ label, before: { entries: oldEntries, pins: oldPins, activeDeckId }, after: useDeckStore.getState().entries });
  };
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "failed">("idle");
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState("");
  const [importBusy, setImportBusy] = useState(false);
  const [importStatus, setImportStatus] = useState<string | null>(null);
  const importTriggerRef = useRef<HTMLButtonElement | null>(null);
  const importDialogRef = useRef<HTMLDivElement | null>(null);
  const importTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const importBusyRef = useRef(importBusy);
  importBusyRef.current = importBusy;
  useEffect(() => {
    if (!importOpen) return;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = importDialogRef.current;
    const focusableElements = () => Array.from(dialog?.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    ) ?? []).filter(element => element.getAttribute("aria-hidden") !== "true");
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !importBusyRef.current) {
        event.preventDefault();
        event.stopPropagation();
        setImportOpen(false);
        return;
      }
      if (event.key !== "Tab") return;
      const focusable = focusableElements();
      if (focusable.length === 0) {
        event.preventDefault();
        dialog?.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    importTextareaRef.current?.focus();
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      if (previousFocus?.isConnected) previousFocus.focus();
      else importTriggerRef.current?.focus();
    };
  }, [importOpen]);
  // When multiple decklists are detected we pause and ask for confirmation.
  // Stores the `replace` flag from the original button click so the confirmed
  // blend honours the user's intent (Add vs Replace).
  const [pendingBlendReplace, setPendingBlendReplace] = useState<boolean | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => { if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setMenuOpen(false); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); };
  }, [menuOpen]);
  const [cutsModal, setCutsModal] = useState<{ card: DeckEntry["card"]; result: SuggestCutsResult } | null>(null);
  const cutsOpen = cutsModal !== null;
  const cutsCloseRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (!cutsOpen) return;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    cutsCloseRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setCutsModal(null); };
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("keydown", onKey); previousFocus?.focus(); };
  }, [cutsOpen]);

  const formatRules = getFormatRules(format);
  const mainTotal = entries.filter((e) => e.board === "main").reduce((s, e) => s + e.quantity, 0);
  const suggestDeckName = () => {
    const mainboard = entries
      .filter((entry) => entry.board === "main" && entry.quantity > 0)
      .map(({ card, quantity }) => ({ card, quantity }));
    if (mainboard.length === 0) return;
    setDeckName(generateDeckName(
      { mainboard, sideboard: [], name: deckName },
      { format: formatRules.label },
    ));
  };

  const togglePin = (entry: DeckEntry) => {
    if (entry.board !== "main") return;
    if (entry.card.oracleId in pins) {
      unpinCard(entry.card.oracleId);
      return;
    }
    // Pinning into a full (or over-target) deck: surface suggested cuts rather
    // than silently swapping. The pin itself is applied immediately; the modal
    // recommends which non-pinned cards to trim to stay at the target size.
    pinCard(entry.card.oracleId);
    if (mainTotal >= formatRules.defaultMainboardSize) {
      const newlyPinned: DeckEntry[] = [{ card: entry.card, quantity: entry.quantity, board: "main" }];
      const result = suggestCuts(entries, newlyPinned, 1, { engine: "offline", archetype: "Midrange", colors: [] });
      if (result.candidates.length > 0) setCutsModal({ card: entry.card, result });
    }
  };

  const setCopies = (entry: DeckEntry, quantity: number) => {
    const change = () => setQuantity(entry.card.oracleId, entry.board, quantity);
    if (quantity > 0) change();
    else withUndo(`Removed ${entry.quantity}× ${entry.card.name}.`, change);
  };

  /** Props shared by the list row and the card tile. */
  const entryProps = (entry: DeckEntry) => ({
    entry,
    pinned: entry.board === "main" && entry.card.oracleId in pins,
    atLimit: cardCopyStatus(entries, entry.card, format).atLimit,
    onCardClick,
    onIncrement: () => setCopies(entry, entry.quantity + 1),
    onDecrement: () => setCopies(entry, entry.quantity - 1),
    onRemove: () => setCopies(entry, 0),
    onMove: () => moveCard(entry.card.oracleId, entry.board, entry.board === "main" ? "side" : "main"),
    onTogglePin: () => togglePin(entry),
    onToggleQuantityLock: () => toggleQuantityLock(entry.card.oracleId),
  });

  /** Executes the actual card-adding logic. Called directly for normal imports
   *  and after user confirms blending for multi-deck pastes. */
  const doImport = async (replace: boolean) => {
    setImportBusy(true);
    setImportStatus(null);
    setPendingBlendReplace(null);
    try {
      const parsed = parseDecklistText(importText);
      const result = await resolveDeckEntries([...parsed.mainboard, ...parsed.sideboard]);
      const added = importEntries(result.resolved, replace);
      const unmatched = [...parsed.unmatched, ...result.unmatched];
      setImportStatus(
        `Imported ${added} card${added === 1 ? "" : "s"}` +
          (unmatched.length ? ` · ${unmatched.length} unmatched: ${unmatched.slice(0, 5).join(", ")}${unmatched.length > 5 ? "…" : ""}` : "")
      );
      if (unmatched.length === 0) {
        setImportText("");
        setImportOpen(false);
      }
    } catch (e) {
      setImportStatus(`Import failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setImportBusy(false);
    }
  };

  const runImport = async (replace: boolean) => {
    if (!importText.trim()) {
      setImportStatus("Paste a decklist first.");
      return;
    }
    // Pre-parse to detect multiple decklists before doing any async DB work.
    let parsed: ReturnType<typeof parseDecklistText>;
    try {
      parsed = parseDecklistText(importText);
    } catch (error) {
      setImportStatus(`Import failed: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    if (parsed.multipleDecksDetected) {
      // Soft confirmation: show a banner and let the user decide whether to
      // blend the decks together or cancel.  The mana-base engine now handles
      // large combined seeds correctly (zero-pip overflow fix), so blending is
      // safe — we just want an explicit confirmation rather than a silent merge.
      const totalCards = parsed.mainboard.reduce((s, e) => s + e.quantity, 0);
      setPendingBlendReplace(replace);
      setImportStatus(
        `Looks like multiple decklists (~${totalCards} cards total). ` +
        `Blending them will combine all cards into one pool and let the generator ` +
        `optimize the best ${formatRules.defaultMainboardSize}-card build from the union. Hit "Blend & Import" to proceed.`
      );
      return;
    }
    await doImport(replace);
  };

  const boardEntries = entries
    .filter((e) => e.board === activeBoard)
    .sort((a, b) => {
      const sectionDiff = SECTION_ORDER[deckSection(a)] - SECTION_ORDER[deckSection(b)];
      if (sectionDiff !== 0) return sectionDiff;
      return a.card.cmc - b.card.cmc || a.card.name.localeCompare(b.card.name);
    });

  const groupedEntries = boardEntries.reduce<Record<DeckSection, DeckEntry[]>>(
    (groups, entry) => {
      groups[deckSection(entry)].push(entry);
      return groups;
    },
    { Creatures: [], Planeswalkers: [], "Noncreature Spells": [], Lands: [] }
  );

  const mainCount = entries
    .filter((e) => e.board === "main")
    .reduce((s, e) => s + e.quantity, 0);
  const sideCount = entries
    .filter((e) => e.board === "side")
    .reduce((s, e) => s + e.quantity, 0);

  // Map rule → severity for inline banners
  const errorRules = new Set(["MIN_60", "MAX_COPIES", "NOT_LEGAL", "BANNED", "SIDE_SIZE"]);
  const inlineViolations = validation.violations.slice(0, 3);
  const meetsFormatMinimum = mainCount >= formatRules.minMainboardSize;
  const deckReady = meetsFormatMinimum && validation.legal;

  const decklistText = () => {
    // Use front-face name only (strips " // BackFace") so the output is valid for
    // Arena, MTGO, and any third-party tool that doesn't accept full DFC names.
    const frontFace = (name: string) => name.split(" // ")[0];
    const main = entries.filter((e) => e.board === "main");
    const side = entries.filter((e) => e.board === "side");
    const lines: string[] = [];
    // Prepend Arena-compatible About/Name block when deck has a meaningful name.
    const trimmedName = deckName?.trim();
    if (trimmedName && trimmedName !== "New Deck") {
      lines.push("About");
      lines.push(`Name ${trimmedName}`);
      lines.push("");
    }
    lines.push("Deck");
    lines.push(...main.map((e) => `${e.quantity} ${frontFace(e.card.name)}`));
    if (side.length) {
      lines.push("", "Sideboard");
      lines.push(...side.map((e) => `${e.quantity} ${frontFace(e.card.name)}`));
    }
    return lines.join("\n");
  };

  const exportDecklist = () => {
    const text = decklistText();
    const blob = new Blob([text], { type: "text/plain" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${deckName.replace(/\s+/g, "-")}.txt`;
    a.click();
  };

  const copyDecklist = async () => {
    const text = decklistText();
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const textarea = document.createElement("textarea");
        textarea.value = text;
        textarea.style.position = "fixed";
        textarea.style.opacity = "0";
        document.body.appendChild(textarea);
        textarea.focus();
        textarea.select();
        document.execCommand("copy");
        document.body.removeChild(textarea);
      }
      setCopyStatus("copied");
      window.setTimeout(() => setCopyStatus("idle"), 1600);
    } catch {
      setCopyStatus("failed");
      window.setTimeout(() => setCopyStatus("idle"), 2200);
    }
  };

  return (
    <div className="flex h-full flex-col gap-3 p-3">
      {/* Header: deck name, then the next step */}
      <div className="flex flex-wrap items-center gap-2">
        <input
          value={deckName}
          onChange={(e) => setDeckName(e.target.value)}
          className="font-display-caps min-w-0 flex-1 text-ellipsis rounded-lg border border-line bg-transparent px-2 py-1 text-lg text-parchment hover:border-line-strong focus:border-gold focus:outline-none"
          aria-label="Deck name"
        />
        <button
          type="button"
          className="btn-ghost inline-flex shrink-0 items-center gap-1.5 px-2.5 text-xs"
          onClick={suggestDeckName}
          disabled={mainTotal === 0}
          title="Suggest a name based on the current mainboard cards"
          aria-label="Suggest deck name from current cards"
        >
          <IconSparkle size={14} />
          <span>Suggest name</span>
        </button>
        <select
          value={format}
          onChange={(e) => setFormat(e.target.value as ConstructedFormat)}
          aria-label="Deck format"
          className="h-9 rounded-lg border border-line-strong bg-surface-1 px-2 text-sm text-ink"
        >
          {CONSTRUCTED_FORMATS.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
        </select>
        <span className={`rounded-full px-2.5 py-1 text-xs font-medium tabular-nums ${
          deckReady ? "bg-flame-deep/40 text-flame-light" : mainCount === 0 ? "bg-surface-2 text-ink-muted" : "bg-ember/15 text-ember-ink"}`}>
          {mainCount}/{formatRules.minMainboardSize}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Tabs
          items={[
            { id: "main", label: `Main (${mainCount})` },
            { id: "side", label: `Side (${sideCount})` },
          ]}
          value={activeBoard}
          onChange={(b) => setActiveBoard(b as Board)}
          label="Deck boards"
          idPrefix="board"
          variant="segmented"
        />
        <div className="ml-auto flex items-center gap-1.5">
          <button
            ref={importTriggerRef}
            onClick={() => { setImportOpen(true); setImportStatus(null); }}
            className="btn-ghost text-xs"
            title="Import decklist (paste MTGO/Arena format)"
          >
            Import
          </button>
          <button
            onClick={() => (onOpenExport ? onOpenExport() : exportDecklist())}
            className="btn-ghost text-xs"
            title="Export decklist"
            disabled={entries.length === 0}
          >
            Export
          </button>
          <div ref={menuRef} className="relative">
            <button
              onClick={() => setMenuOpen((o) => !o)}
              className="btn-ghost h-8 w-8 px-0"
              aria-label="More deck actions"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
            >
              <IconMore />
            </button>
            {menuOpen && (
              <div role="menu" aria-label="More deck actions" className="absolute right-0 top-full z-30 mt-1 w-52 rounded-lg border border-line-strong bg-surface-1 p-1 shadow-2xl">
                <button role="menuitem" onClick={() => { void copyDecklist(); setMenuOpen(false); }} className="flex min-h-[32px] w-full items-center rounded px-3 text-left text-sm text-ink hover:bg-surface-2">
                  Copy decklist
                </button>
                <button role="menuitem" onClick={() => { exportDecklist(); setMenuOpen(false); }} className="flex min-h-[32px] w-full items-center rounded px-3 text-left text-sm text-ink hover:bg-surface-2">
                  Download as .txt
                </button>
                <button role="menuitem" disabled={entries.length === 0} onClick={() => { withUndo("Deck cleared.", clearDeck); setMenuOpen(false); }} className="flex min-h-[32px] w-full items-center rounded px-3 text-left text-sm text-danger-ink hover:bg-danger/15">
                  Clear deck
                </button>
              </div>
            )}
          </div>
          {copyStatus !== "idle" && (
            <span role="status" className={`text-xs ${copyStatus === "copied" ? "text-flame-light" : "text-danger-ink"}`}>
              {copyStatus === "copied" ? "Copied" : "Copy failed"}
            </span>
          )}
        </div>
      </div>

      {entries.length > 0 && (
        <>
          <DeckOverview entries={entries} />
          <div role="group" aria-label="Deck view" className="flex gap-1">
            {([["list", "List"], ["cards", "Cards"], ["curve", "Curve"]] as const).map(([id, label]) => (
              <button
                key={id}
                type="button"
                aria-pressed={view === id}
                onClick={() => { setView(id); saveDeckView(id); }}
                className={`min-h-[36px] rounded-lg px-3 text-sm font-medium ${view === id ? "bg-surface-2 text-gold" : "text-ink-muted hover:bg-surface-1 hover:text-ink"}`}
              >
                {label}
              </button>
            ))}
          </div>
        </>
      )}

      <div role="status" className={canUndo ? "flex items-center justify-between gap-3 rounded-lg border border-line-strong bg-surface-2 px-3 py-1.5 text-sm text-ink" : "sr-only"}>
        {canUndo && (
          <>
            <span>{undo.label}</span>
            <button type="button" className="min-h-[36px] px-2 font-semibold text-gold hover:text-gold-light" onClick={() => { restoreDeck(undo.before); setUndo(null); }}>Undo</button>
          </>
        )}
      </div>

      {/* Inline validation banners (top 3); hidden while the deck is empty */}
      {mainCount > 0 && inlineViolations.length > 0 && (
        <div className="space-y-1">
          {inlineViolations.map((v) => (
            <div
              key={v.rule}
              className={`rounded px-2 py-1 text-xs ${
                errorRules.has(v.rule)
                  ? "bg-danger/15 text-danger-ink"
                  : "bg-ember/15 text-ember-ink"
              }`}
            >
              {v.message}
            </div>
          ))}
        </div>
      )}

      {/* Card grid */}
      <div role="tabpanel" id={`board-panel-${activeBoard}`} aria-labelledby={`board-tab-${activeBoard}`} className="flex-1 overflow-y-auto space-y-4 pr-1">
        {boardEntries.length === 0 && (activeBoard === "main" ? (
          <div className="mx-auto flex max-w-sm flex-col items-center gap-3 py-12 text-center">
            <p className="text-base font-medium text-ink">Your deck will appear here</p>
            <p className="text-sm text-ink-muted">
              <span className="hidden lg:inline">
                {toolTab === "generate"
                  ? "Pick your colors and a play style on the right, then press Generate Deck. It takes about a minute."
                  : toolTab === "cards"
                  ? `Search on the right and press + to add a card. ${formatRules.label} needs at least ${formatRules.minMainboardSize} mainboard cards.`
                  : `Let the generator build a ${formatRules.minMainboardSize}-card deck from a few choices, or search for cards you already want.`}
              </span>
              <span className="lg:hidden">Let the generator build a {formatRules.minMainboardSize}-card deck from a few choices, or search for cards you already want.</span>
            </p>
            <div className="flex flex-wrap justify-center gap-2 pt-1">
              {onGoGenerate && (
                <button type="button" className={`btn-secondary ${toolTab === "generate" ? "lg:hidden" : ""}`} onClick={onGoGenerate}>
                  <IconSparkle size={16} /> Generate a deck
                </button>
              )}
              {onGoSearch && (
                <button type="button" className={`btn-secondary ${toolTab === "cards" ? "lg:hidden" : ""}`} onClick={onGoSearch}>
                  <IconSearch size={16} /> Search for cards
                </button>
              )}
            </div>
          </div>
        ) : (
          <p className="py-10 text-center text-sm text-ink-muted">No sideboard cards yet. Use the arrows on a card to move it here.</p>
        ))}
        {view === "curve" && <DeckCurveView entries={boardEntries} onCardClick={onCardClick} />}
        {view !== "curve" && (Object.keys(groupedEntries) as DeckSection[])
          .filter((section) => groupedEntries[section].length > 0)
          .map((section) => (
            <section key={section} className="space-y-2">
              <div className="flex items-center justify-between border-b border-line pb-1">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-muted">
                  {section}
                </h3>
                <span className="text-xs text-ink-muted">
                  {groupedEntries[section].reduce((s, e) => s + e.quantity, 0)} cards
                </span>
              </div>
              {view === "list" ? (
                <ul className="space-y-0.5">
                  {groupedEntries[section].map((entry) => (
                    <DeckEntryRow key={`${entry.card.oracleId}-${entry.board}`} {...entryProps(entry)} />
                  ))}
                </ul>
              ) : (
              <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-2 2xl:grid-cols-[repeat(auto-fill,minmax(170px,1fr))]">
                {groupedEntries[section].map((entry) => (
                  <DeckEntryTile
                    key={`${entry.card.oracleId}-${entry.board}`}
                    {...entryProps(entry)}
                    canPin={entry.board === "main" && !entry.card.typeLine.includes("Land")}
                    canLockQuantity={entry.board === "main" && !entry.card.typeLine.includes("Land")}
                  />
                ))}
              </div>
              )}
            </section>
          ))}
      </div>

      {onGoTest && mainCount > 0 && (
        <div className="flex items-center justify-between gap-3 border-t hairline pt-3">
          <p className="text-sm text-ink-muted">
            {deckReady
              ? "Deck is ready. Next, see how it does against the meta."
              : mainCount < formatRules.minMainboardSize
                ? `${formatRules.minMainboardSize - mainCount} more card${formatRules.minMainboardSize - mainCount === 1 ? "" : "s"} to meet the ${formatRules.label} minimum. You can still test it.`
                : "Review deck health for format or legality issues. You can still test it."}
          </p>
          <button type="button" className={`${deckReady ? "btn-primary" : "btn-secondary"} shrink-0`} onClick={onGoTest}>
            Test this deck <IconArrowRight size={16} />
          </button>
        </div>
      )}

      {importOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-abyss/70 p-4"
          onClick={() => !importBusy && setImportOpen(false)}
        >
          <div
            ref={importDialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="deck-import-title"
            aria-describedby="deck-import-description"
            tabIndex={-1}
            className="w-full max-w-2xl rounded-lg border border-line-strong bg-abyss p-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-2 flex items-center justify-between">
              <h2 id="deck-import-title" className="text-sm font-medium text-ink">Import decklist</h2>
              <button
                onClick={() => !importBusy && setImportOpen(false)}
                className="rounded border border-line-strong px-2 py-1 text-xs text-ink hover:bg-surface-2"
                disabled={importBusy}
              >
                Close
              </button>
            </div>
            <p id="deck-import-description" className="mb-2 text-sm text-ink-subtle">
              Paste an MTGO or Arena decklist. Lines like <code className="text-ink">4 Lightning Bolt</code> or <code className="text-ink">4 Lightning Bolt (M21) 150</code> are supported. Use <code className="text-ink">Sideboard</code> or <code className="text-ink">// Sideboard</code> to mark the sideboard.
            </p>
            <label htmlFor="deck-import-text" className="sr-only">Decklist text</label>
            <textarea
              id="deck-import-text"
              ref={importTextareaRef}
              value={importText}
              onChange={(e) => setImportText(e.target.value)}
              spellCheck={false}
              rows={14}
              placeholder={"4 Lightning Bolt\n4 Monastery Swiftspear\n20 Mountain\n\n// Sideboard\n3 Smash to Smithereens"}
              className="w-full rounded border border-line-strong bg-surface-1 p-2 font-mono text-xs text-ink focus:border-gold focus:outline-none"
            />
            {importStatus && (
              <div role="status" aria-live="polite" className="mt-2 rounded border border-line bg-surface-1/60 p-2 text-xs text-ink">
                {importStatus}
              </div>
            )}
            <div className="mt-3 flex justify-end gap-2 flex-wrap">
              {/* Blend confirmation row — shown only after multi-deck detection */}
              {pendingBlendReplace !== null ? (
                <>
                  <button
                    onClick={() => { setPendingBlendReplace(null); setImportStatus(null); }}
                    disabled={importBusy}
                    className="rounded border border-line-strong px-3 py-1.5 text-xs text-ink hover:bg-surface-2 disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={() => doImport(pendingBlendReplace)}
                    disabled={importBusy}
                    className="rounded border border-rose/40 bg-rose/20 px-3 py-1.5 text-xs text-rose hover:bg-rose/30 disabled:opacity-50"
                  >
                    {importBusy ? "Blending…" : `Blend & Import (${pendingBlendReplace ? "replace" : "add"})`}
                  </button>
                </>
              ) : (
                <>
                  <button
                    onClick={async () => {
                      try {
                        const text = await navigator.clipboard?.readText();
                        if (text) setImportText(text);
                      } catch {
                        setImportStatus("Clipboard read denied — paste manually.");
                      }
                    }}
                    disabled={importBusy}
                    className="rounded border border-line-strong px-3 py-1.5 text-xs text-ink hover:bg-surface-2 disabled:opacity-50"
                  >
                    Paste from clipboard
                  </button>
                  <button
                    onClick={() => runImport(false)}
                    disabled={importBusy}
                    className="rounded border border-flame-deep bg-gold/10 px-3 py-1.5 text-xs text-flame-light hover:bg-gold/20 disabled:opacity-50"
                  >
                    {importBusy ? "Importing…" : "Add to deck"}
                  </button>
                  <button
                    onClick={() => runImport(true)}
                    disabled={importBusy}
                    className="rounded border border-danger/50 bg-danger/15 px-3 py-1.5 text-xs text-danger-ink hover:bg-danger/15 disabled:opacity-50"
                  >
                    {importBusy ? "Importing…" : "Replace deck"}
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {cutsModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-abyss/70 p-4"
          onClick={() => setCutsModal(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="deck-cuts-title"
            onKeyDown={trapFocus}
            className="max-h-full w-full max-w-lg overflow-y-auto rounded-lg border border-line-strong bg-abyss p-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-2 flex items-center justify-between">
              <div id="deck-cuts-title" className="text-sm font-medium text-ember-ink">
                <span className="inline-flex items-center gap-1"><IconPin size={14} /> Pinned {cutsModal.card.name}</span>
              </div>
              <button
                ref={cutsCloseRef}
                onClick={() => setCutsModal(null)}
                className="rounded border border-line-strong px-2 py-1 text-xs text-ink hover:bg-surface-2"
              >
                Close
              </button>
            </div>
            <p className="mb-3 text-sm text-ink-muted">
              Your deck is at {mainTotal} cards. {cutsModal.card.name} is now locked from optimizer swaps.
              To stay at {formatRules.defaultMainboardSize}, consider trimming the weakest / most redundant
              non-pinned cards below. Nothing is removed automatically.
            </p>
            <div className="mb-3 space-y-1.5">
              {cutsModal.result.candidates.map((c) => (
                <div
                  key={c.card.oracleId}
                  className="flex items-center justify-between gap-2 rounded border border-line bg-surface-1/60 p-2"
                >
                  <div className="min-w-0">
                    <div className="truncate text-xs font-medium text-ink">
                      {c.cut}× {c.card.name}
                    </div>
                    <div className="truncate text-xs text-ink-subtle">{c.reason}</div>
                  </div>
                  <button
                    onClick={() => {
                      const remaining = entries.find(
                        (e) => e.card.oracleId === c.card.oracleId && e.board === "main"
                      );
                      if (remaining) {
                        withUndo(`Cut ${c.cut}× ${c.card.name}.`, () => setQuantity(c.card.oracleId, "main", Math.max(0, remaining.quantity - c.cut)));
                      }
                      setCutsModal((m) =>
                        m
                          ? { ...m, result: { ...m.result, candidates: m.result.candidates.filter((x) => x.card.oracleId !== c.card.oracleId) } }
                          : null
                      );
                    }}
                    className="shrink-0 rounded border border-danger/50 bg-danger/15 px-2 py-1 text-xs text-danger-ink hover:bg-danger/15"
                  >
                    Cut
                  </button>
                </div>
              ))}
            </div>
            <div className="rounded border border-line bg-surface-1/40 p-2 text-xs text-ink-muted">
              Curve consistency delta if you apply these cuts:{" "}
              <span className={cutsModal.result.curveDelta <= 0 ? "text-flame-light" : "text-ember-ink"}>
                {cutsModal.result.curveDelta <= 0 ? "improves" : "worsens"} by{" "}
                {Math.abs(cutsModal.result.curveDelta).toFixed(2)}
              </span>{" "}
              (curve deviation {cutsModal.result.curveBefore.toFixed(2)} →{" "}
              {cutsModal.result.curveAfter.toFixed(2)}; lower is better).
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
