/**
 * candidates.ts — Single swaps and coordinated packages for the auto-improve loop.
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
import { isCardLegalInFormat, type ConstructedFormat } from "../formats";
import { discoverDirectionalPackages } from "../generator/packageSearch";
import type { SynergyCandidate } from "../analysis/synergyRecommender";
import { feedsEngine, needsOf } from "./synergy";
import {
  allocateCuts,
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

/** Cards from the prefiltered pool whose rules text feeds the engine cards. */
function synergyPool(seeds: readonly CardRecord[], rows: readonly CardRecord[]): SynergyCandidate[] {
  if (!seeds.length) return [];
  const out: SynergyCandidate[] = [];
  for (const c of rows) {
    // Amplifiers can legally support a source without being sources themselves.
    if (!feedsEngine(c, seeds)) continue;
    out.push({ card: c, score: 10, reasons: [], connectsTo: [], primaryAxis: "color-support" });
  }
  return out;
}

/** A random sample of legal cards in the deck's colours that do not feed the engine. The control group for the synergy picks. */
function untaggedPool(seeds: readonly CardRecord[], rows: readonly CardRecord[]): SynergyCandidate[] {
  const ok = rows.filter((c) => !feedsEngine(c, seeds));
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
  /** Unchanged sideboard; its copies still count against each addition. */
  side?: readonly DeckEntry[];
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
  /** Enable coordinated pairs/triples, coupled packages and meta counters (default true). */
  enablePackages?: boolean;
  /** Optional preloaded legal card pool for headless/CLI execution outside IndexedDB. */
  cardPool?: readonly CardRecord[];
}): Promise<Candidate[]> {
  const { report, main, format, pins, protect, exclude, tried, count } = args;
  if (!Number.isSafeInteger(count) || count < 1) return [];
  const byId = new Map(main.map((e) => [e.card.oracleId, e]));
  const sideCopies = new Map<string, number>();
  for (const { card, quantity } of args.side ?? []) {
    sideCopies.set(card.oracleId, (sideCopies.get(card.oracleId) ?? 0) + quantity);
  }
  const maxMain = (card: CardRecord) =>
    maxCopiesForCard(card, format as ConstructedFormat) - (sideCopies.get(card.oracleId) ?? 0);
  const maxCopies = (id: string) => {
    const e = byId.get(id);
    return e ? maxMain(e.card) : 0;
  };
  const canAdd = (card: CardRecord) => {
    const current = byId.get(card.oracleId);
    return !exclude.has(card.oracleId) && !current?.quantityLocked && !Object.hasOwn(pins, card.oracleId)
      && (current?.quantity ?? 0) < maxMain(card) && isCardLegalInFormat(card, format as ConstructedFormat);
  };
  const protectedCuts = new Set([...protect, ...main.filter((e) => e.quantityLocked).map((e) => e.card.oracleId)]);
  const sug = suggestChanges(report, { ...args.settings, strength: "bold" }, maxCopies, pins, protectedCuts);
  const cutIds = pickCuts(report, main, pins, protectedCuts, sug.suggestions.filter((s) => s.delta < 0 && s.kind !== "cutLand").map((s) => s.oracleId), Math.max(count, 4));
  const seedCards = main.filter((e) => protect.has(e.card.oracleId)).map((e) => e.card);
  // Cards that feed the engine are the last to be cut; the rest keep their weakest-first order.
  const cuts = cutIds.map((id) => byId.get(id)?.card).filter((c): c is CardRecord => !!c)
    .map((c, i) => ({ c, i, feeds: feedsEngine(c, seedCards) ? 1 : 0 }))
    .sort((a, b) => a.feeds - b.feeds || a.i - b.i).map((x) => x.c);
  if (cuts.length === 0) return [];
  const maxCutCmc = Math.max(...cuts.map((c) => c.cmc ?? 0)) + 1;
  // A CLI pool already encodes the chosen printing/platform snapshot. Never
  // backfill it from browser storage, including when filters leave zero cards.
  // In the browser, use one read per round for packages, singles and controls.
  const ceiling = args.enablePackages === false ? maxCutCmc : Math.max(4, maxCutCmc);
  const broadPool = (args.cardPool ?? await db.cards.where("cmc").belowOrEqual(ceiling).toArray()).filter(canAdd);
  const colors = new Set(main.flatMap((e) => colorsOf(e.card)));
  const available = new Map<string, CardRecord>();
  for (const card of broadPool) {
    if (byId.has(card.oracleId) || available.has(card.oracleId) || card.typeLine.includes("Land")
      || card.cmc > ceiling || !colorsOf(card).every((c) => colors.has(c))) continue;
    available.set(card.oracleId, card);
  }
  const cappedPool = [...available.values()].filter((c) => c.cmc <= maxCutCmc);
  const reps = await findReplacements(cuts, main, { format, exclude, limit: 6, cardPool: cappedPool });
  const pool = synergyPool(seedCards, cappedPool);
  const synFor = (card: CardRecord) => feedsEngine(card, seedCards)?.reason;
  const hasEngine = seedCards.some((c) => needsOf(c).size > 0);
  const rnd = args.includeUntagged && hasEngine ? untaggedPool(seedCards, cappedPool) : [];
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
    // Guard every proposal source before deduplication and budget truncation.
    if (new Set(changes.map((ch) => ch.oracleId)).size !== changes.length ||
      changes.reduce((sum, ch) => sum + ch.delta, 0) !== 0) return;
    for (const { oracleId, delta, card } of changes) {
      const current = byId.get(oracleId);
      const next = (current?.quantity ?? 0) + delta;
      if (!Number.isSafeInteger(delta) || !delta || next < 0 || current?.quantityLocked ||
        (Object.hasOwn(pins, oracleId) && next !== pins[oracleId])) return;
      if (delta < 0 && (!current || protect.has(oracleId))) return;
      if (delta > 0) {
        const added = current?.card ?? card;
        if (!added || added.oracleId !== oracleId || !canAdd(added) || next > maxMain(added)) return;
      }
    }
    const c: Candidate = { changes, label, synergy };
    const k = candidateKey(c);
    if (seen.has(k) || tried.has(k)) return;
    seen.add(k);
    out.push(c);
  };

  // A source and payoff may both be weak in isolation. Give the whole move
  // one screen slot rather than requiring either card to win a solo trial.
  if (args.enablePackages !== false) {
    const ranked = [...available.values()].sort((a, b) => a.cmc - b.cmc || a.oracleId.localeCompare(b.oracleId));
    const anchors = seedCards.length ? seedCards
      : main.filter((e) => !cuts.includes(e.card) && !e.card.typeLine.includes("Land")).map((e) => e.card);
    const directional: Candidate[] = [];
    for (const { cards, reason } of discoverDirectionalPackages(ranked, anchors, Math.min(24, count * 4))) {
      if (hasEngine && !args.includeUntagged && !cards.some((card) => synFor(card))) continue;
      const removed = allocateCuts(cuts, byId, pins, cards.length, new Set(cards.map((card) => card.oracleId)));
      if (!removed) continue;
      const changes = [...removed, ...cards.map((card) => ({ oracleId: card.oracleId, name: card.name, delta: 1, card }))];
      const label = changes.map((c) => `${c.delta > 0 ? "+" : ""}${c.delta} ${c.name}`).join(", ");
      directional.push({ changes, label, synergy: `coordinated package: ${reason}` });
    }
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
    // Interleave proposal families so a long list of semantic matches cannot
    // consume the entire screening budget before counters get a chance.
    for (let i = 0; i < Math.max(directional.length, coupled.length, counters.length); i++) {
      for (const c of [directional[i], coupled[i], counters[i]]) {
        if (c) push(c.changes, c.label, c.synergy);
      }
    }
  }
  const packageCount = out.length;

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
  // Leave room for at least one single-card alternative when one exists.
  if (count > 1 && packageCount >= count && out.length > packageCount) {
    return [...out.slice(0, count - 1), out[packageCount]];
  }
  return out.slice(0, count);
}
