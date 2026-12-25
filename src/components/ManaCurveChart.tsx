import { useMemo } from "react";
import type { CurveSlot, ArchetypeCurveProfile } from "../lib/manaBase";
import { IDEAL_CURVES, buildManaCurve } from "../lib/manaBase";
import { useDeckStore } from "../store/deckStore";
import { detectArchetype } from "../lib/archetype";

interface Props {
  curve?: CurveSlot[];
  archetypeProfile?: ArchetypeCurveProfile;
  avgMV?: number;
}

const TYPE_COLORS: Record<string, string> = {
  creatures:     "rgb(var(--c-flame))",
  instants:      "rgb(var(--c-gold))",
  sorceries:     "rgb(var(--c-rose))",
  enchantments:  "rgb(var(--c-flame-deep))",
  artifacts:     "rgb(var(--c-ink-muted))",
  planeswalkers: "rgb(var(--c-ember))",
  other:         "rgb(var(--c-line-strong))"
};

const TYPE_KEYS = ["creatures", "instants", "sorceries", "enchantments", "artifacts", "planeswalkers", "other"] as const;
type TypeKey = (typeof TYPE_KEYS)[number];

function slotCount(slot: CurveSlot, key: TypeKey): number {
  return (slot as unknown as Record<TypeKey, number>)[key] ?? 0;
}

export function ManaCurveChart({ curve: propCurve, archetypeProfile: propProfile, avgMV: propAvgMV }: Props) {
  // When called with no props (Deck health view), derive from store
  const allEntries = useDeckStore((s) => s.entries);
  // Main deck only, so the numbers match Deck health (the sideboard is not part of the curve).
  const entries = useMemo(() => allEntries.filter((e) => e.board !== "side"), [allEntries]);

  const curve = useMemo<CurveSlot[]>(() => {
    if (propCurve) return propCurve;
    return buildManaCurve(entries);
  }, [propCurve, entries]);

  const archetypeProfile: ArchetypeCurveProfile = useMemo(() => {
    if (propProfile) return propProfile;
    const detection = detectArchetype(entries);
    const arch = detection.archetype.toLowerCase() as ArchetypeCurveProfile;
    return (arch in IDEAL_CURVES) ? arch : "midrange";
  }, [propProfile, entries]);

  const avgMV = useMemo<number>(() => {
    if (propAvgMV !== undefined) return propAvgMV;
    const nonlands = entries.filter((e) => !e.card.typeLine.includes("Land"));
    const total = nonlands.reduce((s, e) => s + e.quantity, 0);
    if (total === 0) return 0;
    return Math.round(
      (nonlands.reduce((s, e) => s + e.card.cmc * e.quantity, 0) / total) * 100
    ) / 100;
  }, [propAvgMV, entries]);

  const maxTotal      = useMemo(() => Math.max(...curve.map((s) => s.total), 1), [curve]);
  const totalNonlands = useMemo(() => curve.reduce((s, c) => s + c.total, 0), [curve]);
  const idealCurve    = IDEAL_CURVES[archetypeProfile];

  if (entries.length === 0 && !propCurve) {
    return (
      <div className="flex items-center justify-center py-8 text-xs text-ink-subtle">
        Add cards to see mana curve
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <span className="text-xs text-ink-subtle">Cards by mana value</span>
        <span className="text-xs text-ink-muted">
          Avg MV: <span className="text-ink font-mono">{avgMV.toFixed(2)}</span>
        </span>
      </div>

      <div className="flex items-end gap-1">
        {curve.map((slot) => {
          const ideal = idealCurve[slot.mv] ?? 0;
          const idealHeight = Math.round(ideal * totalNonlands);
          const barPct = slot.total / maxTotal;

          return (
            <div key={slot.mv} className="flex flex-col items-center flex-1 gap-0.5">
              <div className="relative w-full flex flex-col justify-end" style={{ height: "96px" }}>
                {/* Ideal curve marker */}
                <div
                  className="absolute left-0 right-0 border-t border-dashed border-line-strong opacity-50"
                  style={{ bottom: `${(idealHeight / maxTotal) * 96}px` }}
                />
                {/* Stacked bars by type */}
                <div
                  className="w-full flex flex-col-reverse"
                  style={{ height: `${barPct * 96}px`, minHeight: slot.total > 0 ? 2 : 0 }}
                >
                  {TYPE_KEYS.map((type) => {
                    const count = slotCount(slot, type);
                    if (!count) return null;
                    const typeHeight = (count / slot.total) * 100;
                    return (
                      <div
                        key={type}
                        style={{ height: `${typeHeight}%`, backgroundColor: TYPE_COLORS[type] }}
                        title={`${type}: ${count}`}
                        className="w-full rounded-sm"
                      />
                    );
                  })}
                </div>
              </div>
              <span className="text-xs text-ink-subtle">{slot.mv === 7 ? "7+" : slot.mv}</span>
              {slot.total > 0 && (
                <span className="text-xs text-ink font-mono">{slot.total}</span>
              )}
            </div>
          );
        })}
      </div>

      {/* Legend */}
      <div className="flex flex-wrap gap-2">
        {TYPE_KEYS.filter((t) => curve.some((s) => slotCount(s, t) > 0)).map((type) => (
          <div key={type} className="flex items-center gap-1">
            <div className="w-2 h-2 rounded-sm" style={{ backgroundColor: TYPE_COLORS[type] }} />
            <span className="text-xs text-ink-muted capitalize">{type}</span>
          </div>
        ))}
        <div className="flex items-center gap-1">
          <div className="w-4 h-0 border-t border-dashed border-line-strong" />
          <span className="text-xs text-ink-subtle capitalize">ideal ({archetypeProfile})</span>
        </div>
      </div>
    </div>
  );
}
