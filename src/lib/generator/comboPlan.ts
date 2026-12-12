/**
 * Combo plan: turns a set of detected two-card packages into copy-count
 * targets and a deck-level assembly probability.
 *
 * Everything here derives from package structure and oracle text only; no
 * card name appears in the rules. The plan models three interchangeable
 * classes:
 *  - hub: the card shared by the most packages (the bottleneck piece),
 *  - partners: every card that completes a package with the hub, which are
 *    substitutable for one another,
 *  - starters: cheap cards that produce the event the loop is waiting on,
 *    required only when a package declares an unmet prerequisite.
 */
import type { DeckEntry } from "../legality";
import type { VerifiedCombo } from "./comboLookup";

export type ComboEvent = "lifegain" | "lifeloss" | "draw" | "discard" | "sacrifice";

const TRIGGER_EVENTS: Array<[ComboEvent, RegExp]> = [
  ["lifegain", /whenever you gain life/i],
  ["lifeloss", /whenever (?:an opponent|a player|each opponent|target opponent|an opposing player) loses life/i],
  ["draw", /whenever you draw (?:a|your)/i],
  ["discard", /whenever you discard/i],
  ["sacrifice", /whenever you sacrifice|whenever (?:a|another) [^.]*is sacrificed/i],
];

const PRODUCER_EVENTS: Array<[ComboEvent, RegExp]> = [
  ["lifegain", /you gain (?:\d+|x|that much|twice that much) life|gains? (?:\d+|x) life|\blifelink\b|create[s]? [^.]*\bfood\b|you gain life equal/i],
  ["lifeloss", /(?:each|target|an|any) opponents? loses? (?:\d+|x) life|deals? (?:\d+|x) damage to (?:each|target|any) (?:opponent|other target|target)|each opponent loses life/i],
  ["draw", /\bdraws? (?:a|\d+|x|two|three) cards?/i],
  ["discard", /\bdiscards? (?:a|\d+|x|two|three) cards?/i],
  ["sacrifice", /\bsacrifice (?:a|another|target)\b/i],
];

export function triggerEvents(text: string): ComboEvent[] {
  return TRIGGER_EVENTS.filter(([, re]) => re.test(text)).map(([event]) => event);
}

export function producesEvent(text: string, event: ComboEvent): boolean {
  return PRODUCER_EVENTS.some(([e, re]) => e === event && re.test(text));
}

/** Recognised prerequisite phrases. Unknown phrases return null (unknown, not satisfied). */
export function prerequisiteEvents(prerequisites: string | undefined): ComboEvent[] | null {
  const text = prerequisites?.trim();
  if (!text) return [];
  const events = new Set<ComboEvent>();
  const sentences = text.split(/[.\n]+/).map((s) => s.trim()).filter(Boolean);
  for (const s of sentences) {
    const m = /^you have a way to (gain life|lose life|draw (?:a )?cards?|discard (?:a )?cards?|sacrifice [a-z ]+)$/i.exec(s);
    if (!m) return null;
    const what = m[1].toLowerCase();
    if (what.startsWith("gain")) { events.add("lifegain"); events.add("lifeloss"); }
    else if (what.startsWith("lose")) { events.add("lifeloss"); events.add("lifegain"); }
    else if (what.startsWith("draw")) events.add("draw");
    else if (what.startsWith("discard")) events.add("discard");
    else events.add("sacrifice");
  }
  return [...events];
}

export interface ComboPlanGroup {
  hubId: string;
  partnerIds: string[];
  packageIds: string[];
  events: ComboEvent[];
  requireStarter: boolean;
}

/** Group anchored two-card packages around their most-shared (hub) card. */
export function compileComboGroups(
  packages: VerifiedCombo[],
  pinned: Set<string>,
  available: (oracleId: string) => boolean,
  maxGroups = 2,
  pieceText: (oracleId: string) => string = () => "",
): ComboPlanGroup[] {
  const pairs = packages
    .filter((p) => p.cardOracleIds.length === 2 && p.cardOracleIds[0] !== p.cardOracleIds[1])
    .filter((p) => p.cardOracleIds.every(available));
  // A pinned card's partners may be best served by a shared card that is not
  // pinned itself, so include packages one hop away from the pinned cards.
  const reach = new Set(pinned);
  for (const p of pairs) if (p.cardOracleIds.some((id) => pinned.has(id))) for (const id of p.cardOracleIds) reach.add(id);
  const usable = pairs
    .filter((p) => p.cardOracleIds.some((id) => reach.has(id)))
    .filter((p) => !p.prerequisites?.trim() ? true : prerequisiteEvents(p.prerequisites) !== null)
    .filter((p) => Object.values(p.requiredQuantities ?? {}).every((q) => q <= 1));
  const groups: ComboPlanGroup[] = [];
  let remaining = usable;
  const covered = new Set<string>();
  while (groups.length < maxGroups && remaining.length > 0) {
    const degree = new Map<string, number>();
    for (const p of remaining) for (const id of p.cardOracleIds) degree.set(id, (degree.get(id) ?? 0) + 1);
    const hubId = [...degree.entries()].sort((a, b) =>
      b[1] - a[1] || Number(pinned.has(b[0])) - Number(pinned.has(a[0])) || a[0].localeCompare(b[0]))[0][0];
    const mine = remaining.filter((p) => p.cardOracleIds.includes(hubId));
    const partners = new Set<string>();
    const events = new Set<ComboEvent>();
    let requireStarter = false;
    for (const p of mine) {
      for (const id of p.cardOracleIds) if (id !== hubId) partners.add(id);
      const pre = prerequisiteEvents(p.prerequisites) ?? [];
      if (p.prerequisites?.trim()) {
        requireStarter = true;
        for (const e of pre) events.add(e);
        for (const id of p.cardOracleIds) for (const e of triggerEvents(pieceText(id))) events.add(e);
      }
    }
    groups.push({ hubId, partnerIds: [...partners].sort(), packageIds: mine.map((p) => p.id), events: [...events], requireStarter });
    covered.add(hubId);
    for (const id of partners) covered.add(id);
    remaining = remaining.filter((p) => !p.cardOracleIds.some((id) => covered.has(id)));
  }
  return groups;
}

/** Chosen deck-level plan, stored on GenerateOptions after construction. */
export interface ComboPlan {
  hubIds: string[];
  partnerIds: string[];
  starterIds: string[];
  requireStarter: boolean;
  /** Events the loop can be started with; any cheap producer in the deck counts as a starter. */
  events: ComboEvent[];
  /** Independent alternative routes; the plan is assembled when ANY group is complete. */
  groups?: Array<{ hubIds: string[]; partnerIds: string[] }>;
}

export function comboPlanIds(plan: ComboPlan | undefined): Set<string> {
  return new Set(plan ? [...plan.hubIds, ...plan.partnerIds, ...plan.starterIds] : []);
}

/** P(no card from a set of m copies in the first d draws of an N-card deck). */
function pNone(N: number, m: number, d: number): number {
  if (m <= 0) return 1;
  if (N - m < d) return 0;
  let p = 1;
  for (let i = 0; i < d; i++) p *= (N - m - i) / (N - i);
  return p;
}

/** P(at least one card from every class in the first `draws` cards). Classes must be disjoint. */
export function classCoverageProbability(deckSize: number, classCopies: number[], draws: number): number {
  const k = classCopies.length;
  if (k === 0) return 0;
  if (classCopies.some((c) => c <= 0)) return 0;
  let total = 0;
  for (let mask = 0; mask < 1 << k; mask++) {
    let m = 0;
    let bits = 0;
    for (let i = 0; i < k; i++) if (mask & (1 << i)) { m += classCopies[i]; bits++; }
    total += (bits % 2 === 0 ? 1 : -1) * pNone(deckSize, m, draws);
  }
  return Math.max(0, Math.min(1, total));
}

/** Probability the plan's classes are all in hand by turn 6 on the play (12 cards). */
export function planAssemblyProbability(entries: DeckEntry[], plan: ComboPlan, draws = 12): number {
  const counts = new Map<string, number>();
  let size = 0;
  for (const e of entries) {
    if (e.board !== "main") continue;
    counts.set(e.card.oracleId, (counts.get(e.card.oracleId) ?? 0) + e.quantity);
    size += e.quantity;
  }
  if (size < 40) return 0;
  const sum = (ids: string[]) => ids.reduce((s, id) => s + (counts.get(id) ?? 0), 0);
  const routes = plan.groups && plan.groups.length > 0 ? plan.groups : [{ hubIds: plan.hubIds, partnerIds: plan.partnerIds }];
  let starters = 0;
  if (plan.requireStarter) {
    // Every cheap producer in the deck starts the loop, planned or not.
    const planned = new Set([...plan.hubIds, ...plan.partnerIds]);
    for (const e of entries) {
      if (e.board !== "main" || planned.has(e.card.oracleId) || e.card.cmc > 3 || e.card.typeLine.includes("Land")) continue;
      const text = e.card.oracleText ?? "";
      if (plan.events.some((ev) => producesEvent(text, ev))) starters += e.quantity;
    }
  }
  const classesFor = (group: Array<{ hubIds: string[]; partnerIds: string[] }>) => {
    const classes = group.flatMap((g) => [sum(g.hubIds), sum(g.partnerIds)]);
    if (plan.requireStarter) classes.push(starters);
    return classes;
  };
  // P(any route completes) by inclusion-exclusion over routes. Routes are disjoint
  // card sets, so a hub from one route never pairs with a partner from another.
  let total = 0;
  for (let mask = 1; mask < 1 << routes.length; mask++) {
    const chosen = routes.filter((_, i) => mask & (1 << i));
    total += (chosen.length % 2 === 1 ? 1 : -1) * classCoverageProbability(size, classesFor(chosen), draws);
  }
  return Math.max(0, Math.min(1, total));
}
