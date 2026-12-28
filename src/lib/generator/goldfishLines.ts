/** Bounded decisions for the reference race, not an opposing-board simulator. */
import { canPayCostWithLands, type ParsedFaceCost, type SimCard } from "../handSimulator";

/** Check the entire turn's costs together so a coloured source cannot pay
 * twice. This also lets generic payments leave the right colour open. */
export function payment(
  sources: SimCard[], spent: ParsedFaceCost, costs: ParsedFaceCost[],
  reserve?: ParsedFaceCost,
): ParsedFaceCost | undefined {
  for (const cost of costs) {
    if (cost.mv + spent.mv + (reserve?.mv ?? 0) > sources.length) continue;
    const paid = spent.mv === 0 ? cost : {
      mv: cost.mv + spent.mv, generic: cost.generic + spent.generic, pips: spent.pips.concat(cost.pips),
    };
    const total = reserve ? {
      mv: paid.mv + reserve.mv, generic: paid.generic + reserve.generic, pips: paid.pips.concat(reserve.pips),
    } : paid;
    // Avoid exhaustive assignments of earlier pips when a colour is absent.
    if (total.pips.every((p) => sources.some((s) => !s.producesColors || p.some((c) => s.producesColors!.includes(c)))) &&
        canPayCostWithLands(total, sources)) return paid;
  }
  return undefined;
}

interface Body { power: number; toughness: number; evasive: boolean; vigilance: boolean }

/** Compare pressure with successively holding back the least costly blockers.
 * Never pass up lethal. Both lines face the same incoming creatures. */
export function combatLine<T extends Body>(
  ready: T[], alreadyBlocking: number, incoming: readonly number[], life: number,
  damageNeeded: number, bonus: number, defensive: boolean,
): T[] {
  const damage = (a: T) => Math.max(0, a.power + bonus) * (a.evasive ? 0.85 : 0.55);
  if (!ready.length || incoming.length <= alreadyBlocking) return ready;
  const holdable = ready.filter((a) => !a.vigilance)
    .sort((a, b) => damage(a) - damage(b) || b.toughness - a.toughness);
  const free = alreadyBlocking + ready.length - holdable.length;
  let pressure = ready.reduce((s, a) => s + damage(a), 0);
  if (pressure >= damageNeeded || free >= incoming.length) return ready;
  // Incoming powers are sorted largest first, as in actual block resolution.
  let taken = incoming.slice(free).reduce((sum, p) => sum + p, 0);
  let best = -Infinity, held = 0;
  for (let i = 0; ; i++) {
    const score = pressure - taken * (defensive ? 0.85 : 0.3) - (taken >= life ? 100 : 0);
    if (score > best) { best = score; held = i; }
    if (i >= holdable.length || i + free >= incoming.length) break;
    pressure -= damage(holdable[i]);
    taken -= incoming[i + free];
  }
  if (!held) return ready;
  const reserved = holdable.slice(0, held);
  return ready.filter((a) => !reserved.includes(a));
}
