import { useMemo, type ReactNode } from "react";
import { useDeckStore } from "../store/deckStore";
import { detectArchetype } from "../lib/archetype";
import { ManaCurveChart } from "./ManaCurveChart";
import { ManaBasePanel } from "./ManaBasePanel";
import { ArchetypePanel } from "./ArchetypePanel";
import { ValidationPanel } from "./ValidationPanel";
import { GamePlanSummary } from "./GamePlanSummary";
import { ConsistencyPanel } from "./ConsistencyPanel";
import { ManaPip } from "./ui/brand";
import { IconAlert, IconCheck } from "./ui/icons";
import type { ManaColor } from "../lib/types";

const ERROR_RULES = new Set(["MIN_60", "MAX_COPIES", "NOT_LEGAL", "BANNED", "SIDE_SIZE"]);
const SECTIONS = [
  { id: "legality", title: "Legality" },
  { id: "curve", title: "Mana curve" },
  { id: "mana", title: "Mana base" },
  { id: "odds", title: "Opening hand odds" },
  { id: "plan", title: "Game plan" },
  { id: "archetype", title: "Archetype and roles" },
] as const;

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={`health-${id}`} aria-labelledby={`health-${id}-h`} className="scroll-mt-4 space-y-3 border-t hairline pt-4">
      <h3 id={`health-${id}-h`} className="text-sm font-semibold text-parchment">{title}</h3>
      {children}
    </section>
  );
}

/** One scrollable "Deck health" view: a short summary first, every detailed check below. */
export function DeckHealthPanel() {
  const entries = useDeckStore((s) => s.entries);
  const validation = useDeckStore((s) => s.validation);
  const main = useMemo(() => entries.filter((e) => e.board === "main"), [entries]);
  const stats = useMemo(() => {
    const lands = main.filter((e) => e.card.typeLine.includes("Land")).reduce((n, e) => n + e.quantity, 0);
    const spells = main.filter((e) => !e.card.typeLine.includes("Land"));
    const spellCount = spells.reduce((n, e) => n + e.quantity, 0);
    const avgMV = spellCount ? spells.reduce((s, e) => s + e.card.cmc * e.quantity, 0) / spellCount : null;
    const colors = new Map<ManaColor, number>();
    for (const e of main) for (const c of JSON.parse(e.card.colorIdentityJson || "[]") as ManaColor[]) colors.set(c, (colors.get(c) ?? 0) + e.quantity);
    return { lands, spellCount, avgMV, colors: [...colors.entries()].sort((a, b) => b[1] - a[1]).map(([c]) => c) };
  }, [main]);
  const detection = useMemo(() => detectArchetype(entries), [entries]);

  if (main.length === 0) {
    return (
      <div className="panel p-5 text-sm text-ink-muted">
        <p className="font-medium text-ink">Nothing to check yet.</p>
        <p className="mt-1">Generate a deck or add cards, and the health check appears here: legality, curve, mana and opening-hand odds.</p>
      </div>
    );
  }

  const errors = validation.violations.filter((v) => ERROR_RULES.has(v.rule));
  const warnings = validation.violations.filter((v) => !ERROR_RULES.has(v.rule));

  return (
    <div className="space-y-4">
      <section aria-label="Deck health summary" className="panel space-y-3 p-4">
        <div className={`flex items-center gap-2 text-base font-semibold ${validation.legal ? "text-flame-light" : "text-danger-ink"}`}>
          {validation.legal ? <IconCheck size={18} /> : <IconAlert size={18} />}
          {validation.legal ? "Legal in Standard" : `Not legal yet: ${errors.length || validation.violations.length} problem${(errors.length || validation.violations.length) === 1 ? "" : "s"}`}
        </div>
        <dl className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
          <div className="rounded-lg bg-abyss-2/70 p-2"><dt className="text-xs text-ink-subtle">Main deck</dt><dd className="tabular-nums text-ink">{validation.mainCount} / 60</dd></div>
          <div className="rounded-lg bg-abyss-2/70 p-2"><dt className="text-xs text-ink-subtle">Lands</dt><dd className="tabular-nums text-ink">{stats.lands}</dd></div>
          <div className="rounded-lg bg-abyss-2/70 p-2"><dt className="text-xs text-ink-subtle">Average cost</dt><dd className="tabular-nums text-ink">{stats.avgMV === null ? "n/a" : stats.avgMV.toFixed(2)}</dd></div>
          <div className="rounded-lg bg-abyss-2/70 p-2"><dt className="text-xs text-ink-subtle">Plays like</dt><dd className="flex items-center gap-1 text-ink">{detection.archetype}{stats.colors.map((c) => <ManaPip key={c} color={c} size={16} />)}</dd></div>
        </dl>
        {(errors.length > 0 || warnings.length > 0) && (
          <ul className="space-y-1 text-sm" aria-label="Key warnings">
            {[...errors, ...warnings].slice(0, 3).map((v) => (
              <li key={v.rule + v.message} className={`flex items-start gap-2 ${ERROR_RULES.has(v.rule) ? "text-danger-ink" : "text-ember-ink"}`}>
                <IconAlert size={14} className="mt-0.5 shrink-0" />{v.message}
              </li>
            ))}
          </ul>
        )}
        <nav aria-label="Deck health sections" className="flex flex-wrap gap-1 pt-1">
          {SECTIONS.map((s) => (
            <a key={s.id} href={`#health-${s.id}`} className="inline-flex min-h-[32px] items-center rounded-full border border-line px-3 text-xs text-ink-muted hover:border-line-strong hover:text-ink">{s.title}</a>
          ))}
        </nav>
      </section>

      <Section id="legality" title="Legality"><ValidationPanel /></Section>
      <Section id="curve" title="Mana curve"><ManaCurveChart /></Section>
      <Section id="mana" title="Mana base"><ManaBasePanel /></Section>
      <Section id="odds" title="Opening hand odds"><ConsistencyPanel /></Section>
      <Section id="plan" title="Game plan"><GamePlanSummary /></Section>
      <Section id="archetype" title="Archetype and roles"><ArchetypePanel /></Section>
    </div>
  );
}
