import { useRef, type KeyboardEvent, type ReactNode } from "react";

export interface TabItem<T extends string> {
  id: T;
  label: ReactNode;
  /** Accessible name when `label` is not plain text. */
  ariaLabel?: string;
  badge?: ReactNode;
  icon?: ReactNode;
}

interface Props<T extends string> {
  items: TabItem<T>[];
  value: T;
  onChange: (id: T) => void;
  label: string;
  /** Prefix for tab/tabpanel ids: tab = `${idPrefix}-tab-${id}`, panel = `${idPrefix}-panel-${id}`. */
  idPrefix: string;
  variant?: "underline" | "segmented" | "bottom";
  className?: string;
}

/** WAI-ARIA tablist with roving tabindex and Arrow/Home/End keyboard support. */
export function Tabs<T extends string>({ items, value, onChange, label, idPrefix, variant = "underline", className = "" }: Props<T>) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const onKey = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const last = items.length - 1;
    const next = e.key === "ArrowRight" || e.key === "ArrowDown" ? (i === last ? 0 : i + 1)
      : e.key === "ArrowLeft" || e.key === "ArrowUp" ? (i === 0 ? last : i - 1)
      : e.key === "Home" ? 0 : e.key === "End" ? last : -1;
    if (next < 0) return;
    e.preventDefault();
    onChange(items[next].id);
    refs.current[next]?.focus();
  };
  const wrap = variant === "segmented"
    ? "inline-flex gap-1 rounded-xl border border-line bg-abyss-2/80 p-1"
    : variant === "bottom" ? "grid w-full" : "flex gap-1 border-b border-line";
  return (
    <div role="tablist" aria-label={label} className={`${wrap} ${className}`}
      style={variant === "bottom" ? { gridTemplateColumns: `repeat(${items.length}, minmax(0, 1fr))` } : undefined}>
      {items.map((t, i) => {
        const on = t.id === value;
        const cls = variant === "segmented"
          ? `min-h-[36px] rounded-lg px-3.5 text-sm font-medium transition-colors ${on ? "bg-surface-2 text-gold shadow-[inset_0_0_0_1px_rgb(var(--c-gold)/0.35)]" : "text-ink-muted hover:bg-surface-1 hover:text-ink"}`
          : variant === "bottom"
          ? `flex min-h-[56px] flex-col items-center justify-center gap-0.5 text-[11px] font-medium ${on ? "text-gold" : "text-ink-subtle hover:text-ink"}`
          : `-mb-px min-h-[36px] border-b-2 px-3 text-sm font-medium transition-colors ${on ? "border-gold text-gold" : "border-transparent text-ink-muted hover:text-ink"}`;
        return (
          <button
            key={t.id}
            ref={(el) => { refs.current[i] = el; }}
            type="button"
            role="tab"
            id={`${idPrefix}-tab-${t.id}`}
            aria-selected={on}
            aria-controls={`${idPrefix}-panel-${t.id}`}
            aria-label={t.ariaLabel}
            tabIndex={on ? 0 : -1}
            onClick={() => onChange(t.id)}
            onKeyDown={(e) => onKey(e, i)}
            className={`inline-flex items-center justify-center gap-2 whitespace-nowrap ${cls}`}
          >
            {t.icon}
            <span>{t.label}</span>
            {t.badge}
          </button>
        );
      })}
    </div>
  );
}

export function TabPanel({ idPrefix, id, active, children, className = "" }: { idPrefix: string; id: string; active: boolean; children: ReactNode; className?: string }) {
  return (
    <div role="tabpanel" id={`${idPrefix}-panel-${id}`} aria-labelledby={`${idPrefix}-tab-${id}`} hidden={!active} className={className}>
      {children}
    </div>
  );
}
