import { useEffect, useMemo, useState } from "react";
import gauntletJson from "../data/meta/standard-gauntlet.json";
import type { GauntletArchetype, GauntletSnapshot } from "../lib/engine/gauntlet";
import { lookupCards } from "../lib/cardLookup";
import { detectArchetype } from "../lib/archetype";
import type { DeckEntry } from "../lib/legality";
import type { CardRecord } from "../lib/types";
import { useCustomOpponents } from "../lib/customOpponents";
import { useDeckStore } from "../store/deckStore";
import { useEvidence } from "../lib/feedback/evidenceLedger";
import {
  buildSideboardPlan,
  OPPONENT_MACROS,
  profileForMacro,
  profileFromList,
  type OpponentProfile,
  type SideboardPlan,
} from "../lib/sideboardPlan";

const GAUNTLET = (gauntletJson as GauntletSnapshot).archetypes;

interface Props {
  mainboard: DeckEntry[];
  sideboard: DeckEntry[];
}

/** Turn a named list into DeckEntries through the local card database. */
async function resolveList(a: GauntletArchetype): Promise<DeckEntry[]> {
  const names = [...new Set(a.main.map((c) => c.name))];
  const found = await lookupCards(names);
  const byName = new Map<string, CardRecord>();
  for (const c of found) {
    byName.set(c.name, c);
    const front = c.name.split(" // ")[0];
    if (!byName.has(front)) byName.set(front, c);
  }
  return a.main.flatMap((c) => {
    const card = byName.get(c.name);
    return card ? [{ card, quantity: c.qty, board: "main" as const }] : [];
  });
}

export function SideboardPlanPanel({ mainboard, sideboard }: Props) {
  const custom = useCustomOpponents((s) => s.opponents);
  const lists = useMemo(() => [...GAUNTLET, ...custom], [custom]);
  const [choice, setChoice] = useState<string>(GAUNTLET[0] ? `list:${GAUNTLET[0].id}` : "macro:Aggro");
  const [profile, setProfile] = useState<OpponentProfile | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    const [kind, id] = choice.split(/:(.*)/s);
    if (kind === "macro") { setProfile(profileForMacro(id, `a typical ${id} deck`)); return; }
    const a = lists.find((l) => l.id === id);
    if (!a) { setProfile(null); return; }
    setBusy(true);
    void resolveList(a).then((entries) => {
      if (!alive) return;
      const counted = entries.reduce((s, e) => s + e.quantity, 0);
      const total = a.main.reduce((s, c) => s + c.qty, 0);
      // If most of the list isn't in the local database, measured numbers would be wrong.
      if (counted < total * 0.8) {
        const macro = detectArchetype(entries).macro;
        setProfile(profileForMacro(macro === "Unknown" ? "Midrange" : macro, a.name));
      } else {
        const macro = detectArchetype(entries).macro;
        setProfile(profileFromList(a.name, macro === "Unknown" ? "Midrange" : macro, entries));
      }
    }).finally(() => { if (alive) setBusy(false); });
    return () => { alive = false; };
  }, [choice, lists]);

  // Seeds and locked cards are the deck's plan: the guide never takes them out.
  const pins = useDeckStore((s) => s.pins);
  const deckId = useDeckStore((s) => s.activeDeckId);
  const seeds = useEvidence((s) => s.decks[deckId]?.seeds);
  const protect = useMemo(() => new Set([...Object.keys(pins), ...(seeds ?? [])]), [pins, seeds]);
  const plan: SideboardPlan | null = useMemo(
    () => (profile ? buildSideboardPlan(profile, mainboard, sideboard, { protect }) : null),
    [profile, mainboard, sideboard, protect],
  );

  return (
    <section className="space-y-4 rounded-xl border border-line bg-surface-1/40 p-4 text-ink" aria-labelledby="sb-guide-h">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h3 id="sb-guide-h" className="text-sm font-semibold">Sideboard guide</h3>
          <p className="text-xs text-ink-subtle">What to bring in and take out, based on what the opponent's list actually plays.</p>
        </div>
        <label className="flex flex-col gap-1 text-xs text-ink-muted">
          Opponent
          <select className="field min-w-[14rem]" value={choice} onChange={(e) => setChoice(e.target.value)} data-testid="sb-opponent">
            <optgroup label="Meta decks">
              {GAUNTLET.map((a) => <option key={a.id} value={`list:${a.id}`}>{a.name}</option>)}
            </optgroup>
            {custom.length > 0 && (
              <optgroup label="Your opponents">
                {custom.map((a) => <option key={a.id} value={`list:${a.id}`}>{a.name}</option>)}
              </optgroup>
            )}
            <optgroup label="Any deck of this style">
              {OPPONENT_MACROS.map((m) => <option key={m} value={`macro:${m}`}>Typical {m}</option>)}
            </optgroup>
          </select>
        </label>
      </div>

      {busy && <p className="text-xs text-ink-subtle" role="status">Reading their list…</p>}
      {plan && !busy && (
        <>
          <p className="text-xs text-ink-muted">{plan.notes}</p>
          {(plan.bringIn.length > 0 || plan.takeOut.length > 0) && (
            <div className="grid gap-4 sm:grid-cols-2">
              <PlanList title="Bring in" tone="text-flame-light" cards={plan.bringIn} />
              <PlanList title="Take out" tone="text-danger-ink" cards={plan.takeOut} />
            </div>
          )}
        </>
      )}
    </section>
  );
}

function PlanList({ title, tone, cards }: { title: string; tone: string; cards: SideboardPlan["bringIn"] }) {
  return (
    <div>
      <p className={`mb-2 text-xs font-semibold uppercase tracking-wide ${tone}`}>{title}</p>
      <ul className="space-y-1.5">
        {cards.map((c) => (
          <li key={c.oracleId} className="flex items-start gap-2">
            <span className="w-5 shrink-0 text-sm font-medium tabular-nums">{c.quantity}</span>
            <div>
              <p className="text-sm">{c.name}</p>
              <p className="text-xs text-ink-subtle">{c.rationale}</p>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
