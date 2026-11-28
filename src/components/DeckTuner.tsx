import { useEffect, useMemo, useState } from "react";
import type { MatchupOutcome } from "../lib/engine";
import type { DeckEntry } from "../lib/legality";
import { maxCopiesForCard } from "../lib/legality";
import type { CardRecord } from "../lib/types";
import {
  DEFAULT_TUNER_SETTINGS,
  analyzeGames,
  reportFromRuns,
  suggestChanges,
  type EvidenceRun,
  type CardPerf,
  type Strength,
  type Suggestion,
  type TunerSettings,
} from "../lib/feedback/deckFeedback";
import { useDeckStore } from "../store/deckStore";
import { deckSignature, useTestStore, type TrialChange } from "../store/testStore";
import { failedAdds, useEvidence } from "../lib/feedback/evidenceLedger";
import { findReplacements, type Replacement } from "../lib/feedback/replacements";
import { requestFillWithGenerator } from "../lib/uiIntent";
import { appLog } from "../lib/appLog";
import { IconChevron, IconLock, IconMinus, IconPlus } from "./ui/icons";

const SETTINGS_KEY = "etf-tuner-settings-v1";
const STRENGTHS: { id: Strength; label: string; blurb: string }[] = [
  { id: "cautious", label: "Cautious", blurb: "Only clear, repeated problems." },
  { id: "balanced", label: "Balanced", blurb: "A few changes with decent evidence." },
  { id: "bold", label: "Bold", blurb: "Acts on weaker leads. Retest after." },
];
const CONF_CLASS = { low: "text-ink-subtle", medium: "text-ember-ink", high: "text-flame-light" } as const;

function loadSettings(): TunerSettings {
  try {
    const v = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "null") as Partial<TunerSettings> | null;
    if (!v || typeof v !== "object") return DEFAULT_TUNER_SETTINGS;
    return {
      strength: STRENGTHS.some((s) => s.id === v.strength) ? v.strength! : DEFAULT_TUNER_SETTINGS.strength,
      weighting: v.weighting?.kind === "meta" || v.weighting?.kind === "equal" ? v.weighting : DEFAULT_TUNER_SETTINGS.weighting,
      allowLands: typeof v.allowLands === "boolean" ? v.allowLands : true,
      allowMoreCopies: typeof v.allowMoreCopies === "boolean" ? v.allowMoreCopies : true,
    };
  } catch { return DEFAULT_TUNER_SETTINGS; }
}

const pct = (n: number | null) => (n === null ? "n/a" : `${Math.round(n * 100)}%`);
const signed = (n: number) => (n > 0 ? `+${n}` : `${n}`);
const fmtImpact = (n: number | null) => (n === null ? "n/a" : `${n > 0 ? "+" : ""}${Math.round(n * 100)} pts`);

function Stepper({ value, onChange, min, max, label, disabled }: { value: number; onChange: (n: number) => void; min: number; max: number; label: string; disabled?: boolean }) {
  return (
    <span className="inline-flex items-center gap-1" role="group" aria-label={label}>
      <button type="button" className="btn-ghost h-8 w-8 px-0" aria-label={`${label}: one fewer`} disabled={disabled || value <= min} onClick={() => onChange(value - 1)}><IconMinus size={14} /></button>
      <span className={`w-7 text-center text-sm tabular-nums ${value > 0 ? "text-flame-light" : value < 0 ? "text-ember-ink" : "text-ink-subtle"}`} aria-live="polite">{value === 0 ? "0" : signed(value)}</span>
      <button type="button" className="btn-ghost h-8 w-8 px-0" aria-label={`${label}: one more`} disabled={disabled || value >= max} onClick={() => onChange(value + 1)}><IconPlus size={14} /></button>
    </span>
  );
}

interface UndoSnapshot { label: string; rows: { card: CardRecord; qty: number }[] }

/**
 * Turns recorded Forge games into deck changes: which cards underperformed,
 * which earned more copies, and whether the land count looks off. Every
 * suggestion is editable; nothing changes until "Apply".
 */
export function DeckTuner({ results, runs, protectedIds, mainEntries, running, onRetest, onTrial }: {
  results: readonly MatchupOutcome[];
  /** Stored evidence for this deck; pooled when present. */
  runs?: readonly EvidenceRun[];
  /** Seeds: never suggested as cuts. */
  protectedIds?: readonly string[];
  mainEntries: readonly DeckEntry[];
  running: boolean;
  onRetest: () => void;
  /** Test the planned changes head-to-head before applying them. */
  onTrial?: (changes: TrialChange[]) => void;
}) {
  const format = useDeckStore((s) => s.format);
  const pins = useDeckStore((s) => s.pins);
  const pinCard = useDeckStore((s) => s.pinCard);
  const unpinCard = useDeckStore((s) => s.unpinCard);
  const activeDeckId = useDeckStore((s) => s.activeDeckId);
  const setPendingChanges = useTestStore((s) => s.setPendingChanges);

  const [settings, setSettings] = useState<TunerSettings>(loadSettings);
  useEffect(() => {
    // Focus on one matchup is per-run, so only the general choices are remembered.
    const keep = settings.weighting.kind === "focus" ? { ...settings, weighting: { kind: "equal" as const } } : settings;
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(keep)); } catch { /* ignore */ }
  }, [settings]);
  // Drop a focus on a matchup that is no longer in the results.
  const focusId = settings.weighting.kind === "focus" ? settings.weighting.archetypeId : null;
  useEffect(() => {
    if (focusId && !results.some((r) => r.archetypeId === focusId)) setSettings((s) => ({ ...s, weighting: { kind: "equal" } }));
  }, [focusId, results]);

  const matchups = useMemo(() => results.map((o) => ({ archetypeId: o.archetypeId, name: o.name, metaShare: o.metaShare, games: o.run.gameRecords ?? [] })), [results]);
  const report = useMemo(
    () => (runs && runs.length > 0 ? reportFromRuns(runs, mainEntries, settings.weighting) : analyzeGames(matchups, mainEntries, settings.weighting)),
    [runs, matchups, mainEntries, settings.weighting],
  );
  const protect = useMemo(() => new Set(protectedIds ?? []), [protectedIds]);
  const byId = useMemo(() => new Map(mainEntries.map((e) => [e.card.oracleId, e])), [mainEntries]);
  const maxCopies = useMemo(() => (id: string) => { const e = byId.get(id); return e ? maxCopiesForCard(e.card, format) : 4; }, [byId, format]);
  const set = useMemo(() => suggestChanges(report, settings, maxCopies, pins, protect), [report, settings, maxCopies, pins, protect]);

  // New cards to try in place of each cut, from the local card database.
  const ev = useEvidence((s) => s.decks[activeDeckId]);
  const cutKey = set.suggestions.filter((x) => x.delta < 0 && x.kind !== "cutLand").map((x) => x.oracleId).join("|");
  const [replacements, setReplacements] = useState<Map<string, Replacement[]>>(new Map());
  const [picks, setPicks] = useState<Record<string, string>>({});
  useEffect(() => {
    const cutCards = cutKey ? cutKey.split("|").map((id) => byId.get(id)?.card).filter((c): c is CardRecord => !!c) : [];
    if (cutCards.length === 0) { setReplacements(new Map()); return; }
    let alive = true;
    void findReplacements(cutCards, mainEntries, { format, exclude: failedAdds(ev) })
      .then((m) => {
        if (!alive) return;
        setReplacements(m);
        setPicks(Object.fromEntries([...m].map(([id, list]) => [id, list[0]?.card.oracleId ?? ""])));
      })
      .catch((e) => appLog.warn("deck", "Could not look up replacement cards.", e));
    return () => { alive = false; };
  }, [cutKey, format]);

  // The plan: oracleId -> planned change. Reset to the suggestions whenever they change.
  const [plan, setPlan] = useState<Record<string, number>>({});
  const suggestionKey = set.suggestions.map((s) => `${s.oracleId}:${s.delta}`).join("|");
  useEffect(() => {
    const p: Record<string, number> = {};
    for (const s of set.suggestions) p[s.oracleId] = (p[s.oracleId] ?? 0) + s.delta;
    setPlan(p);
  }, [suggestionKey]);
  const [undo, setUndo] = useState<UndoSnapshot | null>(null);

  const mainCount = mainEntries.reduce((n, e) => n + e.quantity, 0);
  const planned = Object.entries(plan).filter(([, d]) => d !== 0);
  const afterPlan = mainCount + planned.reduce((n, [, d]) => n + d, 0);
  const target = mainCount >= 60 ? Math.max(60, mainCount) : 60;
  // Each cut's chosen replacement fills its slots, while slots are open.
  const newCards: { cutId: string; rep: Replacement; qty: number }[] = [];
  {
    let open = target - afterPlan;
    for (const sug of set.suggestions) {
      if (sug.delta >= 0 || open <= 0) continue;
      const pick = picks[sug.oracleId];
      const rep = replacements.get(sug.oracleId)?.find((r) => r.card.oracleId === pick);
      if (!rep) continue;
      const qty = Math.min(-(plan[sug.oracleId] ?? 0), open, maxCopiesForCard(rep.card, format));
      if (qty <= 0) continue;
      newCards.push({ cutId: sug.oracleId, rep, qty });
      open -= qty;
    }
  }
  const after = afterPlan + newCards.reduce((n, x) => n + x.qty, 0);
  const changeList = (): TrialChange[] => [
    ...planned.map(([id, d]) => ({ oracleId: id, name: byId.get(id)?.card.name ?? id, delta: d })),
    ...newCards.map((x) => ({ oracleId: x.rep.card.oracleId, name: x.rep.card.name, delta: x.qty, card: x.rep.card })),
  ];
  const limits = (id: string) => {
    const have = byId.get(id)?.quantity ?? 0;
    return { min: -(have - (pins[id] ?? 0)), max: maxCopies(id) - have };
  };
  const setDelta = (id: string, d: number) => {
    const { min, max } = limits(id);
    setPlan((p) => ({ ...p, [id]: Math.max(min, Math.min(max, d)) }));
  };

  const apply = () => {
    if (planned.length === 0 && newCards.length === 0) return;
    const store = useDeckStore.getState();
    const snap: UndoSnapshot = { label: "", rows: [] };
    const changes: string[] = [];
    const changeSet: { oracleId: string; name: string; delta: number }[] = [];
    for (const [id, d] of planned) {
      const e = byId.get(id);
      if (!e) continue;
      snap.rows.push({ card: e.card, qty: e.quantity });
      store.setQuantity(id, "main", e.quantity + d);
      changes.push(`${signed(d)} ${e.card.name}`);
      changeSet.push({ oracleId: id, name: e.card.name, delta: d });
    }
    for (const x of newCards) {
      store.addCard(x.rep.card, "main");
      useDeckStore.getState().setQuantity(x.rep.card.oracleId, "main", x.qty);
      snap.rows.push({ card: x.rep.card, qty: 0 });
      changes.push(`+${x.qty} ${x.rep.card.name}`);
      changeSet.push({ oracleId: x.rep.card.oracleId, name: x.rep.card.name, delta: x.qty });
    }
    snap.label = changes.join(", ");
    setUndo(snap);
    const nowMain = useDeckStore.getState().entries.filter((x) => x.board === "main");
    setPendingChanges({ deckId: activeDeckId, signature: deckSignature(nowMain), changes, changeSet });
    appLog.success("deck", `Applied ${changes.length} change${changes.length === 1 ? "" : "s"} from test results.`, snap.label);
  };
  const revert = () => {
    if (!undo) return;
    const store = useDeckStore.getState();
    for (const r of undo.rows) {
      const exists = useDeckStore.getState().entries.some((x) => x.board === "main" && x.card.oracleId === r.card.oracleId);
      if (!exists) store.addCard(r.card, "main");
      useDeckStore.getState().setQuantity(r.card.oracleId, "main", r.qty);
    }
    setPendingChanges(null);
    appLog.info("deck", "Undid the changes from test results.", undo.label);
    setUndo(null);
  };

  const focusOptions = results.filter((r) => (r.run.gameRecords?.length ?? 0) > 0);
  const weightingValue = settings.weighting.kind === "focus" ? `focus:${settings.weighting.archetypeId}` : settings.weighting.kind;
  const cards = [...report.cards].sort((a, b) => Number(a.isLand) - Number(b.isLand) || (a.impact ?? 0) - (b.impact ?? 0));
  const perf = new Map(report.cards.map((c) => [c.oracleId, c]));
  const outs = set.suggestions.filter((s) => s.delta < 0);
  const ins = set.suggestions.filter((s) => s.delta > 0);
  const [panel, setPanel] = useState<"none" | "options" | "cards">("none");
  const n = (x: number) => Math.round(x);
  const short = (s: Suggestion): string => {
    const c = perf.get(s.oracleId);
    if (s.kind === "addLand") return `Short on lands in ${n(report.lands.screw)} of ${n(report.lands.games)} games`;
    if (s.kind === "cutLand") return `Flooded in ${n(report.lands.flood)} of ${n(report.lands.games)} games`;
    if (!c) return s.reason;
    const parts = [c.cast > 0 ? `won ${n(c.winsWhenCast)} of ${n(c.cast)} when cast` : `never cast in ${n(c.drawn)} games`];
    if (s.delta < 0 && c.heldCastable >= 1) parts.push(`stuck in hand ${n(c.heldCastable)}×`);
    if (s.kind === "room") parts.push("makes room for a land");
    const t = parts.join(", ");
    return t[0].toUpperCase() + t.slice(1);
  };
  const outN = -planned.filter(([, d]) => d < 0).reduce((x, [, d]) => x + d, 0);
  const inN = planned.filter(([, d]) => d > 0).reduce((x, [, d]) => x + d, 0);

  const row = (s: Suggestion) => {
    const d = plan[s.oracleId] ?? 0;
    const { min, max } = limits(s.oracleId);
    const have = byId.get(s.oracleId)?.quantity ?? 0;
    return (
      <li key={s.id} className={`flex items-center gap-2 py-2 ${d === 0 ? "opacity-50" : ""}`} title={s.reason}>
        <div className="min-w-0 flex-1">
          <p className="text-sm leading-snug sm:truncate text-ink"><strong className="font-semibold">{s.name}</strong> <span className="text-xs tabular-nums text-ink-subtle">{have} → {have + d}</span></p>
          <p className="text-xs leading-snug sm:truncate text-ink-muted">{short(s)}<span className={`ml-1.5 ${CONF_CLASS[s.confidence]}`}>· {s.confidence === "high" ? "strong" : s.confidence === "medium" ? "some evidence" : "early"}</span></p>
        </div>
        <Stepper value={d} min={min} max={max} label={`Change for ${s.name}`} onChange={(v) => setDelta(s.oracleId, v)} />
      </li>
    );
  };

  return (
    <section aria-labelledby="tuner-title" className="panel p-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1">
          <h3 id="tuner-title" className="text-sm font-semibold text-parchment">3. Suggested changes</h3>
          <p className="text-xs text-ink-muted">
            From {report.gamesRaw} game{report.gamesRaw === 1 ? "" : "s"}{report.runs > 1 ? ` across ${report.runs} test runs of this deck` : ""}. Each card only counts games it was in the deck for.
            {protect.size > 0 && " Seed cards are never suggested as cuts."}
          </p>
        </div>
        {!undo && (
          <div role="radiogroup" aria-label="How much to change" className="inline-flex rounded-lg border border-line p-0.5">
            {STRENGTHS.map((s) => {
              const on = settings.strength === s.id;
              return (
                <button key={s.id} type="button" role="radio" aria-checked={on} title={s.blurb} onClick={() => setSettings((x) => ({ ...x, strength: s.id }))}
                  className={`min-h-[32px] rounded-md px-3 text-xs font-semibold ${on ? "bg-gold/15 text-gold" : "text-ink-muted hover:text-ink"}`}>
                  {s.label}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {undo ? (
        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-flame/40 bg-flame-deep/20 p-3 text-sm" role="status">
          <p className="w-full text-ink"><strong className="font-semibold text-flame-light">Applied:</strong> {undo.label}.</p>
          <button type="button" className="btn-primary" disabled={running} onClick={() => { setUndo(null); onRetest(); }}>Test the new version</button>
          {mainCount < target && <button type="button" className="btn-secondary" onClick={() => requestFillWithGenerator()}>Fill {target - mainCount} open slot{target - mainCount === 1 ? "" : "s"} with the generator</button>}
          <button type="button" className="btn-ghost" onClick={revert}>Undo</button>
        </div>
      ) : (
        <>
          {set.suggestions.length > 0 ? (
            <div className="mt-3 grid grid-cols-1 gap-x-6 md:grid-cols-2">
              <div>
                <p className="eyebrow border-b hairline pb-1">Take out {outN > 0 && `(${outN})`}</p>
                {outs.length ? <ul className="divide-y divide-line">{outs.map(row)}</ul>
                  : <p className="py-2 text-xs text-ink-subtle">Nothing.</p>}
              </div>
              <div className="mt-3 md:mt-0">
                <p className="eyebrow border-b hairline pb-1">Put in {inN + newCards.reduce((n, x) => n + x.qty, 0) > 0 && `(${inN + newCards.reduce((n, x) => n + x.qty, 0)})`}</p>
                {ins.length > 0 && <ul className="divide-y divide-line">{ins.map(row)}</ul>}
                {outs.some((o) => (replacements.get(o.oracleId)?.length ?? 0) > 0) && (
                  <ul className="divide-y divide-line" aria-label="New cards to try">
                    {outs.filter((o) => (replacements.get(o.oracleId)?.length ?? 0) > 0).map((o) => {
                      const list = replacements.get(o.oracleId)!;
                      const chosen = newCards.find((x) => x.cutId === o.oracleId);
                      const pick = list.find((r) => r.card.oracleId === picks[o.oracleId]);
                      return (
                        <li key={`new:${o.oracleId}`} className={`py-2 ${chosen ? "" : "opacity-60"}`}>
                          <label className="flex flex-wrap items-center gap-2 text-sm">
                            <span className="text-xs text-ink-subtle">New, for {o.name}:</span>
                            <select className="field w-auto min-w-0 max-w-full py-1 text-sm" value={picks[o.oracleId] ?? ""} aria-label={`Replacement for ${o.name}`}
                              onChange={(e) => setPicks((p) => ({ ...p, [o.oracleId]: e.target.value }))}>
                              {list.map((r) => <option key={r.card.oracleId} value={r.card.oracleId}>{r.card.name}</option>)}
                              <option value="">Leave the slot open</option>
                            </select>
                            {chosen && <span className="text-xs tabular-nums text-flame-light">+{chosen.qty}</span>}
                          </label>
                          {pick && chosen && <p className="mt-0.5 text-xs leading-snug text-ink-muted">{pick.why}</p>}
                          {pick && !chosen && <p className="mt-0.5 text-xs leading-snug text-ink-muted">No open slot: the cards above already fill it. Lower one of them to try {pick.card.name} instead.</p>}
                        </li>
                      );
                    })}
                  </ul>
                )}
                {ins.length === 0 && newCards.length === 0 && (
                  <p className="py-2 text-xs text-ink-subtle">{after < target ? `${target - after} open slot${target - after === 1 ? "" : "s"}: pick a new card, add cards yourself, or let the generator fill them after applying.` : "Nothing."}</p>
                )}
              </div>
            </div>
          ) : (
            <p className="mt-3 text-sm text-ink-muted">{set.notes[0]}</p>
          )}
          {set.suggestions.length > 0 && set.notes.filter((x) => !/slot/.test(x)).map((x) => <p key={x} className="mt-2 text-xs text-ink-subtle">{x}</p>)}
          {set.watching.length > 0 && (
            <div className="mt-3 rounded-lg bg-abyss-2/60 p-3" data-testid="tuner-watching">
              <p className="text-xs font-semibold text-ink">Watching: these look weak but need more games before a change</p>
              <ul className="mt-1 grid grid-cols-1 gap-x-6 gap-y-0.5 text-xs text-ink-muted sm:grid-cols-2">
                {set.watching.map((w) => (
                  <li key={w.oracleId}><span className="text-ink">{w.name}</span>: cast in {w.casts} of {w.needCasts} games needed{w.moreGames > 0 ? `, about ${w.moreGames} more games` : ""}</li>
                ))}
              </ul>
            </div>
          )}

          <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 border-t hairline pt-3">
            <button type="button" className={`btn-ghost text-xs ${panel === "options" ? "text-ink" : ""}`} aria-expanded={panel === "options"} onClick={() => setPanel((p) => (p === "options" ? "none" : "options"))}>
              <IconChevron size={12} className={panel === "options" ? "rotate-90" : ""} /> Options
            </button>
            <button type="button" className={`btn-ghost text-xs ${panel === "cards" ? "text-ink" : ""}`} aria-expanded={panel === "cards"} onClick={() => setPanel((p) => (p === "cards" ? "none" : "cards"))}>
              <IconChevron size={12} className={panel === "cards" ? "rotate-90" : ""} /> All cards
            </button>
            <p className={`ml-auto text-sm tabular-nums ${after === target ? "text-ink-muted" : "text-ember-ink"}`}>Deck after: <strong className="text-ink">{after}</strong>/{target}</p>
            {onTrial && (
              <button type="button" className="btn-primary" disabled={planned.length + newCards.length === 0 || running} onClick={() => onTrial(changeList())}
                title="Play the deck with these changes against the same opponents, then keep whichever list won more">
                Test these changes
              </button>
            )}
            <button type="button" className={onTrial ? "btn-secondary" : "btn-primary"} disabled={planned.length + newCards.length === 0 || running} onClick={apply}>
              {onTrial ? "Apply without testing" : `Apply ${planned.length + newCards.length} change${planned.length + newCards.length === 1 ? "" : "s"}`}
            </button>
          </div>

          {panel === "options" && (
            <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2 rounded-lg bg-abyss-2/60 p-3 text-sm">
              <label className="flex items-center gap-2">
                <span className="text-xs text-ink-subtle">Learn from</span>
                <select className="field w-auto min-w-0 max-w-full" value={weightingValue} onChange={(e) => {
                  const v = e.target.value;
                  setSettings((x) => ({ ...x, weighting: v === "equal" || v === "meta" ? { kind: v } : { kind: "focus", archetypeId: v.slice(6) } }));
                }}>
                  <option value="equal">All matchups equally</option>
                  <option value="meta">Matchups by meta share</option>
                  {focusOptions.map((o) => <option key={o.archetypeId} value={`focus:${o.archetypeId}`}>Only vs {o.name}</option>)}
                </select>
              </label>
              <label className="flex items-center gap-2">
                <input type="checkbox" className="h-4 w-4 accent-gold" checked={settings.allowLands} onChange={(e) => setSettings((x) => ({ ...x, allowLands: e.target.checked }))} />
                Land count changes
              </label>
              <label className="flex items-center gap-2">
                <input type="checkbox" className="h-4 w-4 accent-gold" checked={settings.allowMoreCopies} onChange={(e) => setSettings((x) => ({ ...x, allowMoreCopies: e.target.checked }))} />
                Refill with more copies of strong cards
              </label>
              {report.lands.games > 0 && <p className="w-full text-xs text-ink-subtle">{report.lands.landCount} lands. Short on lands early in {n(report.lands.screw)} of {n(report.lands.games)} games, flooded in {n(report.lands.flood)}.</p>}
            </div>
          )}
          {panel === "cards" && <PerfTable cards={cards} plan={plan} pins={pins} limits={limits} setDelta={setDelta}
            onLock={(c) => (pins[c.oracleId] !== undefined ? unpinCard(c.oracleId) : pinCard(c.oracleId))} />}
        </>
      )}
    </section>
  );
}

function PerfTable({ cards, plan, pins, limits, setDelta, onLock }: {
  cards: CardPerf[];
  plan: Record<string, number>;
  pins: Record<string, number>;
  limits: (id: string) => { min: number; max: number };
  setDelta: (id: string, d: number) => void;
  onLock: (c: CardPerf) => void;
}) {
  return (
    <div className="mt-2 overflow-x-auto">
      <table className="w-full min-w-[680px] text-left text-sm [&_td]:pr-3 [&_th]:pr-3">
        <caption className="mb-1 text-left text-xs text-ink-subtle">
          Impact compares your win rate in games where the card was cast with games where it was not. Locked cards are never cut.
        </caption>
        <thead className="whitespace-nowrap text-xs uppercase tracking-wide text-ink-subtle">
          <tr><th className="py-1.5 font-medium">Card</th><th className="font-medium">In deck</th><th className="font-medium">Drawn</th><th className="font-medium">Cast</th><th className="font-medium">Won when cast</th><th className="font-medium">Impact</th><th className="font-medium">Stuck in hand</th><th className="font-medium">Change</th><th className="font-medium"><span className="sr-only">Lock</span></th></tr>
        </thead>
        <tbody>
          {cards.map((c) => {
            const locked = pins[c.oracleId] !== undefined;
            const { min, max } = limits(c.oracleId);
            return (
              <tr key={c.oracleId} className="border-t border-line align-middle">
                <td className="max-w-[220px] truncate py-1 pr-2 text-ink" title={c.name}>{c.name}</td>
                <td className="tabular-nums">{c.copies}</td>
                <td className="tabular-nums text-ink-muted">{Math.round(c.drawn)}</td>
                <td className="tabular-nums text-ink-muted">{c.isLand ? "" : Math.round(c.cast)}</td>
                <td className="tabular-nums">{c.isLand ? "" : pct(c.winRateCast)}</td>
                <td className={`tabular-nums ${c.impact === null || c.isLand ? "text-ink-subtle" : c.impact > 0.05 ? "text-flame-light" : c.impact < -0.05 ? "text-ember-ink" : "text-ink-muted"}`}>{c.isLand ? "" : fmtImpact(c.impact)}</td>
                <td className="tabular-nums text-ink-muted">{c.isLand ? "" : Math.round(c.heldCastable)}</td>
                <td><Stepper value={plan[c.oracleId] ?? 0} min={min} max={max} label={`Change for ${c.name}`} onChange={(n) => setDelta(c.oracleId, n)} /></td>
                <td>
                  <button type="button" aria-pressed={locked} aria-label={`${locked ? "Unlock" : "Lock"} ${c.name}`} title={locked ? "Locked: never cut" : "Lock this quantity"}
                    className={`btn-ghost h-8 w-8 px-0 ${locked ? "text-gold" : "text-ink-subtle"}`} onClick={() => onLock(c)}>
                    <IconLock size={14} />
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
