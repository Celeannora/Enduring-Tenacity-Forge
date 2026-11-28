import { useMemo, useState, type ReactNode } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { db } from "../../lib/db";
import { recommendDualLands, recommendLandCount } from "../../lib/manaBase";
import type { ConsistencyReport } from "../../lib/consistencyReport";
import type { DeckEntry } from "../../lib/legality";
import { ManaCurveChart } from "../ManaCurveChart";
import { ManaPip } from "../ui/brand";
import type { ManaColor } from "../../lib/types";

const pct = (n: number) => `${Math.round(n * 100)}%`;
const tone = (p: number, good = 0.85, ok = 0.7) => (p >= good ? "text-ink" : p >= ok ? "text-ember-ink" : "text-danger-ink");

function Sub({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <div className="space-y-2">
      <div>
        <h4 className="text-sm font-semibold text-ink">{title}</h4>
        {hint && <p className="text-xs text-ink-subtle">{hint}</p>}
      </div>
      {children}
    </div>
  );
}

export function ManaSection({ report, main }: { report: ConsistencyReport; main: DeckEntry[] }) {
  const landRec = useMemo(() => recommendLandCount(main), [main]);
  const { handStats: h } = report;
  return (
    <div className="space-y-6">
      <Sub title="Curve">
        <ManaCurveChart />
      </Sub>

      <Sub title="Land count" hint="Karsten's 2022 formula for 60-card decks: 19.59 + 1.90 × average mana value − 0.28 per cheap card-draw or ramp spell.">
        <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1">
          <p className="text-sm"><span className="text-2xl font-semibold tabular-nums text-ink">{report.landCount}</span> <span className="text-ink-muted">in the deck</span></p>
          <p className="text-sm"><span className="text-2xl font-semibold tabular-nums text-ink">{report.recommendedLands}</span> <span className="text-ink-muted">recommended</span></p>
          <p className={`text-sm font-medium ${report.landVerdict === "ok" ? "text-flame-light" : "text-ember-ink"}`}>
            {report.landVerdict === "ok" ? "Within one of the recommendation" : report.landVerdict === "low" ? "Add lands or lower the curve" : "Cut a land or add more expensive spells"}
          </p>
        </div>
        {landRec.adjustments.length > 0 && (
          <ul className="text-xs text-ink-subtle">
            {landRec.adjustments.map((a) => <li key={a}>{a}</li>)}
          </ul>
        )}
      </Sub>

      <Sub title="Hitting land drops" hint="Chance of having made every land drop by that turn (no mulligans). Turn 1 on the play sees 7 cards. Aggro decks only need the first two or three.">
        <div className="overflow-x-auto rounded-lg border border-line">
          <table className="w-full text-sm tabular-nums">
            <thead className="text-xs text-ink-muted">
              <tr className="border-b border-line">
                <th className="px-3 py-1.5 text-left font-medium">Lands by turn</th>
                <th className="px-3 py-1.5 text-right font-medium">On the play</th>
                <th className="px-3 py-1.5 text-right font-medium">On the draw</th>
                {report.recommendedLands !== report.landCount && <th className="px-3 py-1.5 text-right font-medium">With {report.recommendedLands} lands (play)</th>}
              </tr>
            </thead>
            <tbody>
              {report.landDrops.map((d) => (
                <tr key={d.turn} className="border-t border-line/60">
                  <td className="px-3 py-1.5">{d.turn} by turn {d.turn}</td>
                  <td className="px-3 py-1.5 text-right text-ink">{pct(d.play)}</td>
                  <td className="px-3 py-1.5 text-right text-ink">{pct(d.draw)}</td>
                  {report.recommendedLands !== report.landCount && <td className="px-3 py-1.5 text-right text-ink-muted">{pct(d.recommendedPlay)}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Sub>

      {report.colorSources.length > 0 && (
        <Sub title="Color sources" hint="Lands that make each color, against what Karsten's tables ask for (about 90% to cast the hardest card of that color on its turn).">
          <ul className="space-y-1.5">
            {report.colorSources.map((c) => {
              const short = c.have < c.need;
              return (
                <li key={c.color} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-sm">
                  <ManaPip color={c.color as ManaColor} size={18} />
                  <span className="tabular-nums text-ink">{c.have} of {c.need}</span>
                  <span className="text-xs text-ink-subtle">for {`{${c.color}}`.repeat(c.pips)} on turn {c.turn}</span>
                  {short && (
                    <span className={`text-xs ${c.landLimited ? "text-ink-muted" : "text-ember-ink"}`}>
                      {c.landLimited ? "Every land already makes this color; only more lands help." : `${Math.ceil(c.need - c.have)} more ${c.color} source${Math.ceil(c.need - c.have) === 1 ? "" : "s"} needed`}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        </Sub>
      )}

      <Sub title="Opening hands" hint={`${(10000).toLocaleString()} simulated seven-card hands. Counted as keepable with 2–5 lands, before mulligans.`}>
        <dl className="grid grid-cols-2 gap-2 text-center sm:grid-cols-4">
          {[
            ["Keepable", pct(h.keepRate), false],
            ["Lands per hand", String(h.avgLandsInHand), false],
            ["0–1 lands", pct(h.screwRate), h.screwRate > 0.22],
            ["5+ lands", pct(h.floodRate), h.floodRate > 0.15],
          ].map(([k, v, bad]) => (
            <div key={k as string} className="rounded-lg border border-line bg-surface-1 p-2">
              <dt className="text-xs text-ink-subtle">{k}</dt>
              <dd className={`text-base font-semibold tabular-nums ${bad ? "text-danger-ink" : "text-ink"}`}>{v}</dd>
            </div>
          ))}
        </dl>
      </Sub>

      <Sub title="Card by card" hint="Mana on time: chance of having enough lands on the card's turn, if you hold it. Seen by then: chance of drawing at least one copy by that turn. Only color shortfalls are flagged.">
        <div className="max-h-[28rem] overflow-auto rounded-lg border border-line">
          <table className="w-full text-sm tabular-nums">
            <thead className="sticky top-0 bg-surface-1 text-xs text-ink-muted">
              <tr>
                <th className="px-3 py-1.5 text-left font-medium">Card</th>
                <th className="hidden px-2 py-1.5 text-right font-medium sm:table-cell">Copies</th>
                <th className="px-2 py-1.5 text-right font-medium">Turn</th>
                <th className="px-2 py-1.5 text-right font-medium">Mana on time</th>
                <th className="px-2 py-1.5 text-right font-medium">Seen by then</th>
                <th className="px-2 py-1.5 text-left font-medium sm:px-3">Colors</th>
              </tr>
            </thead>
            <tbody>
              {report.castabilityRows.map((r) => (
                <tr key={r.cardName} className={`border-t border-line/60 ${r.flagged ? "bg-ember/10" : ""}`}>
                  <td className="max-w-[8rem] truncate px-3 py-1.5 sm:max-w-[14rem]" title={r.cardName}>{r.cardName}</td>
                  <td className="hidden px-2 py-1.5 text-right text-ink-muted sm:table-cell">{r.copies}</td>
                  <td className="px-2 py-1.5 text-right text-ink-muted">{r.naturalTurn}</td>
                  <td className={`px-2 py-1.5 text-right ${tone(r.probOnNaturalTurn)}`}>{pct(r.probOnNaturalTurn)}</td>
                  <td className="px-2 py-1.5 text-right text-ink-muted">{pct(r.probSeenByNaturalTurn)}</td>
                  <td className="px-2 py-1.5 text-xs sm:px-3">
                    {r.colorShort.filter((c) => !c.landLimited).length === 0
                      ? <span className="text-ink-subtle">OK</span>
                      : r.colorShort.filter((c) => !c.landLimited).map((c) => <span key={c.color} className="mr-2 text-ember-ink">{c.color} {c.have}/{c.need}</span>)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Sub>

      <DualLandSuggestions main={main} recommended={report.recommendedLands} colors={report.colorSources.map((c) => c.color)} />
    </div>
  );
}

function DualLandSuggestions({ main, recommended, colors }: { main: DeckEntry[]; recommended: number; colors: string[] }) {
  const [open, setOpen] = useState(false);
  if (colors.length < 2) return null;
  return (
    <details className="rounded-lg border border-line" onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary className="cursor-pointer px-3 py-2 text-sm font-medium text-ink">Dual lands for these colors</summary>
      {open && <DualList main={main} recommended={recommended} colors={colors} />}
    </details>
  );
}

function DualList({ main, recommended, colors }: { main: DeckEntry[]; recommended: number; colors: string[] }) {
  const lands = useLiveQuery(() => db.cards.filter((c) => c.typeLine.includes("Land")).toArray(), []) ?? [];
  const have = useMemo(() => new Set(main.map((e) => e.card.oracleId)), [main]);
  const duals = useMemo(
    () => recommendDualLands(lands, colors as ("W" | "U" | "B" | "R" | "G")[], recommended).filter((d) => !have.has(d.card.oracleId)).slice(0, 8),
    [lands, colors, recommended, have],
  );
  if (duals.length === 0) return <p className="px-3 pb-3 text-xs text-ink-subtle">No suggestions in the local card database.</p>;
  return (
    <ul className="space-y-1 px-3 pb-3">
      {duals.map((d) => (
        <li key={d.card.id} className="flex items-center justify-between gap-2 text-sm">
          <span className="text-ink">{d.card.name}</span>
          <span className="text-xs text-ink-subtle">{d.tierLabel}</span>
        </li>
      ))}
    </ul>
  );
}
