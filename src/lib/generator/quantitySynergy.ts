import { cardSemantics, semanticLinks, type SemanticEvent } from "../cardSemantics";
import type { DeckEntry } from "../legality";
import type { CardRecord } from "../types";

/** P(no hits) under an ordinary draw without replacement, not a mulligan model. */
function miss(size: number, hits: number, draws: number): number {
  if (hits === 0) return 1;
  if (size - hits < draws) return 0;
  let p = 1;
  for (let i = 0; i < draws; i++) p *= (size - hits - i) / (size - i);
  return p;
}

const clamp = (x: number) => Math.max(0, Math.min(1, x));

/**
 * Exact P(at least one from each of 1–3 groups of Oracle IDs). A shared
 * card covers both groups. For roles requiring distinct physical pieces,
 * use disjoint groups as in directedPackageAccess. Blank slots in an
 * incomplete deck can be supplied explicitly via deckSize.
 */
export function groupAccessProbability(
  entries: readonly DeckEntry[], groups: readonly (readonly string[])[], draws = 12, deckSize?: number,
): number {
  if (!groups.length || groups.length > 3 || !Number.isSafeInteger(draws) || draws < 1) return 0;
  const masks = new Map<string, number>();
  groups.forEach((ids, i) => {
    for (const id of ids) masks.set(id, (masks.get(id) ?? 0) | (1 << i));
  });
  const limit = 1 << groups.length;
  const counts = new Array<number>(limit).fill(0);
  let total = 0;
  for (const entry of entries) {
    if (entry.board !== "main") continue;
    if (!Number.isSafeInteger(entry.quantity) || entry.quantity < 0) return 0;
    counts[masks.get(entry.card.oracleId) ?? 0] += entry.quantity;
    total += entry.quantity;
  }
  const size = deckSize ?? total;
  if (!Number.isSafeInteger(size) || size < total || size <= 0) return 0;
  let p = 1;
  for (let subset = 1; subset < limit; subset++) {
    let union = 0;
    for (let mask = 1; mask < limit; mask++) if (mask & subset) union += counts[mask];
    if (!union) return 0;
    const odd = subset === 1 || subset === 2 || subset === 4 || subset === 7;
    p += (odd ? -1 : 1) * miss(size, union, Math.min(draws, size));
  }
  return clamp(p);
}

/** Fast path for the three disjoint roles used while ranking the entire card pool. */
function joint(size: number, draws: number, a: number, b: number, c = 0): number {
  if (a + b + c > size || !a || !b || draws < (c ? 3 : 2)) return 0;
  const pair = 1 - miss(size, a, draws) - miss(size, b, draws) + miss(size, a + b, draws);
  if (!c) return clamp(pair);
  return clamp(pair - miss(size, c, draws) + miss(size, a + c, draws)
    + miss(size, b + c, draws) - miss(size, a + b + c, draws));
}

type Row = { card: CardRecord; quantity: number; events: SemanticEvent[] };
type Axis = SemanticEvent["axis"];
interface Index {
  snapshot: DeckEntry[];
  rows: Map<string, Row>;
  sources: Map<Axis, Row[]>;
  receivers: Map<Axis, Row[]>;
  size: number;
}

// Candidate ranking reuses a partial mainboard for thousands of comparisons.
// The optimizer also mutates quantities in place; array identity alone is unsafe.
const indices = new WeakMap<readonly DeckEntry[], Index>();
function indexDeck(deck: readonly DeckEntry[]): Index {
  const prior = indices.get(deck);
  if (prior && prior.snapshot.length === deck.length && prior.snapshot.every((e, i) =>
    e.card === deck[i].card && e.quantity === deck[i].quantity && e.board === deck[i].board)) return prior;
  const idx: Index = {
    snapshot: deck.map(e => ({ ...e })), rows: new Map(), sources: new Map(), receivers: new Map(), size: 0,
  };
  for (const e of deck) {
    if (e.board !== "main" || !Number.isSafeInteger(e.quantity) || e.quantity <= 0) continue;
    idx.size += e.quantity;
    const priorRow = idx.rows.get(e.card.oracleId);
    if (priorRow) { priorRow.quantity += e.quantity; continue; }
    const row = { card: e.card, quantity: e.quantity, events: cardSemantics(e.card).events };
    idx.rows.set(e.card.oracleId, row);
    for (const event of row.events) {
      if (event.role === "amplifier") continue;
      const map = event.role === "source" ? idx.sources : idx.receivers;
      const rows = map.get(event.axis);
      if (!rows) map.set(event.axis, [row]);
      else if (rows[rows.length - 1] !== row) rows.push(row);
    }
  }
  indices.set(deck, idx);
  return idx;
}

/** Heuristic efficiency, not a claim that drawing a package resolves it.
 * One-shot events must wait for a receiver; repeatable permanents can be
 * deployed first. A large single event helps amount payoffs, not trigger count. */
function efficiency(source: Row, event: SemanticEvent, receiver: Row, payoff: SemanticEvent): number {
  const producer = Math.max(1, source.card.cmc);
  const setup = Math.max(1, receiver.card.cmc);
  const turn = event.repeatable
    ? Math.max(producer, setup) + Number(setup === producer)
    : Math.max(producer, setup + 1);
  const timing = 1 / (1 + 0.16 * Math.max(0, turn - 2) + 0.08 * Math.max(0, setup + producer - 4));
  const amount = Math.max(1, event.amount ?? 1);
  const scale = payoff.basis === "amount" ? 0.6 + 0.4 * amount / (amount + 2) : 1;
  const threshold = payoff.threshold && payoff.threshold > 1
    ? Math.min(1, (payoff.basis === "amount" ? amount : 1) / payoff.threshold) : 1;
  return timing * scale * threshold * (event.conditional ? 0.8 : 1)
    * (payoff.basis === "count" && !event.repeatable ? 0.8 : 1);
}

export interface PackageAccess {
  /** Exact chance of seeing the selected package by the draw horizon. */
  access: number;
  /** Distinct other Oracle identities, not copies or matched text clauses. */
  partners: number;
  /** Access discounted by the weighted cost, order and event fit of its alternatives. */
  effectiveAccess: number;
  kind: "none" | "pair" | "activated" | "amplifier";
  /** Per-copy support, normalized by the chance of seeing a single named copy. */
  support: number;
}

const empty: PackageAccess = { access: 0, partners: 0, effectiveAccess: 0, kind: "none", support: 0 };

/**
 * The anchor is already in the list or is being proposed as one copy.
 * Interchangeable direct partners form a union. A conditioned producer
 * additionally requires a distinct starter; a doubler needs both halves of
 * a compatible underlying interaction. Keep the best supported route, not
 * the sum of overlapping paths. No recursive graph traversal or pool scans.
 */
export function directedPackageAccess(
  card: CardRecord, deck: readonly DeckEntry[], deckSize = 60, draws = 12,
): PackageAccess {
  if (card.typeLine.includes("Land") || !Number.isSafeInteger(draws) || draws < 2 ||
    !Number.isSafeInteger(deckSize) || deckSize <= 0) return empty;
  const idx = indexDeck(deck);
  const size = Math.max(deckSize, idx.size);
  draws = Math.min(draws, size);
  const anchor = idx.rows.get(card.oracleId) ?? { card, quantity: 1, events: cardSemantics(card).events };
  let best = empty;
  const direct = new Map<Row, number>();
  function consider(kind: PackageAccess["kind"], copies: number, partners: number, quality: number, fixed = 0) {
    const access = joint(size, draws, anchor.quantity, copies, fixed);
    const effectiveAccess = access * quality;
    // Pay a route once per identity, not once per copy *and* once per draw.
    // The at-most 15% diversity discount distinguishes resilient alternatives
    // from a single four-of with identical access.
    const support = effectiveAccess * size / (draws * anchor.quantity) * (1 - 0.15 / partners);
    if (support > best.support) best = { kind, access, partners, effectiveAccess, support: clamp(support) };
  }

  // One fixed relay plus any independent starter. A cycle of two conditioned
  // producers cannot supply its own activation. The same Oracle ID cannot
  // occupy two positions even if it has multiple printings or abilities.
  function activated(source: Row, receiver: Row, required: Axis, quality: number) {
    let copies = 0, count = 0, total = 0;
    for (const starter of idx.sources.get(required) ?? []) {
      if (starter === source || starter === receiver) continue;
      const event = starter.events.find(e => e.role === "source" && e.axis === required && !e.requires);
      if (!event) continue;
      const input = semanticLinks(starter.card, source.card).find(e => e.axis === required && e.role === "payoff");
      if (!input) continue;
      copies += starter.quantity;
      count++;
      total += starter.quantity * efficiency(starter, event, source, input);
    }
    if (copies) consider("activated", copies, count + 1, quality * total / copies,
      source === anchor ? receiver.quantity : source.quantity);
  }

  const amplifier = anchor.events.some(e => e.role === "amplifier");
  for (const event of anchor.events) {
    if (event.role === "amplifier") {
      // The doubler's own axis is not the axis of every trigger it can
      // duplicate. A creature with a self-ETB source supplies its own
      // trigger; a triggered receiver still needs an independent producer.
      const targets = event.triggerDoubler ? idx.rows.values() : idx.receivers.get(event.axis) ?? [];
      for (const target of targets) {
        if (target === anchor) continue;
        if (event.triggerDoubler) {
          if (!semanticLinks(target.card, card).includes(event)) continue;
          const self = target.events.find(e => e.role === "source" && e.trigger === "etb" && !e.requires);
          if (self) direct.set(target, efficiency(target, self, anchor, event));
        }
        for (const payoff of target.events) {
          if (payoff.role !== "payoff") continue;
          if (!event.triggerDoubler && (payoff.axis !== event.axis || payoff.basis !== "amount")) continue;
          let copies = 0, count = 0, total = 0;
          for (const producer of idx.sources.get(payoff.axis) ?? []) {
            if (producer === anchor || producer === target) continue;
            const output = producer.events.find(e => e.role === "source" && e.axis === payoff.axis && !e.requires);
            if (!output || !semanticLinks(producer.card, target.card).includes(payoff)) continue;
            if (!event.triggerDoubler && !semanticLinks(producer.card, card).includes(event)) continue;
            copies += producer.quantity;
            count++;
            total += producer.quantity * efficiency(producer, output, target, payoff);
          }
          if (copies) consider("amplifier", copies, count + 1, total / copies / (1 + 0.15 * card.cmc), target.quantity);
        }
      }
      continue;
    }
    // Do not let incidental classes (creature, enchantment, granted
    // keywords) substitute for the event being amplified.
    if (amplifier) continue;
    const outgoing = event.role === "source";
    const others = (outgoing ? idx.receivers : idx.sources).get(event.axis);
    if (!others) continue;
    for (const other of others) {
      if (other === anchor) continue;
      const source = outgoing ? anchor : other;
      const receiver = outgoing ? other : anchor;
      const links = semanticLinks(source.card, receiver.card);
      for (const link of links) {
        if (link.axis !== event.axis || link.role !== "payoff") continue;
        for (const output of source.events) {
          if (output.role !== "source" || output.axis !== link.axis) continue;
          const quality = efficiency(source, output, receiver, link);
          if (output.requires) activated(source, receiver, output.requires, quality);
          else if (quality > (direct.get(other) ?? 0)) direct.set(other, quality);
        }
      }
    }
  }
  if (direct.size) {
    let copies = 0, total = 0;
    for (const [row, quality] of direct) {
      copies += row.quantity;
      total += quality * row.quantity;
    }
    consider(amplifier ? "amplifier" : "pair", copies, direct.size, total / copies);
  }
  return best;
}
