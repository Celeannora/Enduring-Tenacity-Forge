/**
 * candidates.ts — Which one-for-one swaps the auto-improve loop tries next.
 *
 * Cuts come from the weakest cards in the recorded games (the tuner's own
 * cut suggestions first, then the lowest measured impact). Replacements come
 * from the local card database, minus cards that already lost a test.
 * Seeds and pinned copies are never cut.
 */
import type { CardRecord } from "../types";
import type { DeckEntry } from "../legality";
import { maxCopiesForCard } from "../legality";
import { suggestChanges, type FeedbackReport, type TunerSettings } from "../feedback/deckFeedback";
import { findReplacements } from "../feedback/replacements";
import type { TrialChange } from "../../store/testStore";
import { candidateKey, type Candidate } from "./autoloop";

/** Cards to cut, weakest first. Pure. */
export function pickCuts(
  report: FeedbackReport,
  main: readonly DeckEntry[],
  pins: Readonly<Record<string, number>>,
  protect: ReadonlySet<string>,
  suggestedCuts: readonly string[],
  limit: number,
): string[] {
  const qty = new Map(main.map((e) => [e.card.oracleId, e.quantity]));
  const ok = (id: string) => !protect.has(id) && (qty.get(id) ?? 0) > (pins[id] ?? 0);
  const out: string[] = [];
  for (const id of suggestedCuts) if (ok(id) && !out.includes(id)) out.push(id);
  const rest = report.cards
    .filter((c) => !c.isLand && ok(c.oracleId) && !out.includes(c.oracleId))
    .sort((a, b) => (a.impact ?? 1) - (b.impact ?? 1));
  for (const c of rest) out.push(c.oracleId);
  return out.slice(0, limit);
}

export async function buildCandidates(args: {
  report: FeedbackReport;
  main: readonly DeckEntry[];
  format: string;
  pins: Readonly<Record<string, number>>;
  protect: ReadonlySet<string>;
  exclude: ReadonlySet<string>;
  tried: ReadonlySet<string>;
  count: number;
  settings: TunerSettings;
}): Promise<Candidate[]> {
  const { report, main, format, pins, protect, exclude, tried, count } = args;
  const byId = new Map(main.map((e) => [e.card.oracleId, e]));
  const maxCopies = (id: string) => { const e = byId.get(id); return e ? maxCopiesForCard(e.card, format as never) : 4; };
  const sug = suggestChanges(report, { ...args.settings, strength: "bold" }, maxCopies, pins, protect);
  const cutIds = pickCuts(report, main, pins, protect, sug.suggestions.filter((s) => s.delta < 0 && s.kind !== "cutLand").map((s) => s.oracleId), Math.max(count, 4));
  const cuts = cutIds.map((id) => byId.get(id)?.card).filter((c): c is CardRecord => !!c);
  if (cuts.length === 0) return [];
  const reps = await findReplacements(cuts, main, { format, exclude, limit: 3 });
  const out: Candidate[] = [];
  const seen = new Set<string>();
  const push = (changes: TrialChange[], label: string) => {
    const c: Candidate = { changes, label };
    const k = candidateKey(c);
    if (seen.has(k) || tried.has(k)) return;
    seen.add(k);
    out.push(c);
  };
  // First choices for every cut, then second choices, so one weak card does not use up the round.
  for (let rank = 0; rank < 3; rank++) {
    for (const cut of cuts) {
      const r = reps.get(cut.oracleId)?.[rank];
      if (!r) continue;
      push(
        [{ oracleId: cut.oracleId, name: cut.name, delta: -1 }, { oracleId: r.card.oracleId, name: r.card.name, delta: 1, card: r.card }],
        `-1 ${cut.name}, +1 ${r.card.name}`,
      );
    }
  }
  // Extra copies of the cards that are carrying the deck, paid for by the weakest cut.
  const boosts = sug.suggestions.filter((s) => s.kind === "boost" && s.delta > 0 && (byId.get(s.oracleId)?.quantity ?? 0) < maxCopies(s.oracleId));
  boosts.forEach((b, i) => {
    const cut = cuts[i % cuts.length];
    if (cut.oracleId !== b.oracleId) push([{ oracleId: cut.oracleId, name: cut.name, delta: -1 }, { oracleId: b.oracleId, name: b.name, delta: 1 }], `-1 ${cut.name}, +1 ${b.name}`);
  });
  return out.slice(0, count);
}
