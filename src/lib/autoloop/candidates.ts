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
import { findReplacements, rankReplacements, type Replacement } from "../feedback/replacements";
import { db } from "../db";
import { isCardLegalInFormat } from "../formats";
import type { SynergyCandidate } from "../analysis/synergyRecommender";
import { feedsEngine, givesOf, needsOf } from "./synergy";
import {
  analyzeFieldHazards,
  discoverCoupledPackages,
  discoverMetaCounterSwaps,
  type OpponentArchetypeSummary,
} from "./packages";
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

const colorsOf = (c: CardRecord): string[] => { try { return JSON.parse(c.colorIdentityJson) as string[]; } catch { return []; } };

/** Cards from the whole database whose rules text feeds the engine cards. Skipped when no seed has an engine need. */
async function synergyPool(seeds: readonly CardRecord[], main: readonly DeckEntry[], format: string, exclude: ReadonlySet<string>, maxCmc: number, cardPool?: readonly CardRecord[]): Promise<SynergyCandidate[]> {
  if (!seeds.some((s) => needsOf(s).size > 0)) return [];
  const deckColors = new Set(main.flatMap((e) => colorsOf(e.card)));
  const inDeck = new Set(main.map((e) => e.card.oracleId));
  const rows = cardPool ?? await db.cards.where("cmc").belowOrEqual(maxCmc).toArray();
  const out: SynergyCandidate[] = [];
  const seen = new Set<string>();
  for (const c of rows) {
    if (inDeck.has(c.oracleId) || exclude.has(c.oracleId) || seen.has(c.oracleId)) continue;
    if (c.typeLine.includes("Land") || givesOf(c).size === 0) continue;
    if (!colorsOf(c).every((x) => deckColors.has(x))) continue;
    if (!isCardLegalInFormat(c, format as never)) continue;
    if (!feedsEngine(c, seeds)) continue;
    seen.add(c.oracleId);
    out.push({ card: c, score: 10, reasons: [], connectsTo: [], primaryAxis: "color-support" });
  }
  return out;
}

/** A random sample of legal cards in the deck's colours that do not feed the engine. The control group for the synergy picks. */
async function untaggedPool(seeds: readonly CardRecord[], main: readonly DeckEntry[], format: string, exclude: ReadonlySet<string>, maxCmc: number, cardPool?: readonly CardRecord[]): Promise<SynergyCandidate[]> {
  const deckColors = new Set(main.flatMap((e) => colorsOf(e.card)));
  const inDeck = new Set(main.map((e) => e.card.oracleId));
  const rows = cardPool ?? await db.cards.where("cmc").belowOrEqual(maxCmc).toArray();
  const ok = rows.filter((c) => !inDeck.has(c.oracleId) && !exclude.has(c.oracleId) && !c.typeLine.includes("Land")
    && colorsOf(c).every((x) => deckColors.has(x)) && isCardLegalInFormat(c, format as never) && !feedsEngine(c, seeds));
  const out: SynergyCandidate[] = [];
  for (let i = 0; i < 500 && ok.length > 0; i++) {
    const j = Math.floor(Math.random() * ok.length);
    const [c] = ok.splice(j, 1);
    out.push({ card: c, score: Math.random() * 5, reasons: [], connectsTo: [], primaryAxis: "color-support" });
  }
  return out;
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
  /** Also try swaps that do not feed the engine, as a control group. Off by default. */
  includeUntagged?: boolean;
  /** Opponent gauntlet summaries used to detect active metagame hazards (ward, O-ring punish, swarm, lifegain, graveyard). */
  opponents?: readonly OpponentArchetypeSummary[];
  /** Enable multi-card coupled packages and 2-copy meta-counter swaps (default true). */
  enablePackages?: boolean;
  /** Optional preloaded legal card pool for headless/CLI execution outside IndexedDB. */
  cardPool?: readonly CardRecord[];
}): Promise<Candidate[]> {
  const { report, main, format, pins, protect, exclude, tried, count } = args;
  const byId = new Map(main.map((e) => [e.card.oracleId, e]));
  const maxCopies = (id: string) => { const e = byId.get(id); return e ? maxCopiesForCard(e.card, format as never) : 4; };
  const sug = suggestChanges(report, { ...args.settings, strength: "bold" }, maxCopies, pins, protect);
  const cutIds = pickCuts(report, main, pins, protect, sug.suggestions.filter((s) => s.delta < 0 && s.kind !== "cutLand").map((s) => s.oracleId), Math.max(count, 4));
  const seedCards = main.filter((e) => protect.has(e.card.oracleId)).map((e) => e.card);
  // Cards that feed the engine are the last to be cut; the rest keep their weakest-first order.
  const cuts = cutIds.map((id) => byId.get(id)?.card).filter((c): c is CardRecord => !!c)
    .map((c, i) => ({ c, i, feeds: feedsEngine(c, seedCards) ? 1 : 0 }))
    .sort((a, b) => a.feeds - b.feeds || a.i - b.i).map((x) => x.c);
  if (cuts.length === 0) return [];
  const maxCutCmc = Math.max(...cuts.map((c) => c.cmc ?? 0)) + 1;
  // A CLI pool already encodes the chosen printing/platform snapshot. Never
  // backfill it from browser storage, including when filters leave zero cards.
  const cardPool = args.cardPool?.filter((c) => !exclude.has(c.oracleId) && isCardLegalInFormat(c, format as never));
  const cappedPool = cardPool?.filter((c) => c.cmc <= maxCutCmc);
  const reps = await findReplacements(cuts, main, { format, exclude, limit: 6, cardPool: cappedPool });
  const pool = await synergyPool(seedCards, main, format, exclude, maxCutCmc, cappedPool);
  const synFor = (card: CardRecord) => feedsEngine(card, seedCards)?.reason;
  const hasEngine = seedCards.some((c) => needsOf(c).size > 0);
  const rnd = args.includeUntagged && hasEngine ? await untaggedPool(seedCards, main, format, exclude, maxCutCmc, cappedPool) : [];
  const rndPicks = new Map<string, Replacement[]>();
  const usedRnd = new Set<string>();
  for (const cut of cuts) {
    const picks = rankReplacements(cut, rnd, new Set([...exclude, ...usedRnd]), 3);
    if (picks[0]) usedRnd.add(picks[0].card.oracleId);
    rndPicks.set(cut.oracleId, picks);
  }
  // Synergy picks: engine-feeding cards doing the same job as the cut. Tagged so the run can report whether they win more.
  const synReps = new Map<string, Replacement[]>();
  const usedSyn = new Set<string>();
  for (const cut of cuts) {
    const picks = rankReplacements(cut, pool, new Set([...exclude, ...usedSyn]), 3);
    if (picks[0]) usedSyn.add(picks[0].card.oracleId);
    synReps.set(cut.oracleId, picks);
  }
  const out: Candidate[] = [];
  const seen = new Set<string>();
  const push = (changes: TrialChange[], label: string, synergy?: string) => {
    if (changes.some((ch) => ch.delta > 0 && exclude.has(ch.oracleId))) return;
    const c: Candidate = { changes, label, synergy };
    const k = candidateKey(c);
    if (seen.has(k) || tried.has(k)) return;
    seen.add(k);
    out.push(c);
  };

  // Propose coupled 2-card synergy packages and metagame-hazard counter swaps first so multi-card combos are reachable.
  if (args.enablePackages !== false) {
    const broadPool = cardPool ?? (await db.cards.where("cmc").belowOrEqual(Math.max(4, maxCutCmc)).toArray());
    const hazards = analyzeFieldHazards(args.opponents ?? []);
    const coupled = discoverCoupledPackages({
      pool: broadPool,
      main,
      cuts,
      format,
      pins,
      exclude,
      hazards,
    });
    const counters = args.opponents && args.opponents.length > 0
      ? discoverMetaCounterSwaps({
          pool: broadPool,
          main,
          cuts,
          format,
          pins,
          exclude,
          hazards,
          limit: 3,
        })
      : [];
    for (const pkg of coupled.slice(0, 2)) push(pkg.changes, pkg.label, pkg.synergy);
    for (const ctr of counters.slice(0, 2)) push(ctr.changes, ctr.label, ctr.synergy);
  }

  const swap = (cut: CardRecord, r: Replacement) => {
    const synergy = synFor(r.card);
    // With an engine in the deck, untagged swaps are only tried when the control group is switched on.
    if (hasEngine && !synergy && !args.includeUntagged) return;
    push(
      [{ oracleId: cut.oracleId, name: cut.name, delta: -1 }, { oracleId: r.card.oracleId, name: r.card.name, delta: 1, card: r.card }],
      `-1 ${cut.name}, +1 ${r.card.name}`, synergy,
    );
  };
  // Alternate synergy picks, the recommender's picks and random control picks, so every round tests the kinds side by side.
  for (let rank = 0; rank < 3; rank++) {
    for (const cut of cuts) {
      const sp = synReps.get(cut.oracleId)?.[rank];
      if (sp) swap(cut, sp);
      const rp = rndPicks.get(cut.oracleId)?.[rank];
      if (rp) swap(cut, rp);
      const r = reps.get(cut.oracleId)?.[rank];
      if (r) swap(cut, r);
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
