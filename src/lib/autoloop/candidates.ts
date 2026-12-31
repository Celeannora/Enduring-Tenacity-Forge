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
import { isCardLegalInFormat, type ConstructedFormat } from "../formats";
import { computePowerScore } from "../powerScore";
import { getCompetitivePower } from "../competitivePower";
import { standaloneValue, STANDALONE_FLOOR } from "../generator/playability";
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

function singlePair(candidate: Candidate): { cutId: string; addId: string } | null {
  if (candidate.changes.length !== 2) return null;
  const cut = candidate.changes.find((change) => change.delta === -1);
  const add = candidate.changes.find((change) => change.delta === 1);
  return cut && add ? { cutId: cut.oracleId, addId: add.oracleId } : null;
}

/** Combine disjoint one-for-one candidates into larger changes for bulk optimization. */
export function buildBulkCandidates(candidates: readonly Candidate[], batchSize: number, count: number, tried: ReadonlySet<string> = new Set()): Candidate[] {
  const singles = candidates.flatMap((candidate) => {
    const pair = singlePair(candidate);
    return pair ? [{ candidate, ...pair }] : [];
  });
  const batches: Candidate[] = [];
  const seen = new Set<string>();
  const target = Math.max(2, Math.floor(batchSize));
  for (let start = 0; start < singles.length && batches.length < count; start++) {
    const selected: typeof singles = [];
    const usedIds = new Set<string>();
    for (let i = start; i < singles.length && selected.length < target; i++) {
      const pair = singles[i];
      if (usedIds.has(pair.cutId) || usedIds.has(pair.addId)) continue;
      selected.push(pair);
      usedIds.add(pair.cutId);
      usedIds.add(pair.addId);
    }
    if (selected.length < 2) continue;
    const candidate: Candidate = {
      changes: selected.flatMap(({ candidate: single }) => single.changes),
      label: `Bulk (${selected.length} pairs): ${selected.map(({ candidate: single }) => single.label).join("; ")}`,
      synergy: selected.map(({ candidate: single }) => single.synergy).filter((reason): reason is string => !!reason).join("; ") || undefined,
    };
    const key = candidateKey(candidate);
    if (!tried.has(key) && !seen.has(key)) {
      seen.add(key);
      batches.push(candidate);
    }
  }
  return batches;
}

/** Cards from the whole database whose rules text feeds or is paid off by the engine cards. */
async function synergyPool(
  seeds: readonly CardRecord[],
  main: readonly DeckEntry[],
  format: string,
  exclude: ReadonlySet<string>,
  maxCmc: number,
  cardPool?: readonly CardRecord[],
): Promise<SynergyCandidate[]> {
  if (!seeds.some((s) => needsOf(s).size > 0 || givesOf(s).size > 0)) return [];
  const deckColors = new Set(main.flatMap((e) => colorsOf(e.card)));
  const inDeck = new Set(main.map((e) => e.card.oracleId));
  const rows = cardPool
    ? cardPool.filter((c) => (c.cmc ?? 0) <= maxCmc)
    : await db.cards.where("cmc").belowOrEqual(maxCmc).toArray();
  const fmt = (format || "standard") as ConstructedFormat;
  const out: SynergyCandidate[] = [];
  const seen = new Set<string>();
  for (const c of rows) {
    if (inDeck.has(c.oracleId) || exclude.has(c.oracleId) || seen.has(c.oracleId)) continue;
    if (c.typeLine.includes("Land")) continue;
    if (givesOf(c).size === 0 && needsOf(c).size === 0) continue;
    if (!colorsOf(c).every((x) => deckColors.has(x))) continue;
    if (!isCardLegalInFormat(c, format as never)) continue;
    const match = feedsEngine(c, seeds);
    if (!match) continue;
    seen.add(c.oracleId);
    const power = computePowerScore(c, getCompetitivePower(c), fmt);
    const sv = standaloneValue(c);
    const rawText = (c.oracleText ?? "").toLowerCase();
    let score = 10 + match.tags.length * 4 + power * 0.5 + sv * 4;
    if (/can't attack or block unless|cursed role token attached to it/i.test(rawText)) {
      score *= 0.3;
    } else if (c.typeLine.includes("Creature") && sv < STANDALONE_FLOOR) {
      score *= 0.5;
    }
    out.push({ card: c, score, reasons: [match.reason], connectsTo: [], primaryAxis: "color-support" });
  }
  return out;
}

/** A sample of legal cards in the deck's colours that do not feed the engine. The control group for the synergy picks. */
async function untaggedPool(
  seeds: readonly CardRecord[],
  main: readonly DeckEntry[],
  format: string,
  exclude: ReadonlySet<string>,
  maxCmc: number,
  cardPool?: readonly CardRecord[],
): Promise<SynergyCandidate[]> {
  const deckColors = new Set(main.flatMap((e) => colorsOf(e.card)));
  const inDeck = new Set(main.map((e) => e.card.oracleId));
  const rows = cardPool
    ? cardPool.filter((c) => (c.cmc ?? 0) <= maxCmc)
    : await db.cards.where("cmc").belowOrEqual(maxCmc).toArray();
  const fmt = (format || "standard") as ConstructedFormat;
  const ok = rows.filter((c) => !inDeck.has(c.oracleId) && !exclude.has(c.oracleId) && !c.typeLine.includes("Land")
    && colorsOf(c).every((x) => deckColors.has(x)) && isCardLegalInFormat(c, format as never) && !feedsEngine(c, seeds));
  const out: SynergyCandidate[] = [];
  for (let i = 0; i < 500 && ok.length > 0; i++) {
    const j = Math.floor(Math.random() * ok.length);
    const [c] = ok.splice(j, 1);
    const power = computePowerScore(c, getCompetitivePower(c), fmt);
    const sv = standaloneValue(c);
    out.push({ card: c, score: power * 0.4 + sv * 3 + Math.random() * 2, reasons: [], connectsTo: [], primaryAxis: "color-support" });
  }
  return out;
}

const labelOf = (changes: readonly TrialChange[]) => changes.map((c) => `${c.delta > 0 ? `+${c.delta}` : c.delta} ${c.name}`).join(", ");

/**
 * Combine screened candidates, best first, into one larger change. A candidate
 * joins only if it touches none of the cards already in the merge, so every part
 * is still exactly what was screened. Null when fewer than two fit together.
 */
export function mergeCandidates(ranked: readonly Candidate[], main: readonly DeckEntry[], format: string, maxCards = 12): Candidate | null {
  const qty = new Map(main.map((e) => [e.card.oracleId, e.quantity]));
  const used = new Set<string>();
  const parts: Candidate[] = [];
  let added = 0;
  for (const c of ranked) {
    const adds = c.changes.reduce((n, x) => n + Math.max(0, x.delta), 0);
    if (added + adds > maxCards) continue;
    if (c.changes.some((x) => used.has(x.oracleId))) continue;
    const legal = c.changes.every((x) => {
      const next = (qty.get(x.oracleId) ?? 0) + x.delta;
      return next >= 0 && (!x.card || next <= maxCopiesForCard(x.card, format as never));
    });
    if (!legal) continue;
    for (const x of c.changes) used.add(x.oracleId);
    added += adds;
    parts.push(c);
  }
  if (parts.length < 2) return null;
  const changes = parts.flatMap((p) => p.changes);
  return { changes, label: labelOf(changes), synergy: parts.map((p) => p.synergy).filter(Boolean).join("; ") || undefined, parts };
}

/** A land that always enters tapped, with no condition that avoids it. */
const alwaysTapped = (c: CardRecord) =>
  c.typeLine.includes("Land") && /enters(?: the battlefield)? tapped\s*\./i.test(c.oracleText ?? "") && !/\bunless\b|you may pay|if you (?:control|don't)/i.test(c.oracleText ?? "");

/**
 * Trade always-tapped lands for basics of the colour the deck asks for most.
 * Pip demand is counted from the nonland mana costs.
 */
export function landSpeedCandidates(main: readonly DeckEntry[], pins: Readonly<Record<string, number>>, pool: readonly CardRecord[]): Candidate[] {
  const pips = new Map<string, number>();
  for (const e of main) {
    if (e.card.typeLine.includes("Land")) continue;
    for (const m of (e.card.manaCost ?? "").matchAll(/\{([WUBRG])\}/g)) pips.set(m[1], (pips.get(m[1]) ?? 0) + e.quantity);
  }
  const top = [...pips].sort((a, b) => b[1] - a[1])[0]?.[0];
  const basicName = ({ W: "Plains", U: "Island", B: "Swamp", R: "Mountain", G: "Forest" } as Record<string, string>)[top ?? ""];
  const basic = main.find((e) => e.card.name === basicName)?.card ?? pool.find((c) => c.name === basicName);
  if (!basic) return [];
  const slow = main.filter((e) => alwaysTapped(e.card)).map((e) => ({ e, free: e.quantity - (pins[e.card.oracleId] ?? 0) })).filter((x) => x.free > 0);
  const total = slow.reduce((n, x) => n + x.free, 0);
  const out: Candidate[] = [];
  for (const want of new Set([Math.min(total, 6), Math.min(total, 3)])) {
    if (want < 2) continue;
    let left = want;
    const cuts: TrialChange[] = [];
    for (const { e, free } of slow) {
      const n = Math.min(free, left);
      if (n > 0) cuts.push({ oracleId: e.card.oracleId, name: e.card.name, delta: -n });
      left -= n;
    }
    const changes: TrialChange[] = [...cuts, { oracleId: basic.oracleId, name: basic.name, delta: want, card: basic }];
    out.push({ changes, label: labelOf(changes), synergy: "fewer lands that enter tapped" });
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
  /** Number of independent one-for-one candidates combined into each bulk test; 1 keeps them separate. */
  swapBatchSize?: number;
  /** Optional preloaded legal card pool for headless/CLI execution outside IndexedDB. */
  cardPool?: readonly CardRecord[];
  /**
   * Swap whole slots (up to a playset) and propose mana changes. One copy moves the
   * win rate by about a point, which no affordable number of games can detect.
   */
  slotSwaps?: boolean;
  /** Cards the opposing lists play; on-colour ones are proposed as proven options. */
  fieldCards?: readonly { card: CardRecord; weight: number }[];
}): Promise<Candidate[]> {
  const { report, main, format, pins, protect, exclude, tried, count } = args;
  const byId = new Map(main.map((e) => [e.card.oracleId, e]));
  const maxCopies = (id: string) => { const e = byId.get(id); return e ? maxCopiesForCard(e.card, format as never) : 4; };
  const sug = suggestChanges(report, { ...args.settings, strength: "bold" }, maxCopies, pins, protect);
  const suggestedCutList = sug.suggestions.filter((s) => s.delta < 0 && s.kind !== "cutLand").map((s) => s.oracleId);
  const suggestedCutSet = new Set(suggestedCutList);
  const boostSet = new Set(sug.suggestions.filter((s) => s.kind === "boost" && s.delta > 0).map((s) => s.oracleId));
  const perfById = new Map(report.cards.map((c) => [c.oracleId, c]));
  const cutIds = pickCuts(report, main, pins, protect, suggestedCutList, Math.max(count, 4));
  const seedCards = main.filter((e) => protect.has(e.card.oracleId)).map((e) => e.card);

  // Order cuts by measured evidence tier first:
  //   tier 0: explicitly recommended cuts from suggestChanges
  //   tier 1: measured negative-impact cards (samples >= 3, impact <= -0.03)
  //   tier 2: unmeasured or near-neutral cards (use feedsEngine as tie-breaker so engine cards stay when unmeasured)
  //   tier 3: proven high-impact winners / boost targets (excluded when tiers 0-2 have enough cut targets)
  const rawCuts = cutIds
    .map((id) => byId.get(id)?.card)
    .filter((c): c is CardRecord => !!c)
    .map((c, i) => {
      const perf = perfById.get(c.oracleId);
      const hasSample = perf !== undefined && perf.samples >= 3 && perf.impact !== null;
      const impact = perf?.impact ?? 0;
      const tier = suggestedCutSet.has(c.oracleId)
        ? 0
        : hasSample && impact <= -0.03
          ? 1
          : boostSet.has(c.oracleId) || (hasSample && impact > 0.06)
            ? 3
            : 2;
      return { c, i, tier, feeds: feedsEngine(c, seedCards) ? 1 : 0 };
    })
    .sort((a, b) => a.tier - b.tier || (a.tier >= 2 ? a.feeds - b.feeds : 0) || a.i - b.i);

  const nonWinners = rawCuts.filter((x) => x.tier < 3);
  const cuts = (nonWinners.length >= 2 ? nonWinners : rawCuts).map((x) => x.c);
  if (cuts.length === 0) return [];
  const maxCutCmc = Math.max(...cuts.map((c) => c.cmc ?? 0)) + 1;
  const reps = await findReplacements(cuts, main, { format, exclude, limit: 6, cardPool: args.cardPool });
  const pool = await synergyPool(seedCards, main, format, exclude, maxCutCmc, args.cardPool);
  const synFor = (card: CardRecord) => feedsEngine(card, seedCards)?.reason;
  const hasEngine = seedCards.some((c) => needsOf(c).size > 0 || givesOf(c).size > 0);
  const rnd = args.includeUntagged && hasEngine ? await untaggedPool(seedCards, main, format, exclude, maxCutCmc, args.cardPool) : [];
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
    const c: Candidate = { changes, label, synergy };
    const k = candidateKey(c);
    if (seen.has(k) || tried.has(k)) return;
    seen.add(k);
    out.push(c);
  };

  // Propose coupled 2-card synergy packages and metagame-hazard counter swaps first so multi-card combos are reachable.
  if (args.enablePackages !== false) {
    const broadPool = args.cardPool ?? (await db.cards.where("cmc").belowOrEqual(Math.max(4, maxCutCmc)).toArray());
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
    if (hasEngine && !synergy && !args.includeUntagged && !args.slotSwaps) return;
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
  if (args.slotSwaps) {
    const copiesFor = (cutId: string, add: CardRecord | undefined, addId: string) => {
      const free = (byId.get(cutId)?.quantity ?? 0) - (pins[cutId] ?? 0);
      const card = add ?? byId.get(addId)?.card;
      const room = (card ? maxCopiesForCard(card, format as never) : 4) - (byId.get(addId)?.quantity ?? 0);
      const legendCap = card && /\bLegendary\b/.test(card.typeLine) ? 2 : 4;
      return Math.max(0, Math.min(free, room, legendCap));
    };
    const build = (cut: CardRecord, add: CardRecord, why?: string): Candidate | null => {
      const n = copiesFor(cut.oracleId, add, add.oracleId);
      if (n < 1 || cut.oracleId === add.oracleId) return null;
      const changes: TrialChange[] = [{ oracleId: cut.oracleId, name: cut.name, delta: -n }, { oracleId: add.oracleId, name: add.name, delta: n, card: add }];
      return { changes, label: labelOf(changes), synergy: why };
    };
    const deckColors = new Set(main.flatMap((e) => colorsOf(e.card)));
    const field = (args.fieldCards ?? [])
      .filter(({ card }) => !exclude.has(card.oracleId) && colorsOf(card).every((x) => deckColors.has(x)) && isCardLegalInFormat(card, format as never))
      // A card built around a plan this deck does not have is not a staple here.
      .map((f) => ({ ...f, value: f.weight * (synFor(f.card) ? 2 : 1) * Math.max(0.2, standaloneValue(f.card)) }))
      .sort((a, b) => b.value - a.value);
    const staples = field.flatMap(({ card }, i) => {
      const c = build(cuts[i % cuts.length], card, synFor(card) ?? "proven in the opposing lists");
      return c ? [c] : [];
    });
    const slots = out.flatMap((c) => {
      const pair = singlePair(c);
      if (!pair) return [];
      const add = c.changes.find((x) => x.delta > 0)!.card ?? byId.get(pair.addId)?.card;
      const cut = byId.get(pair.cutId)?.card;
      const scaled = add && cut ? build(cut, add, c.synergy) : null;
      return scaled ? [scaled] : [];
    });
    const packages = out.filter((c) => singlePair(c) === null);
    const lands = landSpeedCandidates(main, pins, args.cardPool ?? []);
    // Take turns between the sources so no single one fills the round.
    const queues = [lands, staples, packages, slots, staples.slice(1), slots];
    const picked: Candidate[] = [];
    const keys = new Set<string>(tried);
    const addUse = new Map<string, number>();
    const cursor = new Map<readonly Candidate[], number>();
    for (let progress = true; progress && picked.length < count;) {
      progress = false;
      for (const q of queues) {
        for (let i = cursor.get(q) ?? 0; i < q.length && picked.length < count; i++) {
          cursor.set(q, i + 1);
          const c = q[i], k = candidateKey(c);
          const adds = c.changes.filter((x) => x.delta > 0).map((x) => x.oracleId);
          if (keys.has(k) || (q !== lands && adds.some((id) => (addUse.get(id) ?? 0) >= 1))) continue;
          keys.add(k);
          for (const id of adds) addUse.set(id, (addUse.get(id) ?? 0) + 1);
          picked.push(c);
          progress = true;
          break;
        }
      }
    }
    return picked;
  }
  const batchSize = Math.max(1, Math.min(4, Math.floor(args.swapBatchSize ?? 1)));
  if (batchSize === 1) return out.slice(0, count);
  const packages = out.filter((candidate) => singlePair(candidate) === null);
  const bulk = buildBulkCandidates(out, batchSize, count, tried);
  return [...bulk, ...packages].slice(0, count);
}
