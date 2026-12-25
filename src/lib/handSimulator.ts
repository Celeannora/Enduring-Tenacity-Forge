/**
 * Hand Simulator — Monte Carlo goldfish tester.
 *
 * Simulates opening hands and early turns to compute:
 *  - Average land count in opening hand
 *  - Probability of a keepable hand (by configurable criteria)
 *  - Probability of casting key cards on curve
 *  - Mana flood / screw frequency
 */

import type { ColourKey } from "./mana";

export interface SimCard {
  name: string;
  cmc: number;
  manaCost: string | null;
  isLand: boolean;
  /** True for basic lands and unconditional untapped duals */
  producesColors?: ColourKey[];
}

export interface HandResult {
  hand: SimCard[];
  landCount: number;
  keepable: boolean;
  /** Cards castable by their "ideal" turn (turn == cmc, min turn 1) */
  onCurveByTurn: Record<number, string[]>;
}

export interface SimulationSummary {
  trials: number;
  avgLandsInHand: number;
  keepRate: number;
  /** % of hands with 0-1 lands (screw) */
  screwRate: number;
  /** % of hands with 5+ lands (flood) */
  floodRate: number;
  /** For each cmc value present in deck: % of trials where ≥1 copy was castable on its natural turn */
  onCurveRates: Record<number, number>;
  /** Raw per-trial results (omitted when trials > 1000 to save memory) */
  trials_detail?: HandResult[];
}

/** Seeded Mulberry32 PRNG for reproducible tests. */
export function mulberry32(seed: number) {
  return function (): number {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle<T>(arr: T[], rand: () => number): T[] {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * Determines whether a 7-card hand is keepable.
 * Default rule: 2-5 lands is keepable.
 */
export function isKeepable(
  hand: SimCard[],
  minLands = 2,
  maxLands = 5
): boolean {
  const lands = hand.filter(c => c.isLand).length;
  return lands >= minLands && lands <= maxLands;
}

export interface HandSimOptions {
  /** Emulate MTG Arena Best-of-One hand smoothing (draws candidate hands and favors land ratio closest to deck). */
  bo1Smooth?: boolean;
}

const WUBRG_SET = new Set<string>(["W", "U", "B", "R", "G"]);

export interface ParsedFaceCost {
  generic: number;
  /** Each pip requirement is the set of colors that can satisfy it (1 color for hard pips, 2 for hybrid). */
  pips: ColourKey[][];
  mv: number;
}

function parseSingleCost(cost: string | null, fallbackCmc: number): ParsedFaceCost {
  if (!cost) return { generic: Math.max(0, fallbackCmc), pips: [], mv: Math.max(0, fallbackCmc) };
  const symbols = cost.match(/\{[^}]+\}/g) ?? [];
  if (symbols.length === 0) return { generic: Math.max(0, fallbackCmc), pips: [], mv: Math.max(0, fallbackCmc) };
  let generic = 0;
  const pips: ColourKey[][] = [];
  for (const sym of symbols) {
    const inner = sym.slice(1, -1).toUpperCase();
    if (/^\d+$/.test(inner)) {
      generic += Number(inner);
    } else if (inner === "X" || inner === "Y" || inner === "Z") {
      // X defaults to 0 for minimum castability check
    } else if (WUBRG_SET.has(inner)) {
      pips.push([inner as ColourKey]);
    } else if (inner.includes("/")) {
      const parts = inner.split("/");
      if (parts.includes("P")) {
        // Phyrexian mana can be paid with 2 life if color is missing, so 0 mana floor
        continue;
      }
      const colors = parts.filter((p): p is ColourKey => WUBRG_SET.has(p));
      if (colors.length > 0) {
        if (parts.some((p) => /^\d+$/.test(p))) {
          // Twobrid like {2/W}: treat as color pip if available, else 2 generic — approximate via color pip when checking pip-first
          pips.push(colors);
        } else {
          pips.push(colors);
        }
      } else {
        generic += 1;
      }
    } else if (inner === "C") {
      generic += 1;
    }
  }
  return { generic, pips, mv: generic + pips.length };
}

export function parseCardCosts(card: SimCard): ParsedFaceCost[] {
  if (card.manaCost && card.manaCost.includes("//")) {
    const halves = card.manaCost.split("//").map((s) => s.trim()).filter(Boolean);
    if (halves.length > 0) {
      return halves.map((h) => parseSingleCost(h, card.cmc)).sort((a, b) => a.mv - b.mv);
    }
  }
  return [parseSingleCost(card.manaCost, card.cmc)];
}

/**
 * Backtracking check: can `sources` (each either `undefined` = any-color wildcard
 * for legacy fixtures, or `ColourKey[]` where `[]` = colorless-only) pay `cost`?
 */
export function canPayCostWithLands(cost: ParsedFaceCost, lands: SimCard[], maxMana = lands.length): boolean {
  const usableCount = Math.min(lands.length, maxMana);
  if (usableCount < cost.mv) return false;
  if (cost.pips.length === 0) return true;

  // Order most-constrained pips first and least-flexible lands first
  const pips = [...cost.pips].sort((a, b) => a.length - b.length);
  const sources: Array<Set<ColourKey> | null> = lands.slice(0, usableCount).map((l) =>
    l.producesColors === undefined ? null : new Set(l.producesColors)
  );
  // If we have more lands than maxMana, allow choosing ANY `usableCount` subset of `lands`
  const allSources: Array<Set<ColourKey> | null> = lands.map((l) =>
    l.producesColors === undefined ? null : new Set(l.producesColors)
  );
  if (allSources.length < cost.mv) return false;

  const used = new Array<boolean>(allSources.length).fill(false);
  function assignPip(idx: number): boolean {
    if (idx >= pips.length) return true;
    const allowed = pips[idx];
    for (let s = 0; s < allSources.length; s++) {
      if (used[s]) continue;
      const src = allSources[s];
      const matches = src === null || allowed.some((c) => src.has(c));
      if (!matches) continue;
      used[s] = true;
      if (assignPip(idx + 1)) return true;
      used[s] = false;
    }
    return false;
  }
  void sources;
  return assignPip(0);
}

/** Draw an opening hand, optionally applying MTG Arena's Best-of-One hand smoother. */
function drawOpeningHand(
  deck: SimCard[],
  handSize: number,
  rand: () => number,
  bo1Smooth = false
): { hand: SimCard[]; rest: SimCard[] } {
  if (!bo1Smooth || deck.length === 0) {
    const shuffled = shuffle(deck, rand);
    return { hand: shuffled.slice(0, handSize), rest: shuffled.slice(handSize) };
  }
  const totalLands = deck.filter((c) => c.isLand).length;
  const targetLands = (handSize * totalLands) / deck.length;
  let bestDiff = Infinity;
  let bestHand: SimCard[] = [];
  let bestRest: SimCard[] = [];
  // Arena Bo1 draws candidate hands and leans toward the deck's expected land ratio
  for (let k = 0; k < 2; k++) {
    const shuffled = shuffle(deck, rand);
    const hand = shuffled.slice(0, handSize);
    const lc = hand.filter((c) => c.isLand).length;
    const diff = Math.abs(lc - targetLands) + rand() * 0.25;
    if (diff < bestDiff) {
      bestDiff = diff;
      bestHand = hand;
      bestRest = shuffled.slice(handSize);
    }
  }
  return { hand: bestHand, rest: bestRest };
}

/**
 * Checks which non-land cards in the hand are castable by their natural turn
 * given the lands drawn, enforcing both total mana AND colored mana pips.
 */
function onCurveMap(
  hand: SimCard[],
  landsInHand: SimCard[]
): Record<number, string[]> {
  const result: Record<number, string[]> = {};
  for (const card of hand) {
    if (card.isLand) continue;
    const costs = parseCardCosts(card);
    const playableFace = costs.find((cost) => canPayCostWithLands(cost, landsInHand, landsInHand.length));
    if (playableFace) {
      const idealTurn = Math.max(1, playableFace.mv);
      if (!result[idealTurn]) result[idealTurn] = [];
      result[idealTurn].push(card.name);
    }
  }
  return result;
}

/**
 * Simulate `trials` opening hands from the given deck list.
 *
 * @param deck       Full 60-card deck as SimCard array (with duplicates)
 * @param trials     Number of Monte Carlo iterations (default 10 000)
 * @param handSize   Opening hand size (default 7)
 * @param seed       Optional PRNG seed for reproducibility
 * @param minLands   Minimum lands for a keepable hand (default 2)
 * @param maxLands   Maximum lands for a keepable hand (default 5)
 */
export function simulateHands(
  deck: SimCard[],
  trials = 10_000,
  handSize = 7,
  seed?: number,
  minLands = 2,
  maxLands = 5,
  options?: HandSimOptions
): SimulationSummary {
  const rand = mulberry32(seed ?? Date.now());
  const bo1Smooth = options?.bo1Smooth === true;

  let totalLands = 0;
  let totalKeep = 0;
  let totalScrew = 0;
  let totalFlood = 0;
  const onCurveHits: Record<number, number> = {};
  const detailedResults: HandResult[] = [];
  const storeDetail = trials <= 1000;

  for (let t = 0; t < trials; t++) {
    const { hand } = drawOpeningHand(deck, handSize, rand, bo1Smooth);
    const lands = hand.filter(c => c.isLand);
    const landCount = lands.length;

    totalLands += landCount;
    if (landCount <= 1) totalScrew++;
    if (landCount >= 5) totalFlood++;

    const keepable = isKeepable(hand, minLands, maxLands);
    if (keepable) totalKeep++;

    const onCurve = onCurveMap(hand, lands);
    for (const [turnStr, cards] of Object.entries(onCurve)) {
      const turn = Number(turnStr);
      if (cards.length > 0) {
        onCurveHits[turn] = (onCurveHits[turn] ?? 0) + 1;
      }
    }

    if (storeDetail) {
      detailedResults.push({ hand, landCount, keepable, onCurveByTurn: onCurve });
    }
  }

  // Collect all effective minimum-face CMC values present among non-land cards
  const nonLands = deck.filter(c => !c.isLand);
  const cmcValues = [...new Set(nonLands.map(c => Math.max(1, parseCardCosts(c)[0]?.mv ?? c.cmc)))];
  const onCurveRates: Record<number, number> = {};
  for (const cmc of cmcValues) {
    onCurveRates[cmc] = parseFloat(((onCurveHits[cmc] ?? 0) / trials).toFixed(4));
  }

  const summary: SimulationSummary = {
    trials,
    avgLandsInHand: parseFloat((totalLands / trials).toFixed(3)),
    keepRate: parseFloat((totalKeep / trials).toFixed(4)),
    screwRate: parseFloat((totalScrew / trials).toFixed(4)),
    floodRate: parseFloat((totalFlood / trials).toFixed(4)),
    onCurveRates,
  };

  if (storeDetail) summary.trials_detail = detailedResults;

  return summary;
}

/**
 * Simulate draws through turn N (goldfish) to determine when a key card
 * is likely to be drawn and whether mana exists to cast it.
 *
 * Returns the distribution of "first turn card is castable" across trials.
 */
export interface GoldfishResult {
  cardName: string;
  /** turn -> fraction of trials where card was first castable on that turn */
  firstCastableTurnDistribution: Record<number, number>;
  /** fraction of trials where card was never castable within the simulated turns */
  neverCastable: number;
  avgFirstCastableTurn: number;
}

export function goldfishCard(
  deck: SimCard[],
  targetName: string,
  maxTurns = 10,
  trials = 10_000,
  onDraw = true,
  seed?: number,
  options?: HandSimOptions
): GoldfishResult {
  const rand = mulberry32(seed ?? Date.now());
  const bo1Smooth = options?.bo1Smooth === true;
  const targetTemplate = deck.find(c => c.name === targetName);
  const targetCosts = targetTemplate ? parseCardCosts(targetTemplate) : [];
  const turnHits: Record<number, number> = {};
  let neverCount = 0;
  let totalFirstTurn = 0;
  let foundCount = 0;

  for (let t = 0; t < trials; t++) {
    const { hand, rest } = drawOpeningHand(deck, 7, rand, bo1Smooth);
    let drawIdx = 0;
    const landsDrawn = hand.filter(c => c.isLand);
    const handSet = new Set(hand.map(c => c.name));
    let firstCastable: number | null = null;

    for (let turn = 1; turn <= maxTurns; turn++) {
      // Draw for turn (skip turn 1 on the play)
      if (turn > 1 || onDraw) {
        const drawn = rest[drawIdx];
        if (drawn) {
          drawIdx++;
          if (drawn.isLand) landsDrawn.push(drawn);
          handSet.add(drawn.name);
        }
      }

      // Land drop assumed every turn up to available lands, enforcing colored pips
      const manaAvailable = Math.min(landsDrawn.length, turn);

      if (targetTemplate && handSet.has(targetName)) {
        if (targetCosts.some(cost => canPayCostWithLands(cost, landsDrawn, manaAvailable))) {
          firstCastable = turn;
          break;
        }
      }
    }

    if (firstCastable !== null) {
      turnHits[firstCastable] = (turnHits[firstCastable] ?? 0) + 1;
      totalFirstTurn += firstCastable;
      foundCount++;
    } else {
      neverCount++;
    }
  }

  const distribution: Record<number, number> = {};
  for (const [turn, count] of Object.entries(turnHits)) {
    distribution[Number(turn)] = parseFloat((count / trials).toFixed(4));
  }

  return {
    cardName: targetName,
    firstCastableTurnDistribution: distribution,
    neverCastable: parseFloat((neverCount / trials).toFixed(4)),
    avgFirstCastableTurn:
      foundCount > 0
        ? parseFloat((totalFirstTurn / foundCount).toFixed(2))
        : -1,
  };
}

/**
 * Convert a deck record list (name + quantity) into a flat SimCard array
 * suitable for the simulator.
 */
export function deckToSimCards(
  entries: Array<{ name: string; quantity: number; cmc: number; manaCost: string | null; typeLine: string; producedManaJson?: string }>
): SimCard[] {
  const result: SimCard[] = [];
  for (const entry of entries) {
    const isLand = entry.typeLine.toLowerCase().includes("land");
    let producesColors: ColourKey[] | undefined;
    if (isLand && entry.producedManaJson) {
      try {
        producesColors = JSON.parse(entry.producedManaJson) as ColourKey[];
      } catch {
        producesColors = [];
      }
    }
    for (let i = 0; i < entry.quantity; i++) {
      result.push({
        name: entry.name,
        cmc: entry.cmc,
        manaCost: entry.manaCost,
        isLand,
        producesColors,
      });
    }
  }
  return result;
}
