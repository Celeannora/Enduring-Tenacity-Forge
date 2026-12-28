import { cardSemantics, semanticLinks } from "../cardSemantics";
import type { CardRecord } from "../types";

export interface DirectionalPackage {
  cards: CardRecord[];
  reason: string;
}

/**
 * Search the full caller-ranked pool, not just the best standalone cards.
 * Cap each role per axis before joining; never compare every pair in the pool.
 * Callers are responsible for legal candidates, copy limits and balanced cuts.
 */
export function discoverDirectionalPackages(
  pool: readonly CardRecord[], anchors: readonly CardRecord[], limit: number,
): DirectionalPackage[] {
  if (!Number.isSafeInteger(limit) || limit <= 0) return [];
  const rank = new Map<string, number>();
  type Bucket = { sources: CardRecord[]; receivers: CardRecord[] };
  const axes = new Map<string, Bucket>();
  const doublers: CardRecord[] = [];
  const creatures: CardRecord[] = [];
  for (const card of pool) {
    if (rank.has(card.oracleId) || card.typeLine.includes("Land")) continue;
    rank.set(card.oracleId, rank.size);
    if (card.typeLine.includes("Creature")) creatures.push(card);
    for (const event of cardSemantics(card).events) {
      if (event.triggerDoubler) {
        if (doublers.length < 8 && !doublers.includes(card)) doublers.push(card);
        continue;
      }
      const bucket: Bucket = axes.get(event.axis) ?? { sources: [], receivers: [] };
      axes.set(event.axis, bucket);
      const list = event.role === "source" ? bucket.sources : bucket.receivers;
      if (list.length < 8 && !list.includes(card)) list.push(card);
    }
  }

  // Prefer pieces that also connect to the starting list, without requiring
  // a pre-existing engine. This leaves room for entirely new packages.
  const connected = new Map<string, boolean>();
  function priority(card: CardRecord) {
    if (!connected.has(card.oracleId)) {
      connected.set(card.oracleId, anchors.some(a => a.oracleId !== card.oracleId &&
        (semanticLinks(a, card).length || semanticLinks(card, a).length)));
    }
    return rank.get(card.oracleId)! - (connected.get(card.oracleId) ? rank.size : 0);
  }
  type Ranked = DirectionalPackage & { score: number };
  const pairs: Ranked[] = [], triples: Ranked[] = [];
  const seen = new Set<string>();
  function offer(cards: CardRecord[], reason: string) {
    const key = JSON.stringify(cards.map(c => c.oracleId).sort());
    if (seen.has(key)) return;
    seen.add(key);
    const score = cards.reduce((n, card) => n + priority(card), 0);
    (cards.length === 2 ? pairs : triples).push({ cards, reason, score });
  }
  for (const [axis, { sources, receivers }] of axes) {
    for (const source of sources) for (const receiver of receivers) {
      if (source === receiver || !semanticLinks(source, receiver).some(link => link.axis === axis)) continue;
      offer([source, receiver], `${axis}: ${source.name} → ${receiver.name}`);
    }
  }
  // A power-limited trigger doubler can also operate on non-ETB triggers.
  for (const doubler of doublers) {
    let found = 0;
    for (const card of creatures) {
      if (card === doubler) continue;
      if (!semanticLinks(card, doubler).some(link => link.triggerDoubler)) continue;
      offer([card, doubler], `trigger: ${card.name} → ${doubler.name}`);
      if (++found === 8) break;
    }
  }
  pairs.sort((a, b) => a.score - b.score);
  // Two real edges with a shared endpoint: a chain, a redundant enabler,
  // or multiple payoffs. Unrelated high-scoring third cards cannot join.
  const neighbors = new Map<CardRecord, Ranked[]>();
  for (const pair of pairs) {
    for (const center of pair.cards) {
      const prior = neighbors.get(center) ?? [];
      for (const edge of prior) {
        const third = edge.cards.find(c => c !== center)!;
        offer([...pair.cards, third], pair.reason + "; " + edge.reason);
      }
      if (prior.length < 3) prior.push(pair);
      neighbors.set(center, prior);
    }
  }
  triples.sort((a, b) => a.score - b.score);
  const result: DirectionalPackage[] = [];
  for (let i = 0; result.length < limit && (i < pairs.length || i < triples.length); i++) {
    for (const candidate of [pairs[i], triples[i]]) {
      if (candidate && result.length < limit) result.push({ cards: candidate.cards, reason: candidate.reason });
    }
  }
  return result;
}
