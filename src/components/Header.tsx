import type { ReactNode } from "react";
import type { AppView } from "../App";
import { BrandMark } from "./ui/brand";
import { useAppLog, unseenProblems } from "../lib/appLog";
import { IconFolder, IconHelp, IconLog } from "./ui/icons";

interface Props {
  view: AppView;
  onViewChange: (v: AppView) => void;
  /** Main-deck card count, shown on the Build step. */
  mainCount: number;
  /** Card-data status pill (rendered by the app so it can open the library). */
  status?: ReactNode;
  onHelp: () => void;
  onLog: () => void;
  /** Hide step navigation until card data exists. */
  showNav: boolean;
}

const STEPS: { id: AppView; num: string; label: string }[] = [
  { id: "build", num: "1", label: "Build" },
  { id: "test", num: "2", label: "Test" },
];

export function Header({ view, onViewChange, mainCount, status, onHelp, onLog, showNav }: Props) {
  const problems = unseenProblems(useAppLog());
  return (
    <header className="relative flex h-14 shrink-0 items-center gap-3 border-b hairline bg-abyss-2/90 px-3 sm:px-4">
      <div className="flex min-w-0 items-center gap-2.5">
        <button
          type="button"
          onClick={() => onViewChange("home")}
          aria-current={view === "home" ? "page" : undefined}
          className="flex min-h-[32px] min-w-0 items-center gap-2.5 rounded-lg pr-1 hover:opacity-90"
          title="Home (H)"
        >
          <BrandMark size={30} />
          <span className="font-display-caps sr-only truncate text-base text-parchment sm:not-sr-only">Enduring Tenacity</span>
          <span className="sr-only">Home</span>
        </button>
        <span className="hidden rounded-full border border-line-strong px-2 py-0.5 text-[11px] text-ink-muted xl:inline">Standard</span>
      </div>

      {showNav && (
        <nav aria-label="Steps" className="mx-auto hidden items-center gap-1 rounded-xl border border-line bg-abyss/80 p-1 lg:flex">
          {STEPS.map((s, i) => {
            const on = view === s.id;
            return (
              <span key={s.id} className="flex items-center">
                {i > 0 && <span aria-hidden="true" className="mx-1 h-px w-5 bg-line-strong" />}
                <button
                  type="button"
                  onClick={() => onViewChange(s.id)}
                  aria-current={on ? "page" : undefined}
                  className={`inline-flex min-h-[32px] items-center gap-2 rounded-lg px-3 text-sm font-medium transition-colors ${
                    on ? "bg-surface-2 text-gold" : "text-ink-muted hover:text-ink"}`}
                >
                  <span className={`grid h-5 w-5 place-items-center rounded-full text-[11px] font-semibold ${on ? "bg-gold text-on-accent" : "border border-line-strong text-ink-muted"}`}>{s.num}</span>
                  {s.label}
                  {s.id === "build" && <span className="tabular-nums text-xs text-ink-subtle">{mainCount}/60</span>}
                </button>
              </span>
            );
          })}
        </nav>
      )}

      <div className="ml-auto flex items-center gap-2">
        {status}
        {showNav && (
          <button
            type="button"
            onClick={() => onViewChange("decks")}
            aria-current={view === "decks" ? "page" : undefined}
            className={`btn-ghost text-sm ${view === "decks" ? "text-gold" : ""}`}
          >
            <IconFolder size={16} /><span className="hidden sm:inline">My decks</span><span className="sr-only sm:hidden">My decks</span>
          </button>
        )}
        <button type="button" onClick={onLog} className="btn-ghost relative h-8 w-8 px-0"
          aria-label={problems ? `Activity log, ${problems} new problem${problems === 1 ? "" : "s"}` : "Activity log"} title="Activity log (L)">
          <IconLog size={18} />
          {problems > 0 && <span aria-hidden="true" className="absolute -right-0.5 -top-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-danger px-1 text-[10px] font-bold leading-none text-white">{problems > 9 ? "9+" : problems}</span>}
        </button>
        <button type="button" onClick={onHelp} className="btn-ghost h-8 w-8 px-0" aria-label="Keyboard shortcuts and help" title="Keyboard shortcuts (?)">
          <IconHelp size={18} />
        </button>
      </div>
    </header>
  );
}
