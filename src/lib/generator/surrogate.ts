/**
 * Offline early-game surrogate. Plays the first turns of many seeded games from
 * a deck list (London mulligan, land drops, greedy mana use, colour-aware
 * casting) and reports comparable 0-1 metrics. Name-free: everything is read
 * from mana cost, type line and oracle text, so it applies to any format.
 *
 * It does not claim to predict win rate. It answers narrower questions that
 * are cheap to measure and that decks lose games over: does the deck cast
 * spells on time, does it find early answers, does it assemble its plan.
 */
import type { DeckEntry } from "../legality";
import type { ColourKey } from "../mana";
import { canPayCostWithLands, mulberry32, parseCardCosts, shuffle, type SimCard } from "../handSimulator";
import { classifyInteraction } from "./interaction";
import { planAssemblyProbability, type ComboPlan } from "./comboPlan";

export interface SurrogateMetrics {
  trials: number;
  /** Fraction of games that keep a 7-card hand (before mulligans). */
  keepRate: number;
  /** Mean mulligans taken per game. */
  mulligansPerGame: number;
  /** Fraction of games that cast a spell on turn 2 or earlier. */
  playByTurn2: number;
  /** Mean fraction of available mana spent over turns 1-5. */
  manaEfficiency: number;
  /** Fraction of games that miss a land drop on turn 3 or 4. */
  stumbleRate: number;
  /** Fraction of games holding a castable answer by turn 3 / turn 4. */
  answerByTurn3: number;
  answerByTurn4: number;
  /** Fraction of games with two or more castable answers seen by turn 5. */
  twoAnswersByTurn5: number;
  /** Probability the combo plan's pieces are all drawn by turn 6; null without a plan. */
  planByTurn6: number | null;
  /** Mean total mana value of spells cast through turn 5, a rough proxy for board presence. */
  developedManaValue: number;
}

interface Sim extends SimCard {
  answer: boolean;
  /** Precomputed face costs. */
  costs: ReturnType<typeof parseCardCosts>;
}

function toSim(entries: DeckEntry[]): Sim[] {
  const out: Sim[] = [];
  for (const e of entries) {
    if (e.board !== "main") continue;
    const isLand = e.card.typeLine.includes("Land");
    let produced: ColourKey[] | undefined;
    try {
      const parsed: unknown = JSON.parse(e.card.producedManaJson || "[]");
      if (isLand && Array.isArray(parsed)) produced = parsed.filter((c): c is ColourKey => typeof c === "string" && "WUBRG".includes(c));
    } catch {
      produced = undefined;
    }
    const base: SimCard = { name: e.card.name, cmc: e.card.cmc, manaCost: e.card.manaCost, isLand, producesColors: isLand ? produced ?? [] : undefined };
    const info = classifyInteraction(e.card);
    const sim: Sim = { ...base, answer: info.kind !== "none", costs: isLand ? [] : parseCardCosts(base) };
    for (let i = 0; i < e.quantity; i++) out.push({ ...sim });
  }
  return out;
}

const castable = (card: Sim, lands: SimCard[], mana: number) => card.costs.some((c) => c.mv <= mana && canPayCostWithLands(c, lands, mana));
const cost = (card: Sim) => Math.min(...card.costs.map((c) => c.mv));

export function surrogateMetrics(entries: DeckEntry[], options: { trials?: number; seed?: number; onThePlay?: boolean; plan?: ComboPlan } = {}): SurrogateMetrics {
  const trials = options.trials ?? 2000;
  const deck = toSim(entries);
  const empty: SurrogateMetrics = { trials, keepRate: 0, mulligansPerGame: 0, playByTurn2: 0, manaEfficiency: 0, stumbleRate: 1, answerByTurn3: 0, answerByTurn4: 0, twoAnswersByTurn5: 0, planByTurn6: null, developedManaValue: 0 };
  if (deck.length < 20) return empty;
  const rand = mulberry32(options.seed ?? 20260101);
  let keeps = 0, mulls = 0, play2 = 0, effSum = 0, stumble = 0, ans3 = 0, ans4 = 0, two5 = 0, devSum = 0;

  for (let t = 0; t < trials; t++) {
    // London mulligan: draw 7, keep on 2-5 lands (2-4 after a mulligan, anything at 3 mulligans), then bottom one card per mulligan.
    let m = 0;
    let order = shuffle(deck, rand);
    for (;;) {
      const lc = order.slice(0, 7).filter((c) => c.isLand).length;
      const ok = m === 0 ? lc >= 2 && lc <= 5 : lc >= 2 && lc <= 4;
      if (ok || m >= 3) break;
      m++;
      order = shuffle(deck, rand);
    }
    mulls += m;
    if (m === 0) keeps++;
    const first7 = order.slice(0, 7);
    const bottomed: Sim[] = [];
    for (let i = 0; i < m; i++) {
      const lc = first7.filter((c) => c.isLand).length;
      const pickIdx = (() => {
        if (lc > 3) return first7.findIndex((c) => c.isLand);
        let best = -1, bestCost = -1;
        first7.forEach((c, idx) => { if (!c.isLand && cost(c) > bestCost) { best = idx; bestCost = cost(c); } });
        return best >= 0 ? best : 0;
      })();
      bottomed.push(first7.splice(pickIdx, 1)[0]);
    }
    const hand = first7;
    const library = [...hand, ...order.slice(7), ...bottomed];
    const drawn = hand.slice();
    let nextDraw = hand.length;
    const played: Sim[] = [];
    const lands: Sim[] = [];
    let spent = 0, avail = 0, cast2 = false, a3 = 0, a4 = 0, a5 = 0, dev = 0, missed = false;
    const onPlay = options.onThePlay ?? false;
    for (let turn = 1; turn <= 6; turn++) {
      if (!(turn === 1 && onPlay)) { const c = library[nextDraw++]; if (c) drawn.push(c); }
      // Land drop: prefer the land that adds the colours spells in hand still need.
      const inHandLands = drawn.filter((c) => c.isLand && !played.includes(c));
      if (inHandLands.length > 0) {
        const need = new Set<string>();
        for (const c of drawn) if (!c.isLand && !played.includes(c)) for (const f of c.costs) for (const p of f.pips) for (const col of p) need.add(col);
        const have = new Set(lands.flatMap((l) => l.producesColors ?? []));
        inHandLands.sort((a, b) => {
          const gain = (l: SimCard) => (l.producesColors ?? []).filter((x) => need.has(x) && !have.has(x)).length;
          return gain(b) - gain(a);
        });
        const land = inHandLands[0];
        played.push(land);
        lands.push(land);
      } else if (turn === 3 || turn === 4) missed = true;
      const mana = lands.length;
      // Greedy use of mana: dearest castable spell first, repeatedly, within the mana pool.
      let left = mana;
      const spells = drawn.filter((c) => !c.isLand && !played.includes(c)).sort((a, b) => cost(b) - cost(a));
      for (const s of spells) {
        const c = cost(s);
        if (c > left) continue;
        if (!castable(s, lands, mana)) continue;
        // Pay colours against the full land set; mana left is tracked as a count.
        left -= c;
        played.push(s);
        if (turn <= 5) dev += c;
        if (turn <= 2) cast2 = true;
      }
      if (turn <= 5) { spent += mana - left; avail += mana; }
      const answers = drawn.filter((c) => c.answer && !c.isLand && castable(c, lands, Math.max(mana, 0)));
      if (turn === 3) a3 = answers.length;
      if (turn === 4) a4 = answers.length;
      if (turn === 5) a5 = answers.length;
    }
    if (cast2) play2++;
    effSum += avail > 0 ? spent / avail : 0;
    if (missed) stumble++;
    if (a3 >= 1) ans3++;
    if (a4 >= 1) ans4++;
    if (a5 >= 2) two5++;
    devSum += dev;
  }
  const plan = options.plan ? planAssemblyProbability(entries, options.plan) : null;
  return {
    trials,
    keepRate: keeps / trials,
    mulligansPerGame: mulls / trials,
    playByTurn2: play2 / trials,
    manaEfficiency: effSum / trials,
    stumbleRate: stumble / trials,
    answerByTurn3: ans3 / trials,
    answerByTurn4: ans4 / trials,
    twoAnswersByTurn5: two5 / trials,
    planByTurn6: plan,
    developedManaValue: devSum / trials,
  };
}
