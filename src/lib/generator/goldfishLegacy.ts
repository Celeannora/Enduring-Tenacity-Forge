// Frozen evaluator from afd46a5. Keep intact for baseline comparisons until
// the experimental evaluator clears the original regression gate.
/**
 * Goldfish simulator: plays whole games (turns 1-10) with no opponent, from the
 * oracle text of the cards alone, and reports how fast and how reliably a deck
 * executes. Name-free: every ability is read from type line, mana cost, P/T and
 * rules text, so it applies to any format and any card pool.
 *
 * It models: London-style mulligans, one land drop, enters-tapped lands, colour
 * requirements, mana creatures, ETB/spell card draw, tokens, anthems, auras and
 * equipment, direct damage and drain. It does not model an opposing board, so
 * clock speed is discounted for blockers instead (see THROUGH_*). Use it to
 * compare lists, not to predict win rate.
 */
import type { CardRecord } from "../types";
import type { DeckEntry } from "../legality";
import type { ColourKey } from "../mana";
import { canPayCostWithLands, mulberry32, parseCardCosts, shuffle, type ParsedFaceCost, type SimCard } from "../handSimulator";
import { comboPlanIds, type ComboPlan } from "./comboPlan";
import { classifyInteraction } from "./interaction";

/** Share of a creature's power that connects against an average defending board. */
const THROUGH_GROUND = 0.55;
const THROUGH_EVASIVE = 0.85;
const KILL_LIFE = 20;
const OPP_CURVE = [1, 2, 2, 3, 3, 4, 4, 5, 5, 6];
const OPP_ON_CURVE = 0.85;
const MAX_TURNS = 10;

export interface GoldfishMetrics {
  trials: number;
  /** Mean turn the opponent reaches 0 life (capped at MAX_TURNS + 1). */
  meanKillTurn: number;
  killByTurn5: number;
  killByTurn7: number;
  killByTurn9: number;
  /** Fraction of games with too few lands on turn 4 for the deck's own curve (2-3 lands needed). */
  screwRate: number;
  /** Fraction of games where a spell within the available mana count stayed uncastable on colours in turns 2-6. */
  colourScrewRate: number;
  /** Mean share of turns 5-9 that end with 3+ mana unspent (nothing left to cast). */
  floodRate: number;
  /** Fraction of games that cast nothing in turns 1-3. */
  doNothingRate: number;
  /** Mean share of available mana spent in turns 2-6. */
  manaUse: number;
  /** Mean power on board at the end of turn 5. */
  powerByTurn5: number;
  /** Fraction of games that function (3+ spells by turn 5 and 55%+ of mana used in turns 2-6). */
  functionalRate: number;
  /**
   * Race against a reference aggro opponent (curve of 1,2,2,3,3,4,4,5 power creatures, 85% on-curve):
   * share of games where the deck kills first or is still alive after turn 10. Rewards removal, blockers, lifegain and a fast clock.
   */
  raceWinRate: number;
  /** Fraction of games where the combo plan is assembled by turn 6; null without a plan. */
  planByTurn6: number | null;
  /** Plan B: functional rate in games where the plan was not assembled; null without a plan. */
  planBFunctionalRate: number | null;
}

interface Face {
  costs: ParsedFaceCost[];
  cmc: number;
}

interface GCard extends SimCard {
  oracleId: string;
  face: Face;
  creature: boolean;
  power: number;
  haste: boolean;
  evasive: boolean;
  /** Land enters tapped with no condition. */
  tapped: boolean;
  /** Cards drawn when the card resolves (spell, or creature ETB). */
  draws: number;
  /** Extra power in tokens created on resolve. */
  tokenPower: number;
  /** Damage dealt to the opponent on resolve (face share already applied). */
  burn: number;
  /** Static +N power to each other creature. */
  anthem: number;
  /** Auras/equipment: power added to one creature. */
  attach: number;
  /** Adds generic mana each turn (mana creature or rock). */
  producer: number;
  /** Puts a land onto the battlefield from the library. */
  rampLand: boolean;
  permanent: boolean;
  toughness: number;
  /** Creature-kill spell: 1 = one creature, 99 = every creature. */
  kills: number;
  /** Counterspell: stops the opponent's next creature. */
  counters: boolean;
  lifelink: boolean;
  /** Life gained on resolve. */
  lifeGain: number;
}

const NUM: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, x: 2 };
const numberOf = (word: string | undefined): number => (word ? NUM[word.toLowerCase()] ?? (Number.parseInt(word, 10) || 0) : 0);

function sentences(text: string): string[] {
  return text.replace(/\([^)]*\)/g, " ").split(/\n|(?<=\.)\s/).map((s) => s.trim()).filter(Boolean);
}

function toGCard(card: CardRecord): GCard {
  const isLand = card.typeLine.includes("Land");
  const text = (card.oracleText ?? "").replace(/\u2212/g, "-");
  const lines = sentences(text);
  const creature = /Creature/.test(card.typeLine.split("//")[0]);
  const spell = /Instant|Sorcery/.test(card.typeLine.split("//")[0]);
  const base: SimCard = { name: card.name, cmc: card.cmc, manaCost: card.manaCost, isLand };
  let produced: ColourKey[] = [];
  try {
    const parsed: unknown = JSON.parse(card.producedManaJson || "[]");
    if (Array.isArray(parsed)) produced = parsed.filter((c): c is ColourKey => typeof c === "string" && "WUBRG".includes(c));
  } catch {
    produced = [];
  }
  if (isLand) base.producesColors = produced;
  const g: GCard = {
    ...base,
    oracleId: card.oracleId,
    face: { costs: isLand ? [] : parseCardCosts(base), cmc: card.cmc },
    creature,
    power: 0,
    haste: false,
    evasive: false,
    tapped: false,
    draws: 0,
    tokenPower: 0,
    burn: 0,
    anthem: 0,
    attach: 0,
    producer: 0,
    rampLand: false,
    permanent: !spell && !isLand,
    toughness: 0,
    kills: 0,
    counters: false,
    lifelink: /\blifelink\b/i.test(text),
    lifeGain: 0,
  };
  if (isLand) {
    g.tapped = lines.some((l) => /enters? (the battlefield )?tapped/i.test(l) && !/unless|if you|if an opponent|if you control|you may pay/i.test(l));
    return g;
  }
  if (creature) {
    const p = Number.parseInt(card.power ?? "", 10);
    g.power = Number.isFinite(p) ? p : 2;
    const tf = Number.parseInt(card.toughness ?? "", 10);
    g.toughness = Number.isFinite(tf) ? tf : 2;
    g.haste = /\bhaste\b/i.test(text);
    g.evasive = /\b(flying|menace|trample|can't be blocked|unblockable)\b/i.test(text);
  }
  for (const line of lines) {
    const lower = line.toLowerCase();
    const triggered = /^(whenever|at the beginning|if|as long as)/i.test(line) && !/enters/i.test(line);
    const etbOrSpell = spell || /^when(ever)? .*\benters\b/i.test(line) || /^when .* enters/i.test(line) || !triggered;
    if (etbOrSpell && !/^\{.*\}.*:/.test(line)) {
      const draw = /\bdraws? (a|an|one|two|three|four|\d+) cards?\b/i.exec(line);
      if (draw && !/each opponent|target (player|opponent) draws/i.test(lower) && !/\bmay\b.*\bdiscard\b/i.test(lower)) g.draws += numberOf(draw[1]) * (/\bmay\b/.test(lower) ? 0.8 : 1);
      const tok = /creates? (a|an|one|two|three|four|\d+) (?:tapped )?(\d+)\/(\d+)/i.exec(line);
      if (tok) g.tokenPower += numberOf(tok[1]) * Number.parseInt(tok[2], 10);
      const dmg = /deals? (\d+) damage to (any target|each opponent|target player|target opponent|that player|each player)/i.exec(line);
      if (dmg && (spell || /enters/i.test(line))) g.burn += Number.parseInt(dmg[1], 10) * (/any target/i.test(dmg[2]) ? 0.5 : 1);
      const drain = /each opponent loses (\d+) life/i.exec(line) ?? /target opponent loses (\d+) life/i.exec(line);
      if (drain && (spell || /enters/i.test(line))) g.burn += Number.parseInt(drain[1], 10);
      if (/search your library for (a|up to \w+) basic land cards?.*onto the battlefield/i.test(line)) g.rampLand = true;
    }
    const anthem = /(other )?creatures you control get \+(\d+)\/\+\d+/i.exec(line);
    if (anthem) g.anthem += Number.parseInt(anthem[2], 10);
    if (/\{t\}.*: add \{?[wubrgc0-9]/i.test(line) || /^\{t\}: add/i.test(line)) g.producer += 1;
    const att = /(?:enchanted|equipped) creature gets \+(\d+)\/[+-]?\d+/i.exec(line);
    if (att) g.attach += Number.parseInt(att[1], 10);
  }
  const inter = classifyInteraction(card);
  if (inter.kind === "spot" || inter.kind === "edict") g.kills = 1;
  else if (inter.kind === "sweeper") g.kills = 99;
  else if (inter.kind === "counter") g.counters = true;
  for (const line of lines) {
    const gain = /\bgain (\d+) life/i.exec(line);
    if (gain && (spell || /^when(ever)? .*\benters\b/i.test(line)) && !/whenever you gain/i.test(line)) g.lifeGain += Number.parseInt(gain[1], 10);
  }
  if (/\b(aura|equipment)\b/i.test(card.typeLine)) g.permanent = true;
  return g;
}

function toDeck(entries: DeckEntry[]): GCard[] {
  const out: GCard[] = [];
  for (const e of entries) {
    if (e.board !== "main") continue;
    const g = toGCard(e.card);
    for (let i = 0; i < e.quantity; i++) out.push({ ...g });
  }
  return out;
}

const castable = (card: GCard, lands: SimCard[], mana: number) =>
  card.face.costs.some((c) => c.mv <= mana && canPayCostWithLands(c, lands, mana));

interface PlanShape {
  groups: Array<{ hubIds: string[]; partnerIds: string[] }>;
  starters: string[];
  requireStarter: boolean;
}

function planShape(plan: ComboPlan | undefined): PlanShape | null {
  if (!plan || comboPlanIds(plan).size === 0) return null;
  const groups = plan.groups?.length ? plan.groups : [{ hubIds: plan.hubIds, partnerIds: plan.partnerIds }];
  return { groups, starters: plan.starterIds, requireStarter: plan.requireStarter };
}

function planDone(shape: PlanShape, seen: Set<string>): boolean {
  const group = shape.groups.some(
    (g) => g.hubIds.some((h) => seen.has(h)) && (g.partnerIds.length === 0 || g.partnerIds.some((p) => seen.has(p))),
  );
  if (!group) return false;
  return !shape.requireStarter || shape.starters.length === 0 || shape.starters.some((s) => seen.has(s));
}

export function goldfishMetrics(
  entries: DeckEntry[],
  options: { trials?: number; seed?: number; plan?: ComboPlan } = {},
): GoldfishMetrics {
  const trials = options.trials ?? 400;
  const deck = toDeck(entries);
  const shape = planShape(options.plan);
  const zero: GoldfishMetrics = {
    trials, meanKillTurn: MAX_TURNS + 1, killByTurn5: 0, killByTurn7: 0, killByTurn9: 0, screwRate: 1, colourScrewRate: 1, floodRate: 1,
    doNothingRate: 1, raceWinRate: 0, manaUse: 0, powerByTurn5: 0, functionalRate: 0, planByTurn6: shape ? 0 : null, planBFunctionalRate: shape ? 0 : null,
  };
  if (deck.length < 20) return zero;
  const spellCards = deck.filter((c) => !c.isLand);
  const avgSpellCmc = spellCards.reduce((s, c) => s + c.cmc, 0) / (spellCards.length || 1);
  const landsNeeded = Math.max(2, Math.min(3, Math.round(avgSpellCmc)));
  const rand = mulberry32(options.seed ?? 20260101);
  let raceWins = 0, killSum = 0, k5 = 0, k7 = 0, k9 = 0, screw = 0, colourScrew = 0, flood = 0, idle = 0, useSum = 0, powSum = 0, func = 0;
  let planYes = 0, planNo = 0, planNoFunc = 0;

  for (let t = 0; t < trials; t++) {
    // London mulligan with a simple keep rule.
    let order = shuffle(deck, rand);
    let mulls = 0;
    for (; mulls < 3; mulls++) {
      const lands = order.slice(0, 7).filter((c) => c.isLand).length;
      if (lands >= (mulls === 0 ? 2 : 2) && lands <= (mulls === 0 ? 5 : 4)) break;
      order = shuffle(deck, rand);
    }
    let hand = order.slice(0, 7);
    let library = order.slice(7);
    // Bottom the worst cards: excess lands first, then the most expensive spells.
    for (let i = 0; i < mulls; i++) {
      const landsInHand = hand.filter((c) => c.isLand).length;
      const idx = landsInHand > 3
        ? hand.findIndex((c) => c.isLand)
        : hand.reduce((best, c, j) => (!c.isLand && c.cmc > (hand[best]?.cmc ?? -1) ? j : best), hand.findIndex((c) => !c.isLand));
      const [bottom] = hand.splice(Math.max(0, idx), 1);
      library = [...library, bottom];
    }
    const seen = new Set<string>(hand.map((c) => c.oracleId));
    const play: GCard[] = []; // lands in play
    const board: GCard[] = [];
    let producers = 0;
    let damage = 0;
    let killTurn = MAX_TURNS + 1;
    let ourLife = 20;
    let oppKill = Infinity;
    let opp: number[] = [];
    let castTurns123 = 0;
    let spellsByT5 = 0;
    let powerT5 = 0;
    let planAt6: boolean | null = null;
    let useNum = 0, useDen = 0;
    let landsT4 = 0;
    let floodTurns = 0;
    let colourBlocked = false;
    const draw = (n: number) => {
      for (let i = 0; i < n; i++) {
        const c = library.shift();
        if (!c) return;
        hand.push(c);
        seen.add(c.oracleId);
      }
    };

    for (let turn = 1; turn <= MAX_TURNS; turn++) {
      if (turn > 1) draw(1);
      const startBoard = board.slice();
      // Land drop: prefer an untapped land when a spell can use it, otherwise a tapped land is free value.
      const landCands = hand.filter((c) => c.isLand);
      if (landCands.length > 0) {
        const wantSpells = hand.filter((c) => !c.isLand);
        const pick = (candidate: GCard) => {
          const trial = [...play, candidate];
          let value = candidate.producesColors?.length ?? 0;
          // Value fixing the colours this hand needs.
          for (const s of wantSpells) if (s.face.costs.some((cst) => cst.mv <= trial.length + producers && canPayCostWithLands(cst, trial, trial.length + producers))) value += 3;
          if (candidate.tapped) value -= wantSpells.some((s) => s.cmc <= play.length + producers + 1) ? 2.5 : 0.5;
          return value;
        };
        const best = [...landCands].sort((a, b) => pick(b) - pick(a))[0];
        hand.splice(hand.indexOf(best), 1);
        play.push(best);
        if (best.tapped) (best as GCard & { _fresh?: boolean })._fresh = true;
      }
      const usableLands = play.filter((l) => !(l as GCard & { _fresh?: boolean })._fresh);
      for (const l of play) delete (l as GCard & { _fresh?: boolean })._fresh;
      let mana = usableLands.length + producers;
      const manaStart = mana;
      // Wildcard sources stand in for mana creatures.
      const sources: SimCard[] = [...usableLands, ...Array.from({ length: producers }, () => ({ name: "producer", cmc: 0, manaCost: null, isLand: true } as SimCard))];
      let spent = 0;
      let castThisTurn = 0;
      for (let guard = 0; guard < 12; guard++) {
        const options2 = hand
          .filter((c) => !c.isLand && c.cmc <= mana && castable(c, sources, mana) && !c.counters && !(c.kills > 0 && opp.length === 0))
          .sort((a, b) => b.cmc - a.cmc || Number(b.creature) - Number(a.creature));
        // Attachments need a creature.
        const choice = options2.find((c) => c.attach === 0 || board.some((b) => b.creature));
        if (!choice) break;
        const mv = Math.max(0, Math.min(...choice.face.costs.map((c) => c.mv)));
        hand.splice(hand.indexOf(choice), 1);
        mana -= mv; spent += mv; castThisTurn++;
        if (choice.draws) draw(Math.floor(choice.draws) + (rand() < choice.draws % 1 ? 1 : 0));
        if (choice.rampLand) {
          const li = library.findIndex((c) => c.isLand);
          if (li >= 0) { const [ld] = library.splice(li, 1); play.push(ld); }
        }
        if (choice.producer && choice.creature) producers++;
        else if (choice.producer && !choice.creature) producers++;
        damage += choice.burn;
        ourLife += choice.lifeGain;
        if (choice.kills > 0 && opp.length > 0) {
          if (choice.kills >= 99) opp = [];
          else { opp.sort((a, b) => b - a); opp.shift(); }
        }
        if (choice.tokenPower > 0) board.push({ ...choice, creature: true, power: choice.tokenPower, haste: false, evasive: false, anthem: 0, attach: 0, producer: 0, draws: 0, tokenPower: 0, burn: 0 });
        if (choice.permanent) board.push(choice);
        // Sources list must grow when producers arrive mid-turn (summoning sick), so leave it.
      }
      if (turn >= 2 && turn <= 6 && hand.some((c) => !c.isLand && c.cmc <= manaStart && c.cmc > 0 && !castable(c, sources, manaStart))) colourBlocked = true;
      // Combat.
      const aura = board.reduce((s, b) => s + b.attach, 0);
      const anthems = board.reduce((s, b) => s + b.anthem, 0);
      const attackers = board.filter((b) => b.creature && (startBoard.includes(b) || b.haste));
      let attackPower = 0;
      for (const a of attackers) {
        const base = a.power + anthems;
        attackPower += base * (a.evasive ? THROUGH_EVASIVE : THROUGH_GROUND);
      }
      if (attackers.length > 0) attackPower += aura * THROUGH_GROUND;
      damage += attackPower;
      for (const a of attackers) if (a.lifelink) ourLife += a.power + anthems;
      if (damage >= KILL_LIFE && killTurn > MAX_TURNS) killTurn = turn;
      // Opponent's turn: a reference aggro deck. Its creatures from earlier turns attack; ours that stayed home block.
      if (killTurn > MAX_TURNS) {
        const attackingOpp = opp.slice().sort((a, b) => b - a);
        const blockers = board.filter((b) => b.creature && !attackers.includes(b));
        for (const blocker of blockers) {
          const target = attackingOpp.shift();
          if (target === undefined) break;
          if (blocker.toughness + anthems <= target) board.splice(board.indexOf(blocker), 1);
          if (blocker.power + anthems >= target) opp.splice(opp.indexOf(target), 1);
        }
        ourLife -= attackingOpp.reduce((x, y) => x + y, 0);
        if (ourLife <= 0 && oppKill === Infinity) oppKill = turn + 0.5;
        if (rand() < OPP_ON_CURVE) {
          const counter = hand.find((c) => c.counters && c.cmc <= mana);
          if (counter) { hand.splice(hand.indexOf(counter), 1); mana -= counter.cmc; }
          else opp.push(OPP_CURVE[Math.min(turn - 1, OPP_CURVE.length - 1)]);
        }
      }
      if (turn <= 3) castTurns123 += castThisTurn;
      if (turn <= 5) spellsByT5 += castThisTurn;
      if (turn >= 2 && turn <= 6 && manaStart > 0) { useNum += spent; useDen += manaStart; }
      if (turn === 4) landsT4 = play.length;
      if (turn === 5) powerT5 = board.filter((b) => b.creature).reduce((s, b) => s + b.power + anthems, 0) + aura;
      if (turn === 6 && shape) planAt6 = planDone(shape, seen);
      if (turn >= 5 && turn <= 9 && mana >= 3 && hand.some((c) => c.isLand) && !hand.some((c) => !c.isLand && c.cmc <= mana)) floodTurns++;
    }
    killSum += killTurn;
    if (killTurn <= MAX_TURNS ? killTurn <= oppKill : oppKill === Infinity) raceWins++;
    if (killTurn <= 5) k5++;
    if (killTurn <= 7) k7++;
    if (killTurn <= 9) k9++;
    if (landsT4 < landsNeeded) screw++;
    if (colourBlocked) colourScrew++;
    flood += floodTurns / 5;
    if (castTurns123 === 0) idle++;
    useSum += useDen > 0 ? useNum / useDen : 0;
    powSum += powerT5;
    const functional = spellsByT5 >= 3 && (useDen > 0 ? useNum / useDen : 0) >= 0.55;
    if (functional) func++;
    if (shape) {
      if (planAt6) planYes++;
      else { planNo++; if (functional) planNoFunc++; }
    }
  }
  return {
    trials,
    meanKillTurn: killSum / trials,
    raceWinRate: raceWins / trials,
    killByTurn5: k5 / trials,
    killByTurn7: k7 / trials,
    killByTurn9: k9 / trials,
    screwRate: screw / trials,
    colourScrewRate: colourScrew / trials,
    floodRate: flood / trials,
    doNothingRate: idle / trials,
    manaUse: useSum / trials,
    powerByTurn5: powSum / trials,
    functionalRate: func / trials,
    planByTurn6: shape ? planYes / trials : null,
    planBFunctionalRate: shape ? (planNo > 0 ? planNoFunc / planNo : 1) : null,
  };
}
