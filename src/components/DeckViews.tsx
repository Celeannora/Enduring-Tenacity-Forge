import type { DeckEntry } from "../lib/legality";
import { ManaText } from "./ui/ManaText";
import { IconClose, IconLock, IconPin } from "./ui/icons";

const CURVE_LABELS = ["0", "1", "2", "3", "4", "5", "6", "7+"];

const isLand = (entry: DeckEntry) => entry.card.typeLine.includes("Land");
const curveSlot = (entry: DeckEntry) => Math.min(7, Math.max(0, Math.floor(entry.card.cmc)));
const copies = (entries: DeckEntry[]) => entries.reduce((sum, e) => sum + e.quantity, 0);

/** Mana curve and land/spell split for the mainboard. */
export function DeckOverview({ entries }: { entries: DeckEntry[] }) {
  const main = entries.filter((e) => e.board === "main");
  const spells = main.filter((e) => !isLand(e));
  const counts = CURVE_LABELS.map((_, slot) => copies(spells.filter((e) => curveSlot(e) === slot)));
  const peak = Math.max(1, ...counts);
  const spellCount = copies(spells);
  const landCount = copies(main) - spellCount;
  const summary = CURVE_LABELS.map((label, i) => `${counts[i]} at ${label}`).join(", ");

  return (
    <div className="flex items-end gap-4 rounded-lg border border-line bg-surface-1/60 px-3 py-2">
      <div role="img" aria-label={`Mana curve: ${summary}`} className="flex flex-1 items-end gap-1">
        {counts.map((count, i) => (
          <div key={CURVE_LABELS[i]} className="flex flex-1 flex-col items-center text-xs leading-tight tabular-nums text-ink-muted">
            <span>{count || ""}</span>
            <span className="w-full rounded-t bg-gold/70" style={{ height: count ? Math.max(3, Math.round((count / peak) * 28)) : 1 }} />
            <span>{CURVE_LABELS[i]}</span>
          </div>
        ))}
      </div>
      <p className="shrink-0 text-right text-xs leading-relaxed text-ink-muted">
        <strong className="text-sm text-ink">{landCount}</strong> lands<br />
        <strong className="text-sm text-ink">{spellCount}</strong> spells
      </p>
    </div>
  );
}

export interface EntryActions {
  onIncrement: () => void;
  onDecrement: () => void;
  onRemove: () => void;
  onMove: () => void;
  onTogglePin: () => void;
  onToggleQuantityLock: () => void;
}

const ICON_BUTTON = "inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-ink-muted hover:bg-surface-3 hover:text-ink disabled:cursor-not-allowed disabled:opacity-35";

/** One deck entry as a compact row with every action visible. */
export function DeckEntryRow({ entry, pinned, atLimit, onCardClick, ...actions }: EntryActions & {
  entry: DeckEntry;
  pinned: boolean;
  atLimit: boolean;
  onCardClick?: (card: DeckEntry["card"]) => void;
}) {
  const { card, quantity, board } = entry;
  const canProtect = board === "main" && !isLand(entry);
  const destination = board === "main" ? "sideboard" : "main deck";
  return (
    <li className={`flex flex-wrap items-center gap-x-2 rounded-lg border px-1.5 py-0.5 ${pinned ? "border-ember/60 bg-ember/5" : "border-transparent hover:border-line hover:bg-surface-1"}`}>
      <div className="flex items-center" role="group" aria-label={`${card.name} quantity`}>
        <button type="button" className={ICON_BUTTON} onClick={actions.onDecrement} aria-label={`Remove one ${card.name}`}>−</button>
        <span className="w-6 text-center text-sm font-semibold tabular-nums text-ink">{quantity}</span>
        <button
          type="button"
          className={ICON_BUTTON}
          onClick={actions.onIncrement}
          disabled={atLimit}
          title={atLimit ? "You have the maximum number of copies" : undefined}
          aria-label={`Add one ${card.name}`}
        >+</button>
      </div>
      <button type="button" className="min-h-[36px] min-w-[120px] flex-1 truncate text-left text-sm text-ink hover:text-gold" onClick={() => onCardClick?.(card)} title={card.name}>
        {card.name}
      </button>
      {card.manaCost && <span className="shrink-0"><ManaText text={card.manaCost} size={18} /></span>}
      <div className="ml-auto flex items-center">
        {canProtect && (
          <>
            <button type="button" className={`${ICON_BUTTON} ${entry.quantityLocked ? "text-flame-light" : ""}`} aria-pressed={!!entry.quantityLocked} onClick={actions.onToggleQuantityLock} title="Keep this exact number of copies when generating" aria-label={`Lock quantity of ${card.name}`}>
              <IconLock size={14} />
            </button>
            <button type="button" className={`${ICON_BUTTON} ${pinned ? "text-ember-ink" : ""}`} aria-pressed={pinned} onClick={actions.onTogglePin} title="Stop the optimizer from swapping this card" aria-label={`Pin ${card.name}`}>
              <IconPin size={14} />
            </button>
          </>
        )}
        <button type="button" className={ICON_BUTTON} onClick={actions.onMove} title={`Move to ${destination}`} aria-label={`Move ${card.name} to ${destination}`}>⇄</button>
        <button type="button" className={`${ICON_BUTTON} hover:text-danger-ink`} onClick={actions.onRemove} title="Remove all copies" aria-label={`Remove all copies of ${card.name}`}>
          <IconClose size={14} />
        </button>
      </div>
    </li>
  );
}

/** Cards in columns by mana value, with lands last. */
export function DeckCurveView({ entries, onCardClick }: { entries: DeckEntry[]; onCardClick?: (card: DeckEntry["card"]) => void }) {
  const columns = [
    ...CURVE_LABELS.map((label, slot) => ({ label: `${label} mana`, entries: entries.filter((e) => !isLand(e) && curveSlot(e) === slot) })),
    { label: "Lands", entries: entries.filter(isLand) },
  ].filter((column) => column.entries.length > 0);

  return (
    <div className="flex gap-2 overflow-x-auto pb-2">
      {columns.map((column) => (
        <section key={column.label} className="w-36 shrink-0 space-y-1.5">
          <h3 className="flex justify-between border-b border-line pb-1 text-xs font-semibold text-ink-muted">
            <span>{column.label}</span><span className="tabular-nums">{copies(column.entries)}</span>
          </h3>
          {column.entries.map((entry) => (
            <button
              key={entry.card.oracleId}
              type="button"
              onClick={() => onCardClick?.(entry.card)}
              className="block w-full rounded-md border border-line bg-surface-1 px-2 py-1.5 text-left text-sm text-ink hover:border-gold/70"
            >
              <span className="font-semibold tabular-nums text-gold">{entry.quantity}×</span> {entry.card.name}
            </button>
          ))}
        </section>
      ))}
    </div>
  );
}
