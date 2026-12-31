import type { ReactNode } from "react";
import type { AppView } from "../App";
import { BrandMark } from "./ui/brand";

interface Props {
  view: AppView;
  onViewChange: (v: AppView) => void;
  /** Hidden during first-time setup, when there is nowhere to go yet. */
  showNav?: boolean;
  /** Card-data status pill (rendered by the app so it can open the library). */
  status?: ReactNode;
}

/** Large-screen destinations. Smaller screens use the bottom bar instead. */
const DESTINATIONS: { id: AppView; label: string; key?: string }[] = [
  { id: "home", label: "Home", key: "H" },
  { id: "build", label: "Build", key: "B" },
  { id: "test", label: "Test", key: "T" },
  { id: "settings", label: "Settings" },
];

export function Header({ view, onViewChange, showNav = true, status }: Props) {
  return (
    <header className="relative flex h-[59px] shrink-0 items-center justify-between gap-3 border-b hairline bg-abyss-2/90 px-3 sm:px-4">
      <button
        type="button"
        onClick={() => onViewChange("home")}
        aria-current={view === "home" ? "page" : undefined}
        className="flex min-h-[36px] min-w-0 items-center gap-2.5 rounded-lg pr-1 text-left hover:opacity-90"
        title="Home (H)"
      >
        <BrandMark size={30} />
        <span className="min-w-0">
          <span className="block truncate font-display-caps text-[15px] text-parchment">Enduring Tenacity</span>
          <span className="hidden text-xs leading-tight text-ink-muted sm:block">Deck workshop</span>
        </span>
        <span className="sr-only">Home</span>
      </button>
      {showNav && (
        <nav aria-label="Primary" className="ml-4 hidden h-full flex-1 lg:block">
          <ul className="flex h-full gap-1">
            {DESTINATIONS.map(({ id, label, key }) => {
              const on = view === id || (id === "settings" && view === "activity");
              return (
                <li key={id}>
                  <button
                    type="button"
                    onClick={() => onViewChange(id)}
                    aria-current={on ? "page" : undefined}
                    title={key ? `${label} (${key})` : undefined}
                    className={`h-full border-b-2 px-4 text-sm font-medium transition-colors ${on ? "border-gold text-gold" : "border-transparent text-ink-muted hover:text-ink"}`}
                  >
                    {label}
                  </button>
                </li>
              );
            })}
          </ul>
        </nav>
      )}
      <div className="flex shrink-0 items-center justify-end">{status}</div>
    </header>
  );
}
