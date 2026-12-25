import type { CardRecord } from "../types";
import type { MetaProfile } from "../generator/interaction";

export interface GauntletLike {
  archetypes: Array<{ metaShare: number; main: Array<{ name: string; qty: number }> }>;
}

const PROTECTION = /\bward\b|\bhexproof\b|\bprotection from\b|\bindestructible\b/i;

/**
 * Derive field features from a bundled metagame snapshot and the card
 * database. Archetype lists whose cards cannot be resolved lower
 * `resolvedShare`, and consumers ignore the profile below 50%.
 */
export function buildMetaProfile(gauntlet: GauntletLike, cards: CardRecord[]): MetaProfile | null {
  const byName = new Map<string, CardRecord>();
  for (const c of cards) {
    byName.set(c.name.toLowerCase(), c);
    const front = c.name.split(" // ")[0].toLowerCase();
    if (!byName.has(front)) byName.set(front, c);
  }
  let total = 0;
  let resolved = 0;
  let pressure = 0;
  let prot = 0;
  let low = 0;
  for (const arch of gauntlet.archetypes) {
    total += arch.metaShare;
    let known = 0;
    let listed = 0;
    let cheapCreatures = 0;
    let creatures = 0;
    let protectedCopies = 0;
    let lowCopies = 0;
    for (const { name, qty } of arch.main) {
      const card = byName.get(name.toLowerCase());
      if (!card) { if (!/^(plains|island|swamp|mountain|forest)$/i.test(name)) listed += qty; continue; }
      listed += qty; known += qty;
      if (!card.typeLine.includes("Creature")) continue;
      creatures += qty;
      if (card.cmc <= 2) cheapCreatures += qty;
      if (PROTECTION.test(card.oracleText ?? "")) protectedCopies += qty;
      const toughness = Number.parseInt(card.toughness ?? "", 10);
      if (Number.isFinite(toughness) && toughness <= 2) lowCopies += qty;
    }
    if (listed === 0 || known / listed < 0.8) continue;
    resolved += arch.metaShare;
    pressure += arch.metaShare * Math.min(1, cheapCreatures / 16);
    prot += arch.metaShare * (creatures > 0 ? protectedCopies / creatures : 0);
    low += arch.metaShare * (creatures > 0 ? lowCopies / creatures : 0);
  }
  if (total <= 0 || resolved <= 0) return null;
  return {
    pressure: pressure / resolved,
    protectedShare: prot / resolved,
    lowToughnessShare: low / resolved,
    resolvedShare: resolved / total,
  };
}
