import { useMemo } from "react";
import { ARCHETYPE_BENCHMARKS, getRoleComposition, type ArchetypeDetectionResult, type RoleComposition } from "../../lib/archetype";
import { assignRoles } from "../../lib/roles";
import { inferPrimaryAxes, buildSynergyProfile } from "../../lib/generator/synergyModel";
import { THEME_ID_TO_LABEL } from "../../lib/archetypeVocab";
import { scoreDeck } from "../../lib/scoring";
import type { DeckEntry } from "../../lib/legality";
import { PLANS } from "../../lib/gamePlan";

const COLOR_NAME: Record<string, string> = { W: "White", U: "Blue", B: "Black", R: "Red", G: "Green" };
const ROLE_LABELS: Array<{ key: keyof RoleComposition; label: string }> = [
  { key: "threats", label: "Threats" },
  { key: "removal", label: "Removal" },
  { key: "boardWipes", label: "Sweepers" },
  { key: "counterspells", label: "Counterspells" },
  { key: "cardDraw", label: "Card draw" },
  { key: "ramp", label: "Ramp" },
];

/** Archetype, the plan in one paragraph, and role counts against what that archetype usually runs. */
export function GamePlanSection({ main, detection, colors }: { main: DeckEntry[]; detection: ArchetypeDetectionResult; colors: string[] }) {
  const comp = useMemo(() => getRoleComposition(main), [main]);
  const mechanics = useMemo(() => inferPrimaryAxes(main.map((e) => buildSynergyProfile(e.card))), [main]);
  const scores = useMemo(() => scoreDeck(main).slice(0, 5), [main]);
  const nonland = main.filter((e) => !e.card.typeLine.includes("Land"));
  const qty = nonland.reduce((s, e) => s + e.quantity, 0);
  const avg = qty ? nonland.reduce((s, e) => s + e.card.cmc * e.quantity, 0) / qty : 0;
  const threats = useMemo(
    () => main
      .filter((e) => assignRoles(e.card).some((r) => ["Beater", "EvasiveThreat", "Finisher", "ValueEngine"].includes(r)))
      .sort((a, b) => b.quantity - a.quantity || (a.card.edhrecRank ?? 99999) - (b.card.edhrecRank ?? 99999))
      .slice(0, 3)
      .map((e) => e.card.name),
    [main],
  );
  const plan = (PLANS[detection.archetype] ?? PLANS.Unknown)({
    color: colors.map((c) => COLOR_NAME[c] ?? c).join("/") || "Colorless",
    threats,
    avg: avg.toFixed(2),
  });
  const bench = ARCHETYPE_BENCHMARKS[detection.archetype] ?? {};

  return (
    <div className="space-y-5 text-sm">
      <div className="space-y-2">
        <p className="leading-relaxed text-ink">{plan}</p>
        {(detection.themes.length > 0 || mechanics.length > 0) && (
          <div className="flex flex-wrap gap-1.5">
            {detection.themes.map((t) => <span key={t.id} className="rounded-full bg-rose/20 px-2.5 py-0.5 text-xs text-rose">{THEME_ID_TO_LABEL[t.id]}</span>)}
            {mechanics
              .filter((m) => !detection.themes.some((t) => (THEME_ID_TO_LABEL[t.id] ?? "").toLowerCase().includes(m.toLowerCase())))
              .map((m) => <span key={m} className="rounded-full bg-surface-2 px-2.5 py-0.5 text-xs capitalize text-ink">{m}</span>)}
          </div>
        )}
        {detection.signals.length > 0 && (
          <ul className="space-y-0.5 text-xs text-ink-subtle">{detection.signals.map((s) => <li key={s}>{s}</li>)}</ul>
        )}
      </div>

      <div className="space-y-2">
        <div>
          <h4 className="text-sm font-semibold text-ink">Roles</h4>
          <p className="text-xs text-ink-subtle">
            {detection.archetype === "Unknown" ? "Card counts by job." : `Card counts by job, against a typical ${detection.archetype} deck.`}
          </p>
        </div>
        <ul className="space-y-1.5">
          {ROLE_LABELS.map(({ key, label }) => {
            const actual = comp[key] ?? 0;
            const target = bench[key] ?? 0;
            const low = target > 0 && actual < target * 0.75;
            return (
              <li key={key} className="flex items-center gap-3">
                <span className="w-28 shrink-0 text-ink-muted">{label}</span>
                <div className="h-2 flex-1 overflow-hidden rounded-full bg-surface-2">
                  <div className={`h-full rounded-full ${low ? "bg-ember" : "bg-gold"}`} style={{ width: `${Math.round((target > 0 ? Math.min(actual / target, 1) : actual > 0 ? 1 : 0) * 100)}%` }} />
                </div>
                <span className="w-20 text-right tabular-nums text-ink">{actual}{target > 0 && <span className="text-ink-subtle"> / {target}</span>}</span>
              </li>
            );
          })}
        </ul>
      </div>

      {scores.length > 0 && (
        <details className="rounded-lg border border-line">
          <summary className="cursor-pointer px-3 py-2 text-sm font-medium text-ink">Strongest cards by score</summary>
          <ul className="space-y-1 px-3 pb-3">
            {scores.map((s) => (
              <li key={s.card.id} className="flex items-center justify-between">
                <span className="text-ink">{s.card.name}</span>
                <span className="text-xs text-ink-muted tabular-nums">{s.grade} · {s.composite}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
