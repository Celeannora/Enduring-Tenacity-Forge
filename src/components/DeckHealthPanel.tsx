import { useMemo, useState, type ReactNode } from "react";
import { useDeckStore } from "../store/deckStore";
import { detectArchetype } from "../lib/archetype";
import { getFormatRules } from "../lib/formats";
import { useConsistencyReport } from "../hooks/useConsistencyReport";
import { ValidationPanel } from "./ValidationPanel";
import { ManaSection } from "./health/ManaSection";
import { manaVerdict, gamePlanVerdict } from "../lib/healthVerdicts";
import { GamePlanSection } from "./health/GamePlanSection";
import { ManaPip } from "./ui/brand";
import { IconAlert, IconCheck } from "./ui/icons";
import type { ManaColor } from "../lib/types";

const ERROR_RULES = new Set(["MIN_60", "MAX_COPIES", "NOT_LEGAL", "BANNED", "SIDE_SIZE"]);

type Verdict = { ok: boolean; text: string } | null;

/** One collapsible category. The header carries the verdict so a closed section still says how it went. */
function Category({ id, title, verdict, defaultOpen, children }: { id: string; title: string; verdict: Verdict; defaultOpen: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section id={`health-${id}`} aria-labelledby={`health-${id}-h`} className="panel scroll-mt-4 overflow-hidden">
      <h3 id={`health-${id}-h`} className="m-0">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={`health-${id}-body`}
          onClick={() => setOpen((o) => !o)}
          className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left hover:bg-surface-2/40"
        >
          <span className="text-sm font-semibold text-parchment">{title}</span>
          <span className="flex items-center gap-2">
            {verdict ? (
              <span className={`flex items-center gap-1.5 text-xs ${verdict.ok ? "text-flame-light" : "text-ember-ink"}`}>
                {verdict.ok ? <IconCheck size={14} /> : <IconAlert size={14} />}
                {verdict.text}
              </span>
            ) : (
              <span className="text-xs text-ink-subtle">Checking…</span>
            )}
            <span aria-hidden className="text-ink-subtle">{open ? "▾" : "▸"}</span>
          </span>
        </button>
      </h3>
      {open && <div id={`health-${id}-body`} className="border-t hairline p-4">{children}</div>}
    </section>
  );
}

/**
 * Deck health: a summary card, then three questions in order — is it legal,
 * is the mana right, what's the plan. Each answers in its header; open one for detail.
 */
export function DeckHealthPanel() {
  const entries = useDeckStore((s) => s.entries);
  const validation = useDeckStore((s) => s.validation);
  const format = useDeckStore((s) => s.format);
  const rules = getFormatRules(format);
  const main = useMemo(() => entries.filter((e) => e.board === "main"), [entries]);
  const stats = useMemo(() => {
    const lands = main.filter((e) => e.card.typeLine.includes("Land")).reduce((n, e) => n + e.quantity, 0);
    const spells = main.filter((e) => !e.card.typeLine.includes("Land"));
    const spellCount = spells.reduce((n, e) => n + e.quantity, 0);
    const avgMV = spellCount ? spells.reduce((s, e) => s + e.card.cmc * e.quantity, 0) / spellCount : null;
    const colors = new Map<ManaColor, number>();
    for (const e of main) for (const c of JSON.parse(e.card.colorIdentityJson || "[]") as ManaColor[]) colors.set(c, (colors.get(c) ?? 0) + e.quantity);
    const total = main.reduce((n, e) => n + e.quantity, 0);
    return {
      lands,
      avgMV,
      colors: [...colors.entries()].filter(([, n]) => total === 0 || n / total >= 0.08).sort((a, b) => b[1] - a[1]).map(([c]) => c),
    };
  }, [main]);
  const detection = useMemo(() => detectArchetype(main), [main]);
  const report = useConsistencyReport();

  if (main.length === 0) {
    return (
      <div className="panel p-5 text-sm text-ink-muted">
        <p className="font-medium text-ink">Nothing to check yet.</p>
        <p className="mt-1">Generate a deck or add cards, and the health check appears here: legality, mana and the game plan.</p>
      </div>
    );
  }

  const errors = validation.violations.filter((v) => ERROR_RULES.has(v.rule));
  const problems = errors.length || validation.violations.length;
  const legalVerdict: Verdict = validation.legal
    ? { ok: true, text: `Legal in ${rules.label}` }
    : { ok: false, text: `${problems} problem${problems === 1 ? "" : "s"}` };
  const mana = report.status === "ready" ? manaVerdict(report.report) : report.status === "error" ? { ok: false, text: "Couldn't analyse" } : null;
  const plan = gamePlanVerdict(detection);

  return (
    <div className="space-y-3">
      <section aria-label="Deck health summary" className="panel space-y-3 p-4">
        <dl className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
          <div className="rounded-lg bg-abyss-2/70 p-2"><dt className="text-xs text-ink-subtle">Main deck</dt><dd className="tabular-nums text-ink">{validation.mainCount} / {rules.minMainboardSize}</dd></div>
          <div className="rounded-lg bg-abyss-2/70 p-2"><dt className="text-xs text-ink-subtle">Lands</dt><dd className="tabular-nums text-ink">{stats.lands}{report.status === "ready" && report.report.landVerdict !== "ok" && <span className="text-ink-subtle"> (≈{report.report.recommendedLands} suggested)</span>}</dd></div>
          <div className="rounded-lg bg-abyss-2/70 p-2"><dt className="text-xs text-ink-subtle">Average cost</dt><dd className="tabular-nums text-ink">{stats.avgMV === null ? "n/a" : stats.avgMV.toFixed(2)}</dd></div>
          <div className="rounded-lg bg-abyss-2/70 p-2"><dt className="text-xs text-ink-subtle">Plays like</dt><dd className="flex items-center gap-1 text-ink">{detection.archetype === "Unknown" ? "Unclear" : detection.archetype}{stats.colors.map((c) => <ManaPip key={c} color={c} size={16} />)}</dd></div>
        </dl>
        <p className="text-xs text-ink-subtle">Three checks below, in order. Each one answers in its header; open it for the detail.</p>
      </section>

      <Category id="legality" title="Legal?" verdict={legalVerdict} defaultOpen={!validation.legal}>
        <ValidationPanel />
      </Category>

      <Category id="mana" title="Mana and consistency" verdict={mana} defaultOpen={validation.legal}>
        {report.status === "ready" ? (
          <ManaSection report={report.report} main={main} />
        ) : report.status === "error" ? (
          <p className="text-sm text-danger-ink">{report.message}</p>
        ) : (
          <p className="text-sm text-ink-muted" role="status">Simulating 10,000 opening hands…</p>
        )}
      </Category>

      <Category id="plan" title="Game plan" verdict={plan} defaultOpen={false}>
        <GamePlanSection main={main} detection={detection} colors={stats.colors} />
      </Category>
    </div>
  );
}
