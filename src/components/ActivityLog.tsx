import { useEffect, useMemo, useRef, useState } from "react";
import { clearLog, formatLog, LOG_SOURCES, markLogSeen, useAppLog, type LogEntry, type LogLevel, type LogSource } from "../lib/appLog";
import { IconClose, IconDownload } from "./ui/icons";

const LEVEL_STYLE: Record<LogLevel, { label: string; cls: string }> = {
  info: { label: "Info", cls: "border-line-strong text-ink-muted" },
  success: { label: "Done", cls: "border-flame/50 text-flame" },
  warn: { label: "Warning", cls: "border-ember/60 text-ember-ink" },
  error: { label: "Problem", cls: "border-danger/60 text-danger-ink" },
};

type Filter = "all" | "problems";

function time(at: number) {
  return new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" });
}

/** Everything the app has done this session and before, newest first. */
export function ActivityLog({ onClose }: { onClose: () => void }) {
  const all = useAppLog();
  const [filter, setFilter] = useState<Filter>("all");
  const [source, setSource] = useState<LogSource | "any">("any");
  const [copied, setCopied] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => { markLogSeen(); closeRef.current?.focus(); }, []);
  useEffect(() => { markLogSeen(); }, [all.length]);

  const shown = useMemo(() => {
    const list = all.filter(e =>
      (filter === "all" || e.level === "error" || e.level === "warn") &&
      (source === "any" || e.source === source));
    return [...list].reverse();
  }, [all, filter, source]);

  const present = useMemo(() => new Set(all.map(e => e.source)), [all]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(formatLog(all));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch { /* clipboard blocked */ }
  };
  const download = () => {
    const blob = new Blob([formatLog(all)], { type: "text/plain" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `enduring-tenacity-log-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.txt`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-abyss/60" onClick={onClose}>
      <aside
        role="dialog"
        aria-modal="true"
        aria-labelledby="activity-log-title"
        className="flex h-full w-full max-w-xl flex-col border-l border-line-strong bg-surface-1 shadow-2xl"
        onClick={e => e.stopPropagation()}
        onKeyDown={e => { if (e.key === "Escape") onClose(); }}
      >
        <header className="flex items-start justify-between gap-3 border-b hairline p-4">
          <div>
            <h2 id="activity-log-title" className="text-base font-semibold text-ink">Activity log</h2>
            <p className="text-xs text-ink-muted">What the app has been doing. Copy it into a bug report if something goes wrong.</p>
          </div>
          <button ref={closeRef} type="button" className="btn-ghost h-8 w-8 px-0" onClick={onClose} aria-label="Close activity log">
            <IconClose size={16} />
          </button>
        </header>

        <div className="flex flex-wrap items-center gap-2 border-b hairline px-4 py-3">
          <div role="radiogroup" aria-label="Show" className="flex rounded-lg border border-line p-0.5">
            {(["all", "problems"] as const).map(f => (
              <button key={f} type="button" role="radio" aria-checked={filter === f} onClick={() => setFilter(f)}
                className={`min-h-[32px] rounded-md px-3 text-xs font-medium ${filter === f ? "bg-surface-2 text-gold" : "text-ink-muted hover:text-ink"}`}>
                {f === "all" ? "Everything" : "Problems only"}
              </button>
            ))}
          </div>
          <label className="sr-only" htmlFor="log-source">Area</label>
          <select id="log-source" className="field w-auto min-h-[32px] py-1 text-xs" value={source} onChange={e => setSource(e.target.value as LogSource | "any")}>
            <option value="any">All areas</option>
            {LOG_SOURCES.filter(s => present.has(s.id)).map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
          </select>
          <div className="ml-auto flex gap-1">
            <button type="button" className="btn-ghost text-xs" onClick={copy}>{copied ? "Copied" : "Copy"}</button>
            <button type="button" className="btn-ghost text-xs" onClick={download}><IconDownload size={14} /> Save</button>
            <button type="button" className="btn-ghost text-xs" onClick={() => clearLog()}>Clear</button>
          </div>
        </div>

        <ol className="min-h-0 flex-1 overflow-y-auto px-4 py-2" aria-live="polite">
          {shown.length === 0 && <li className="py-10 text-center text-sm text-ink-muted">Nothing to show yet.</li>}
          {shown.map(e => <Row key={e.id} e={e} />)}
        </ol>
      </aside>
    </div>
  );
}

function Row({ e }: { e: LogEntry }) {
  const lv = LEVEL_STYLE[e.level];
  const src = LOG_SOURCES.find(s => s.id === e.source)?.label ?? e.source;
  return (
    <li className="flex gap-3 border-b hairline py-2.5 last:border-b-0">
      <time className="shrink-0 whitespace-nowrap pt-0.5 text-[11px] tabular-nums text-ink-subtle" dateTime={new Date(e.at).toISOString()} title={new Date(e.at).toLocaleString()}>
        {time(e.at)}
      </time>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className={`rounded border px-1.5 text-[10px] font-semibold uppercase tracking-wide ${lv.cls}`}>{lv.label}</span>
          <span className="text-[11px] text-ink-subtle">{src}</span>
        </div>
        <p className="mt-0.5 break-words text-sm text-ink">{e.message}</p>
        {e.detail && <p className="mt-0.5 break-words font-mono text-[11px] text-ink-muted">{e.detail}</p>}
      </div>
    </li>
  );
}
