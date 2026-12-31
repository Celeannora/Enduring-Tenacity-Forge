const SHORTCUTS = [
  { key: "?",       desc: "Go to keyboard shortcuts (Settings)" },
  { key: "S",       desc: "Focus card search" },
  { key: "N",       desc: "New deck" },
  { key: "Ctrl+S",  desc: "Save current deck" },
  { key: "H",       desc: "Home" },
  { key: "L",       desc: "Go to activity log" },
  { key: "B",       desc: "Step 1: Build" },
  { key: "T",       desc: "Step 2: Test" },
  { key: "M",       desc: "Saved decks (Deck tab)" },
  { key: "[ / ]",   desc: "Prev / next panel on small screens" },
  { key: "Esc",     desc: "Close overlays" },
] as const;

/** Keyboard shortcut reference, embedded in Settings. */
export function KeyboardShortcutsPanel() {
  return (
    <ul className="space-y-2">
      {SHORTCUTS.map(s => (
        <li key={s.key} className="flex items-center justify-between gap-4">
          <kbd className="rounded bg-surface-2 px-2 py-0.5 font-mono text-xs text-ink border border-line-strong">
            {s.key}
          </kbd>
          <span className="text-right text-xs text-ink-muted">{s.desc}</span>
        </li>
      ))}
    </ul>
  );
}
