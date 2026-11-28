import { useEffect, useMemo, type ReactNode } from "react";
import { useDeckStore } from "../store/deckStore";
import { BrandMark, ManaPip } from "./ui/brand";
import { IconArrowRight, IconDeck, IconFlask, IconFolder, IconSearch, IconSparkle } from "./ui/icons";
import type { ManaColor } from "../lib/types";

const WUBRG: ManaColor[] = ["W", "U", "B", "R", "G"];

interface Props {
  onGenerate: () => void;
  onScratch: () => void;
  onImport: () => void;
  onContinue: () => void;
  onTest: () => void;
  onOpenSaved: (id: string) => void;
  onAllDecks: () => void;
}

function ActionCard({ icon, title, body, onClick, primary }: {
  icon: ReactNode; title: string; body: string; onClick: () => void; primary?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`group flex min-h-[148px] flex-col items-start gap-3 rounded-2xl border p-5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold ${
        primary
          ? "glimmer border-gold/70 bg-surface-1 hover:border-gold"
          : "border-line bg-surface-1/70 hover:border-line-strong hover:bg-surface-1"}`}
    >
      <span className={`grid h-10 w-10 place-items-center rounded-xl ${primary ? "bg-gold text-on-accent" : "bg-surface-2 text-flame"}`}>{icon}</span>
      <span className="flex w-full items-center justify-between gap-2">
        <span className={`text-base font-semibold ${primary ? "text-gold" : "text-ink"}`}>{title}</span>
        <IconArrowRight size={16} className="text-ink-subtle transition-transform group-hover:translate-x-0.5" />
      </span>
      <span className="text-sm leading-snug text-ink-muted">{body}</span>
    </button>
  );
}

/** Landing page: one clear choice of how to start, plus a way back into recent work. */
export function HomeView({ onGenerate, onScratch, onImport, onContinue, onTest, onOpenSaved, onAllDecks }: Props) {
  const deckName = useDeckStore(s => s.deckName);
  const entries = useDeckStore(s => s.entries);
  const activeDeckId = useDeckStore(s => s.activeDeckId);
  const mainCount = useDeckStore(s => s.validation.mainCount);
  const savedDecks = useDeckStore(s => s.savedDecks);
  const loadSavedDecks = useDeckStore(s => s.loadSavedDecks);

  useEffect(() => { void loadSavedDecks(); }, [loadSavedDecks]);

  const colors = useMemo(() => {
    const set = new Set<string>();
    for (const e of entries) {
      if (e.board !== "main") continue;
      try { for (const c of JSON.parse(e.card.colorsJson) as string[]) set.add(c); } catch { /* malformed colors: skip */ }
    }
    return WUBRG.filter(c => set.has(c));
  }, [entries]);

  const recent = savedDecks.filter(d => d.id !== activeDeckId).slice(0, 4);
  // Same-named decks are told apart by the time they were saved.
  const repeated = new Set(recent.map(d => d.name).filter((n, i, all) => all.indexOf(n) !== i));
  const hasCurrent = mainCount > 0;

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-10 px-4 py-10 sm:px-8 sm:py-14">
      <section className="flex flex-col items-center gap-4 text-center">
        <BrandMark size={64} />
        <h1 className="font-display-caps text-3xl text-parchment sm:text-4xl">Enduring Tenacity</h1>
        <p className="max-w-xl text-base text-ink-muted">
          Build a Standard deck, check it, and test it against the meta. Everything runs on this computer.
        </p>
      </section>

      {hasCurrent && (
        <section aria-labelledby="home-continue" className="panel flex flex-col gap-4 p-5 sm:flex-row sm:items-center">
          <div className="flex min-w-0 flex-1 items-center gap-4">
            <span className="grid h-12 w-12 shrink-0 place-items-center rounded-xl bg-surface-2 text-gold"><IconDeck size={22} /></span>
            <div className="min-w-0">
              <h2 id="home-continue" className="text-xs font-semibold uppercase tracking-wide text-ink-subtle">Continue where you left off</h2>
              <p className="truncate text-lg font-semibold text-ink">{deckName || "Untitled deck"}</p>
              <p className="flex items-center gap-2 text-sm text-ink-muted">
                <span className="flex gap-1">{colors.map(c => <ManaPip key={c} color={c} size={16} />)}</span>
                <span className="tabular-nums">{mainCount}/60 cards</span>
                <span>{mainCount >= 60 ? "· Ready to test" : `· ${60 - mainCount} to go`}</span>
              </p>
            </div>
          </div>
          <div className="flex shrink-0 gap-2">
            <button type="button" className="btn-secondary" onClick={onContinue}>Open deck</button>
            {mainCount >= 60 && (
              <button type="button" className="btn-secondary" onClick={onTest}><IconFlask size={16} /> Test it</button>
            )}
          </div>
        </section>
      )}

      <section aria-labelledby="home-start" className="flex flex-col gap-4">
        <h2 id="home-start" className="text-sm font-semibold text-ink">{hasCurrent ? "Or start a new deck" : "How do you want to start?"}</h2>
        <div className="grid gap-4 md:grid-cols-3">
          <ActionCard primary icon={<IconSparkle size={20} />} title="Generate a deck" body="Pick colors and a play style. The generator builds all 60 cards for you." onClick={onGenerate} />
          <ActionCard icon={<IconSearch size={20} />} title="Build from scratch" body="Search every Standard card and add them yourself." onClick={onScratch} />
          <ActionCard icon={<IconFolder size={20} />} title="Import a deck list" body="Paste a list from Arena, MTGO or a website." onClick={onImport} />
        </div>
      </section>

      {recent.length > 0 && (
        <section aria-labelledby="home-recent" className="flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <h2 id="home-recent" className="text-sm font-semibold text-ink">Recent decks</h2>
            <button type="button" className="btn-ghost text-sm" onClick={onAllDecks}>All decks</button>
          </div>
          <ul className="grid gap-2 sm:grid-cols-2">
            {recent.map(d => {
              const n = Object.values(d.mainboard).reduce((a, b) => a + b, 0);
              return (
                <li key={d.id}>
                  <button
                    type="button"
                    onClick={() => onOpenSaved(d.id)}
                    className="flex min-h-[56px] w-full items-center justify-between gap-3 rounded-xl border border-line bg-surface-1/60 px-4 text-left hover:border-line-strong"
                  >
                    <span className="truncate text-sm font-medium text-ink">{d.name || "Untitled deck"}</span>
                    <span className="shrink-0 text-xs tabular-nums text-ink-muted">{n}/60 · {repeated.has(d.name)
                      ? new Date(d.updatedAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
                      : new Date(d.updatedAt).toLocaleDateString()}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}
