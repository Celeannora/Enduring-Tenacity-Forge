/**
 * Reference-seeded deck construction. Instead of filling role quotas from the whole
 * card pool, start from proven lists of the archetype the user asked for: cards most
 * of those lists agree on form the core, and the land count and land mix follow the
 * references. The result is a starting candidate for engine play-testing against the
 * same references, never a final answer by itself.
 */

export interface ReferenceCard {
  name: string;
  quantity: number;
  isLand: boolean;
  /** True for cards that may exceed the copy limit (basic lands). */
  unlimited?: boolean;
}

export interface ConsensusCard {
  name: string;
  isLand: boolean;
  unlimited: boolean;
  /** Share of reference lists that play the card. */
  presence: number;
  /** Mean copies among the lists that play it. */
  meanCopies: number;
  /** Mean copies over all lists (presence x meanCopies). */
  weight: number;
}

export interface ConsensusOptions {
  size?: number;
  maxCopies?: number;
  /** Cards that must be in the deck at the given count (the user's build-around). */
  locked?: readonly { name: string; quantity: number; isLand?: boolean }[];
  /** Filter for legality or availability; rejected cards never enter the deck. */
  isAllowed?: (name: string) => boolean;
}

export function consensusCards(references: readonly (readonly ReferenceCard[])[]): ConsensusCard[] {
  const n = references.length;
  if (n === 0) return [];
  const acc = new Map<string, { isLand: boolean; unlimited: boolean; lists: number; copies: number }>();
  for (const list of references) {
    const total = list.reduce((s, c) => s + c.quantity, 0) || 1;
    const scale = 60 / Math.max(60, total);
    const seen = new Map<string, number>();
    for (const c of list) seen.set(c.name, (seen.get(c.name) ?? 0) + c.quantity * scale);
    for (const [name, copies] of seen) {
      const src = list.find((c) => c.name === name)!;
      const row = acc.get(name) ?? { isLand: src.isLand, unlimited: Boolean(src.unlimited), lists: 0, copies: 0 };
      row.lists += 1;
      row.copies += copies;
      acc.set(name, row);
    }
  }
  return [...acc.entries()]
    .map(([name, r]) => ({
      name,
      isLand: r.isLand,
      unlimited: r.unlimited,
      presence: r.lists / n,
      meanCopies: r.copies / r.lists,
      weight: r.copies / n,
    }))
    .sort((a, b) => b.weight - a.weight || a.name.localeCompare(b.name));
}

function median(values: number[]): number {
  const v = [...values].sort((a, b) => a - b);
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

export function buildConsensusDeck(
  references: readonly (readonly ReferenceCard[])[],
  options: ConsensusOptions = {},
): { name: string; quantity: number; isLand: boolean }[] {
  const size = options.size ?? 60;
  const cap = options.maxCopies ?? 4;
  const allowed = options.isAllowed ?? (() => true);
  const pool = consensusCards(references).filter((c) => allowed(c.name));
  const landCount = Math.round(
    median(references.map((l) => {
      const total = l.reduce((s, c) => s + c.quantity, 0) || 1;
      return (l.filter((c) => c.isLand).reduce((s, c) => s + c.quantity, 0) * size) / Math.max(size, total);
    })),
  );
  const deck = new Map<string, { quantity: number; isLand: boolean }>();
  let spells = 0;
  let lands = 0;
  for (const l of options.locked ?? []) {
    const isLand = l.isLand ?? pool.find((c) => c.name === l.name)?.isLand ?? false;
    deck.set(l.name, { quantity: l.quantity, isLand });
    if (isLand) lands += l.quantity;
    else spells += l.quantity;
  }
  const spellSlots = size - Math.max(landCount, lands);
  for (const c of pool) {
    if (c.isLand || deck.has(c.name) || spells >= spellSlots) continue;
    const qty = Math.min(cap, Math.max(1, Math.round(c.meanCopies)), spellSlots - spells);
    deck.set(c.name, { quantity: qty, isLand: false });
    spells += qty;
  }
  // Lands follow the references' mix in proportion, largest shares first; unlimited
  // lands (basics) absorb whatever the copy limit leaves over.
  const landPool = pool.filter((c) => c.isLand && !deck.has(c.name));
  const landSlots = size - spells - lands;
  const totalWeight = landPool.reduce((s, c) => s + c.weight, 0) || 1;
  let placed = 0;
  for (const c of landPool) {
    const want = Math.round((c.weight / totalWeight) * landSlots);
    const qty = Math.min(c.unlimited ? want : Math.min(cap, want), landSlots - placed);
    if (qty <= 0) continue;
    deck.set(c.name, { quantity: qty, isLand: true });
    placed += qty;
  }
  const filler = landPool.find((c) => c.unlimited);
  if (placed < landSlots && filler) {
    const row = deck.get(filler.name) ?? { quantity: 0, isLand: true };
    row.quantity += landSlots - placed;
    deck.set(filler.name, row);
  }
  return [...deck.entries()].map(([name, r]) => ({ name, quantity: r.quantity, isLand: r.isLand }));
}
