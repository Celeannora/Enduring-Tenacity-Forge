/**
 * Chooses a deck's lands from what its spells need. Every legal land that makes
 * two or more of the deck's colours competes with basics; the mix that casts the
 * most spells on time wins. Name-free: mana, timing and life costs are read from
 * oracle text, so new lands and other formats work without a list.
 */
import type { CardRecord, ManaColor } from "../types";
import { maxCopiesForCard, type DeckEntry } from "../legality";
import { isCardLegalInFormat, type ConstructedFormat } from "../formats";
import { parseCardCosts } from "../handSimulator";

const TYPE_COLOR: Record<string, ManaColor> = { plains: "W", island: "U", swamp: "B", mountain: "R", forest: "G" };
const TYPES = Object.keys(TYPE_COLOR);
/**
 * How much an untapped land matters on turns 1-5. Later turns count less because
 * the player can usually choose which land to play tapped.
 */
const TURN_WEIGHT = [0.5, 1, 1, 0.6, 0.3];
const TURN_WEIGHT_TOTAL = TURN_WEIGHT.reduce((a, b) => a + b, 0);
/** Share of spells a deck of only tapped lands effectively loses. */
const TAPPED_COST = 0.45;
/** A few tapped lands are nearly free: you play another land that turn and save them for a spare one. */
const TAPPED_CURVE = 1.7;

interface Source { weight: number; needsTypes?: string[] }
export interface LandFacts {
  types: string[];
  /** Entry rule: how likely the land is untapped when played on a given turn. */
  entry: { kind: "untapped" | "tapped" | "early" | "late" | "life" | "types" | "rare"; types?: string[]; until?: number };
  sources: Partial<Record<ManaColor, Source>>;
  /** Expected life paid over a game, in rough "payments". */
  life: number;
  basic: boolean;
}

const parseColors = (json: string | null | undefined): ManaColor[] => {
  try {
    const v: unknown = JSON.parse(json || "[]");
    return Array.isArray(v) ? v.filter((c): c is ManaColor => typeof c === "string" && "WUBRG".includes(c)) : [];
  } catch { return []; }
};
const typesIn = (s: string) => TYPES.filter((t) => new RegExp(`\\b${t}\\b`).test(s));

/** Read a land's colours, entry timing and life cost from its text. */
export function landFacts(card: CardRecord): LandFacts {
  const text = (card.oracleText ?? "").toLowerCase();
  const types = typesIn(card.typeLine.toLowerCase());
  let entry: LandFacts["entry"] = { kind: "untapped" };
  const tapLine = text.split("\n").find((l) => /enters (?:the battlefield )?tapped/.test(l));
  if (tapLine) {
    if (/pay \d+ life/.test(tapLine)) entry = { kind: "life" };
    else if (/two or fewer other lands/.test(tapLine)) entry = { kind: "early", until: 3 };
    else if (/first, second, or third turn/.test(tapLine)) entry = { kind: "early", until: 3 };
    else if (/two or more other lands/.test(tapLine)) entry = { kind: "late" };
    else if (/unless you control/.test(tapLine) && typesIn(tapLine).length) entry = { kind: "types", types: typesIn(tapLine) };
    else if (/unless/.test(tapLine)) entry = { kind: "rare" };
    else entry = { kind: "tapped" };
  }
  const sources: LandFacts["sources"] = {};
  let life = entry.kind === "life" ? 1 : 0;
  const produced = card.producedManaJson ? parseColors(card.producedManaJson) : parseColors(card.colorIdentityJson);
  const addLines = text.replace(/\([^)]*\)/g, "").split("\n")
    // Only the land's own tap ability makes mana; "when turned face up, add" and "other lands have" do not.
    .filter((l) => /^[^:"]*\{t\}[^:"]*:[^"]*\badd\b/.test(l));
  for (const color of produced) {
    let best: Source | undefined = types.some((t) => TYPE_COLOR[t] === color) ? { weight: 1 } : undefined;
    for (const line of addLines) {
      if (!line.includes(`{${color.toLowerCase()}}`) && !/any (?:one )?color|chosen color/.test(line)) continue;
      const cost = line.split(":")[0];
      let weight = 1;
      let needsTypes: string[] | undefined;
      if (/spend this mana only/.test(line)) weight *= 0.35;
      if (/\{\d+\}|\{[wubrg](?:\/[wubrg])?\}|sacrifice/.test(cost)) weight *= 0.4;
      if (/pay \d+ life|damage to you/.test(line)) life = Math.max(life, 1.5);
      if (/activate only if/.test(line)) {
        const named = typesIn(line);
        if (named.length) needsTypes = named;
        else weight *= 0.4;
      }
      if (!best || weight > best.weight || (weight === best.weight && best.needsTypes && !needsTypes)) best = { weight, needsTypes };
    }
    sources[color] = best ?? { weight: text ? 0.2 : 1 };
  }
  return { types, entry, sources, life, basic: /^basic/i.test(card.typeLine) };
}

/** P(at least `need` successes) drawing n from N lands of which S (may be fractional) qualify. */
function atLeast(need: number, n: number, N: number, S: number): number {
  const exact = (s: number) => {
    let miss = 0;
    for (let k = 0; k < need; k++) {
      if (k > s || n - k > N - s) continue;
      // C(s,k) C(N-s,n-k) / C(N,n)
      let p = 1;
      for (let i = 0; i < k; i++) p *= (s - i) / (i + 1);
      for (let i = 0; i < n - k; i++) p *= (N - s - i) / (i + 1);
      for (let i = 0; i < n; i++) p /= (N - i) / (i + 1);
      miss += p;
    }
    return Math.max(0, 1 - miss);
  };
  const s = Math.max(0, Math.min(N, S));
  const lo = Math.floor(s);
  return lo === s ? exact(lo) : exact(lo) * (lo + 1 - s) + exact(lo + 1) * (s - lo);
}

interface Need { turn: number; weight: number; groups: Array<{ colors: ManaColor[]; count: number }> }

function spellNeeds(spells: DeckEntry[]): Need[] {
  const out: Need[] = [];
  let total = 0;
  for (const { card, quantity } of spells) {
    const faces = parseCardCosts({ name: card.name, cmc: card.cmc, manaCost: card.manaCost, isLand: false });
    // Modal faces are priced by the printed front half, which is what the deck plays it for.
    const face = card.manaCost?.includes("//") ? parseCardCosts({ name: card.name, cmc: card.cmc, manaCost: card.manaCost.split("//")[0].trim(), isLand: false })[0] : faces[0];
    const groups = new Map<string, { colors: ManaColor[]; count: number }>();
    for (const pip of face.pips) {
      const key = [...pip].sort().join("");
      const g = groups.get(key) ?? { colors: pip as ManaColor[], count: 0 };
      g.count++;
      groups.set(key, g);
    }
    total += quantity;
    out.push({ turn: Math.max(1, Math.min(7, Math.round(face.mv))), weight: quantity, groups: [...groups.values()] });
  }
  for (const n of out) n.weight /= total || 1;
  return out;
}

interface Slot { card: CardRecord; facts: LandFacts; quantity: number }

function untapped(f: LandFacts, turn: number, typed: (types: string[]) => number): number {
  switch (f.entry.kind) {
    case "tapped": return 0;
    case "early": return turn <= (f.entry.until ?? 3) ? 1 : 0;
    case "late": return turn >= 3 ? 1 : 0;
    case "types": return turn === 1 ? 0 : typed(f.entry.types ?? []);
    case "rare": return turn <= 4 ? 0.1 : 0.4;
    default: return 1;
  }
}

function evaluate(slots: Slot[], needs: Need[], deckSize: number): number {
  const N = slots.reduce((n, s) => n + s.quantity, 0);
  if (N === 0) return 0;
  const typedCount = (types: string[]) => slots.reduce((n, s) => n + (s.facts.types.some((t) => types.includes(t)) ? s.quantity : 0), 0);
  // Lands a player has typically seen by each turn, among which the colours must appear.
  const seen = (turn: number) => Math.min(N, Math.max(turn, Math.round((N / deckSize) * (6 + turn))));
  const typed = (turn: number) => (types: string[]) => atLeast(1, Math.max(1, Math.min(N, seen(turn) - 1)), N, typedCount(types));
  let score = 0;
  const tappedAt = new Map<number, number>();
  const tapShare = (turn: number) => {
    let v = tappedAt.get(turn);
    if (v === undefined) {
      const t = typed(turn);
      v = slots.reduce((n, s) => n + s.quantity * (1 - untapped(s.facts, turn, t)), 0) / N;
      tappedAt.set(turn, v);
    }
    return v;
  };
  for (const need of needs) {
    const n = seen(need.turn);
    const t = typed(need.turn);
    let p = 1;
    for (const g of need.groups) {
      let S = 0;
      for (const s of slots) {
        let w = 0;
        for (const c of g.colors) {
          const src = s.facts.sources[c];
          if (src) w = Math.max(w, src.weight * (src.needsTypes ? t(src.needsTypes) : 1));
        }
        // A one-drop has to come from a land that is untapped on turn one.
        if (need.turn === 1) w *= untapped(s.facts, 1, t);
        S += w * s.quantity;
      }
      p *= atLeast(g.count, n, N, S);
    }
    score += need.weight * p;
  }
  // A land forced in tapped costs a mana that turn, whatever the deck casts.
  TURN_WEIGHT.forEach((w, i) => { score -= TAPPED_COST * (w / TURN_WEIGHT_TOTAL) * tapShare(i + 1) ** TAPPED_CURVE; });
  score -= 0.05 * slots.reduce((n, s) => n + s.quantity * s.facts.life, 0) / N;
  // Two basics keep fetch effects and nonbasic hate honest.
  const basics = slots.reduce((n, s) => n + (s.facts.basic ? s.quantity : 0), 0);
  score += 0.002 * Math.min(2, basics);
  return score;
}

/** Share of spells castable on time minus tempo and life costs; comparable between land mixes of one deck. */
export function manaBaseScore(entries: DeckEntry[]): number {
  const main = entries.filter((e) => e.board === "main");
  const lands = main.filter((e) => e.card.typeLine.includes("Land")).map((e) => ({ card: e.card, facts: landFacts(e.card), quantity: e.quantity }));
  return evaluate(lands, spellNeeds(main.filter((e) => !e.card.typeLine.includes("Land"))), main.reduce((n, e) => n + e.quantity, 0));
}

export interface SolveLandsInput {
  spells: DeckEntry[];
  /** Lands that must stay as they are. They count as sources. */
  fixed: DeckEntry[];
  allCards: CardRecord[];
  colors: ManaColor[];
  basics: Partial<Record<ManaColor, CardRecord>>;
  count: number;
  format?: ConstructedFormat;
}

/** Best mix of `count` lands for these spells. Deterministic: greedy fill, then one-for-one swaps until none helps. */
export function solveLands(input: SolveLandsInput): DeckEntry[] {
  const { spells, fixed, allCards, colors, count, format } = input;
  if (count <= 0) return [];
  const active = new Set(colors);
  const fixedCopies = new Map(fixed.map((e) => [e.card.oracleId, e]));
  const pool = new Map<string, { card: CardRecord; facts: LandFacts; cap: number }>();
  for (const color of colors) {
    const basic = input.basics[color];
    if (!basic || fixed.some((e) => e.quantityLocked && e.card.name === basic.name)) continue;
    pool.set(basic.oracleId, { card: basic, facts: landFacts(basic), cap: count });
  }
  for (const card of allCards) {
    // Transforming and modal spell/land cards are not land slots.
    if (!card.typeLine.split("//").every((t) => t.includes("Land")) || /\bBasic\b/.test(card.typeLine) || pool.has(card.oracleId)) continue;
    if (!parseColors(card.colorIdentityJson).every((c) => active.has(c)) || !isCardLegalInFormat(card, format)) continue;
    const facts = landFacts(card);
    // Mana that is restricted or costs extra does not fix a deck's colours.
    if (colors.filter((c) => (facts.sources[c]?.weight ?? 0) >= 0.5).length < 2) continue;
    const held = fixedCopies.get(card.oracleId);
    if (held?.quantityLocked) continue;
    const limit = Math.min(maxCopiesForCard(card, format), card.typeLine.includes("Legendary") ? 1 : 4) - (held?.quantity ?? 0);
    if (limit > 0) pool.set(card.oracleId, { card, facts, cap: limit });
  }
  const options = [...pool.values()].sort((a, b) => a.card.oracleId.localeCompare(b.card.oracleId));
  if (!options.length) return [];
  const needs = spellNeeds(spells);
  const deckSize = [...spells, ...fixed].reduce((n, e) => n + e.quantity, 0) + count;
  const held: Slot[] = fixed.map((e) => ({ card: e.card, facts: landFacts(e.card), quantity: e.quantity }));
  const chosen: Slot[] = options.map((o) => ({ card: o.card, facts: o.facts, quantity: 0 }));
  const score = () => evaluate([...held, ...chosen.filter((s) => s.quantity > 0)], needs, deckSize);
  const addBest = () => {
    let best = -1, bestScore = -Infinity;
    chosen.forEach((s, i) => {
      if (s.quantity >= options[i].cap) return;
      s.quantity++;
      const v = score();
      s.quantity--;
      if (v > bestScore + 1e-9) { best = i; bestScore = v; }
    });
    if (best >= 0) chosen[best].quantity++;
    return bestScore;
  };
  for (let i = 0; i < count; i++) if (!Number.isFinite(addBest())) break;
  // Each pass tries dropping one copy of every chosen land for the best replacement.
  let current = score();
  for (let pass = 0; pass < 40; pass++) {
    let bestGain = 1e-6;
    let move: [number, number] | null = null;
    chosen.forEach((from, i) => {
      if (from.quantity === 0) return;
      from.quantity--;
      chosen.forEach((to, j) => {
        if (i === j || to.quantity >= options[j].cap) return;
        to.quantity++;
        const gain = score() - current;
        to.quantity--;
        if (gain > bestGain) { bestGain = gain; move = [i, j]; }
      });
      from.quantity++;
    });
    if (!move) break;
    const [i, j] = move as [number, number];
    chosen[i].quantity--;
    chosen[j].quantity++;
    current = score();
  }
  return chosen.filter((s) => s.quantity > 0).map((s) => ({ card: s.card, quantity: s.quantity, board: "main" as const }));
}
