/**
 * Ten-turn execution probe against a fixed creature curve, not a rules engine.
 * Reads type line, mana cost, P/T and rules text without card-specific scoring.
 *
 * It models: London-style mulligans, one land drop, enters-tapped lands, colour
 * requirements, mana creatures, simple ETBs, tokens, anthems, auras, life gain,
 * mill, direct damage and drain. Outgoing damage uses a blocker discount
 * instead of simulating the defending player (see THROUGH_*). Use it to
 * compare lists, not to predict win rate.
 */
import type { CardRecord } from "../types";
import type { DeckEntry } from "../legality";
import type { ColourKey } from "../mana";
import { canPayCostWithLands, mulberry32, parseCardCosts, shuffle, type ParsedFaceCost, type SimCard } from "../handSimulator";
import { comboPlanIds, type ComboPlan } from "./comboPlan";
import { classifyInteraction } from "./interaction";
import { raceEffects, RaceEvents } from "./goldfishEvents";
import { combatLine, payment } from "./goldfishLines";
import { goldfishMetrics as legacyMetrics } from "./goldfishLegacy";

/** Share of a creature's power that connects against an average defending board. */
const THROUGH_GROUND = 0.55;
const THROUGH_EVASIVE = 0.85;
const KILL_LIFE = 20;
const OPP_CURVE = [1, 2, 2, 3, 3, 4, 4, 5, 5, 6];
const OPP_ON_CURVE = 0.85;
const MAX_TURNS = 10;
const EMPTY_EFFECTS: ReturnType<typeof raceEffects> = {
  directGain: [], creatureGain: 0, gainMill: 0, amountMill: 0, endMill: 0,
  mill: 0, selfMill: 0, lifeMill: false, spellDamage: 0, noncreatureDamage: 0, unsupported: false,
};

export interface GoldfishMetrics {
  trials: number;
  /** Mean turn of lethal damage or a failed opposing draw, 11 for no win. */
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
   * In strategy mode this counts terminal victories only. The default frozen
   * evaluator also counts surviving the horizon without a kill.
   */
  raceWinRate: number;
  /** Still alive without a win after ten turns, distinct from raceWinRate. */
  survivalRate?: number;
  deckingWinRate?: number;
  /** At least one live answer resolved by turn 4. */
  interactionRate?: number;
  /** Contained incoming pressure at turn 6 after interacting or blocking. */
  stabilizationRate?: number;
  /** Both early interaction and at least four damage by turn 6. */
  tempoRate?: number;
  /** Resolved a five-mana or larger permanent by turn four. */
  acceleratedRate?: number;
  meanOpponentMilled?: number;
  meanLifeGained?: number;
  meanGainEvents?: number;
  /** Recognized but unmodeled mechanics, not an exhaustive rules audit. */
  unsupportedOracleIds?: string[];
  /** Access only, including uncastable cards. */
  planSeenByTurn6?: number | null;
  /** In strategy mode: deployed pieces by turn 6, with a live starter when required.
   * The default frozen evaluator reports access only.
   * This does not assert a loop, an activation or a victory. */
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
  vigilance: boolean;
  legendary: boolean;
  /** Land enters tapped with no condition. */
  tapped: boolean;
  /** Cards drawn when the card resolves (spell, or creature ETB). */
  draws: number;
  /** Individual creature tokens, so repeated entry triggers stay distinct. */
  tokenCount: number;
  tokenPower: number;
  tokenToughness: number;
  /** Damage available to deal to the opponent on resolve. */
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
  effects: ReturnType<typeof raceEffects>;
  unsupported: boolean;
  damageLimit: number;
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
    vigilance: /(?:^|\n|, )vigilance\b/i.test(text),
    legendary: /Legendary/.test(card.typeLine),
    tapped: false,
    draws: 0,
    tokenCount: 0, tokenPower: 0, tokenToughness: 0,
    burn: 0,
    anthem: 0,
    attach: 0,
    producer: 0,
    rampLand: false,
    permanent: !spell && !isLand,
    toughness: 0,
    kills: 0,
    counters: false,
    lifelink: /(?:^|\n|, )lifelink\b/i.test(text),
    effects: raceEffects(card),
    unsupported: /\b(?:activate only|additional cost|choose one|wins? the game|loses? the game|instead|warp)\b|\{X\}|\/\//i.test(text) ||
      /\{[XSC]\}|\/P\}|\/\//.test(card.manaCost ?? ""),
    damageLimit: Infinity,
  };
  if (isLand) {
    g.tapped = lines.some((l) => /enters? (the battlefield )?tapped/i.test(l));
    if (/unless|activate only|you may pay/i.test(text)) g.unsupported = true;
    return g;
  }
  if (creature) {
    const p = Number.parseInt(card.power ?? "", 10);
    g.power = Number.isFinite(p) ? p : 0;
    const tf = Number.parseInt(card.toughness ?? "", 10);
    g.toughness = Number.isFinite(tf) ? tf : 0;
    if (!Number.isFinite(p) || !Number.isFinite(tf)) g.unsupported = true;
    g.haste = /(?:^|\n|, )haste\b/i.test(text);
    g.evasive = /(?:^|\n|, )(flying|menace|trample)\b|can't be blocked/i.test(text);
  }
  for (const line of lines) {
    const lower = line.toLowerCase();
    const etbOrSpell = spell || /^when .*\benters\b/i.test(line);
    if (etbOrSpell && !/:|\bif\b|\bunless\b|^whenever/i.test(line) && !/choose (?:one|two)|additional cost/i.test(text)) {
      const draw = /\bdraws? (a|an|one|two|three|four|\d+) cards?\b/i.exec(line);
      if (draw && !/each opponent|target (player|opponent) draws/i.test(lower) && !/\bmay\b.*\bdiscard\b/i.test(lower)) g.draws += numberOf(draw[1]) * (/\bmay\b/.test(lower) ? 0.8 : 1);
      const tok = /creates? (a|an|one|two|three|four|\d+) (?:tapped )?(\d+)\/(\d+)/i.exec(line);
      if (tok && !/opponent creates|target player creates/i.test(line)) {
        g.tokenCount = Math.min(12, numberOf(tok[1]));
        g.tokenPower = Number(tok[2]);
        g.tokenToughness = Number(tok[3]);
      }
      const dmg = /deals? (\d+) damage to (any target|each opponent|target player|target opponent|that player|each player)/i.exec(line);
      if (dmg && !/each player/i.test(dmg[2])) g.burn += Number.parseInt(dmg[1], 10);
      const drain = /each opponent loses (\d+) life/i.exec(line) ?? /target opponent loses (\d+) life/i.exec(line);
      if (drain && (spell || /enters/i.test(line))) g.burn += Number.parseInt(drain[1], 10);
      if (/search your library for (a|up to \w+) basic land cards?.*onto the battlefield/i.test(line)) g.rampLand = true;
    }
    const anthem = /(other )?creatures you control get \+(\d+)\/\+\d+/i.exec(line);
    if (anthem && !spell && !/:|\bif\b|until end of turn/i.test(line)) g.anthem += Number.parseInt(anthem[2], 10);
    if (/^\{t\}: add/i.test(line)) { g.producer = 1; g.producesColors = produced; }
    const att = /(?:enchanted|equipped) creature gets \+(\d+)\/[+-]?\d+/i.exec(line);
    if (att && /equipment/i.test(card.typeLine)) g.unsupported = true; // No equip payments modeled.
    else if (att) g.attach += Number.parseInt(att[1], 10);
  }
  const inter = classifyInteraction(card);
  // The reference curve casts only creatures. A noncreature-only counter,
  // unsupported target restriction or activated removal is not a live answer.
  const simple = spell && !/:|\b(?:if|unless|with|additional cost|choose one|nonblack|nonartifact)\b/i.test(text);
  if (simple && (inter.kind === "spot" || inter.kind === "edict")) {
    g.kills = 1;
    const limit = /deals? (\d+) damage|gets? -\d+\/-(\d+)/i.exec(text);
    if (limit) g.damageLimit = Number(limit[1] ?? limit[2]);
  } else if (simple && inter.kind === "sweeper" && /destroy all creatures/i.test(text)) g.kills = 99;
  else if (simple && inter.kind === "counter" && inter.instant && /counter target (?:creature )?spell\b/i.test(text)) g.counters = true;
  else if (inter.kind !== "none") { g.unsupported = true; if (spell) g.face.costs = []; }
  if (/\b(?:choose one|additional cost)\b/i.test(text) || /\{[XSC]\}|\/P\}|\/\//.test(card.manaCost ?? "")) g.face.costs = [];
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
  return !shape.requireStarter || shape.starters.some((s) => seen.has(s));
}

export function goldfishMetrics(
  entries: DeckEntry[],
  options: { trials?: number; seed?: number; plan?: ComboPlan; archetype?: string; strategyScoring?: boolean } = {},
): GoldfishMetrics {
  if (options.strategyScoring !== true) return legacyMetrics(entries, options);
  const trials = options.trials ?? 400;
  const deck = toDeck(entries);
  const shape = planShape(options.plan);
  const defensive = options.archetype === "Control" || options.archetype === "Prison";
  const unsupportedOracleIds = [...new Set(deck.filter((c) => c.unsupported || c.effects.unsupported).map((c) => c.oracleId))];
  const zero: GoldfishMetrics = {
    trials, unsupportedOracleIds, meanKillTurn: MAX_TURNS + 1, killByTurn5: 0, killByTurn7: 0, killByTurn9: 0, screwRate: 1, colourScrewRate: 1, floodRate: 1,
    survivalRate: 0, deckingWinRate: 0, interactionRate: 0, stabilizationRate: 0, tempoRate: 0, acceleratedRate: 0,
    meanLifeGained: 0, meanGainEvents: 0, meanOpponentMilled: 0, planSeenByTurn6: shape ? 0 : null,
    doNothingRate: 1, raceWinRate: 0, manaUse: 0, powerByTurn5: 0, functionalRate: 0, planByTurn6: shape ? 0 : null, planBFunctionalRate: shape ? 0 : null,
  };
  if (deck.length < 20 || !Number.isSafeInteger(trials) || trials < 1) return zero;
  const spellCards = deck.filter((c) => !c.isLand);
  const avgSpellCmc = spellCards.reduce((s, c) => s + c.cmc, 0) / (spellCards.length || 1);
  const landsNeeded = Math.max(2, Math.min(3, Math.round(avgSpellCmc)));
  const seed = options.seed ?? 20260101;
  let survived = 0, decked = 0, interactive = 0, stable = 0, tempo = 0, seenPlan = 0;
  let milled = 0, gained = 0, gainEvents = 0, accelerated = 0;
  let raceWins = 0, killSum = 0, k5 = 0, k7 = 0, k9 = 0, screw = 0, colourScrew = 0, flood = 0, idle = 0, useSum = 0, powSum = 0, func = 0;
  let planYes = 0, planNo = 0, planNoFunc = 0;

  for (let t = 0; t < trials; t++) {
    // A faster kill in one trial must not change the next trial's shuffle.
    const rand = mulberry32(seed + t);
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
    const race = new RaceEvents();
    let damage = 0;
    let killTurn = MAX_TURNS + 1;
    let failedDraw = false, answered = false, blocked = false, tempoHit = false, earlyPayoff = false;
    let opp: number[] = [];
    let castTurns123 = 0;
    let spellsByT5 = 0;
    let powerT5 = 0;
    let planAt6 = false, accessAt6 = false;
    let useNum = 0, useDen = 0;
    let landsT4 = 0;
    let floodTurns = 0;
    let colourBlocked = false;
    const draw = (n: number) => {
      for (let i = 0; i < n; i++) {
        const c = library.shift();
        if (!c) { failedDraw = true; return; }
        hand.push(c);
        seen.add(c.oracleId);
      }
    };

    for (let turn = 1; turn <= MAX_TURNS; turn++) {
      race.gainedThisTurn = 0;
      if (turn > 1) draw(1);
      if (failedDraw) break;
      const producers = board.filter((b) => b.producer);
      const startBoard = board.slice();
      // Land drop: prefer an untapped land when a spell can use it, otherwise a tapped land is free value.
      let tapped: GCard | undefined;
      const landCands = hand.filter((c) => c.isLand);
      if (landCands.length > 0) {
        const wantSpells = hand.filter((c) => !c.isLand);
        const pick = (candidate: GCard) => {
          const trial = [...play, candidate, ...producers];
          let value = candidate.producesColors?.length ?? 0;
          // Value fixing the colours this hand needs.
          for (const s of wantSpells) if (s.face.costs.some((cst) => cst.mv <= trial.length && canPayCostWithLands(cst, trial, trial.length))) value += 3;
          if (candidate.tapped) value -= wantSpells.some((s) => s.cmc <= play.length + producers.length + 1) ? 2.5 : 0.5;
          return value;
        };
        const best = [...landCands].sort((a, b) => pick(b) - pick(a))[0];
        hand.splice(hand.indexOf(best), 1);
        play.push(best);
        if (best.tapped) tapped = best;
      }
      const sources = [...play.filter((l) => l !== tapped), ...producers];
      const manaStart = sources.length;
      let spent: ParsedFaceCost = { mv: 0, generic: 0, pips: [] };
      let castThisTurn = 0;
      const reserve = defensive || (options.archetype === "Tempo" && board.some((b) => b.creature))
        ? hand.find((c) => c.counters && castable(c, sources, manaStart))?.face.costs[0] : undefined;
      const observePlan = (casting: GCard, event?: ComboPlan["events"][number]) => {
        if (!shape || turn > 6 || planAt6) return;
        if (shape.requireStarter && (!event || !shape.starters.includes(casting.oracleId) ||
            (options.plan?.events.length && !options.plan.events.includes(event)))) return;
        const live = new Set(board.map((b) => b.oracleId));
        live.add(casting.oracleId);
        planAt6 = planDone(shape, live);
      };
      // Count a controlled creature entering only for observers already present.
      const enter = (body: GCard) => {
        board.push(body);
        if (!body.creature) return;
        for (const observer of board) {
          if (observer !== body && observer.effects.creatureGain) {
            race.gain(observer.effects.creatureGain, board);
            observePlan(observer, "lifegain");
          }
        }
      };
      for (let guard = 0; guard < 12; guard++) {
        const candidates = hand.filter((c) => !c.isLand && !c.counters && c.cmc <= manaStart - spent.mv &&
          (!c.kills || c.burn || opp.some((threat) => threat <= c.damageLimit)) &&
          (!c.attach || board.some((b) => b.creature)) &&
          !(c.legendary && board.some((b) => b.oracleId === c.oracleId)))
          .sort((a, b) => b.cmc - a.cmc || Number(b.creature) - Number(a.creature));
        let paid: ParsedFaceCost | undefined;
        const choice = candidates.find((c) => {
          paid = payment(sources, spent, c.face.costs, c.kills && opp.length ? undefined : reserve);
          return !!paid;
        });
        if (!choice || !paid) break;
        hand.splice(hand.indexOf(choice), 1);
        if (turn <= 4 && choice.permanent && paid.mv - spent.mv >= 5) earlyPayoff = true;
        spent = paid;
        castThisTurn++;
        if (!choice.creature) {
          for (const { effects } of board) damage += effects.noncreatureDamage + (choice.permanent ? 0 : effects.spellDamage);
          if (damage >= KILL_LIFE) break;
        }
        const handBefore = hand.length;
        if (choice.draws) draw(Math.floor(choice.draws) + (rand() < choice.draws % 1 ? 1 : 0));
        if (failedDraw) break;
        if (choice.rampLand) {
          const li = library.findIndex((c) => c.isLand);
          if (li >= 0) { const [ld] = library.splice(li, 1); play.push(ld); }
        }
        // Flexible damage chooses removal OR face, never both.
        const target = opp.findIndex((p) => p <= choice.damageLimit);
        const remove = choice.kills && target >= 0 &&
          (!choice.burn || (damage + choice.burn < KILL_LIFE && (defensive || race.life <= 8)));
        if (remove) {
          if (choice.kills >= 99) {
            opp = [];
            for (let i = board.length - 1; i >= 0; i--) if (board[i].creature) board.splice(i, 1);
          } else opp.splice(target, 1);
          if (turn <= 4) answered = true;
        } else damage += choice.burn;
        if (choice.permanent) enter(choice);
        for (let i = 0; i < choice.tokenCount; i++) enter({
          ...choice, oracleId: "", creature: true, power: choice.tokenPower, toughness: choice.tokenToughness, haste: false, evasive: false,
          anthem: 0, attach: 0, producer: 0, effects: EMPTY_EFFECTS, lifelink: false, vigilance: false,
        });
        const effects = choice.effects;
        for (const amount of effects.directGain) race.gain(amount, board);
        race.mill(effects.mill + (effects.lifeMill ? race.life : 0));
        if (effects.selfMill) library.splice(0, effects.selfMill);
        if (!shape?.requireStarter) observePlan(choice);
        else {
          if (effects.directGain.length) observePlan(choice, "lifegain");
          if (hand.length > handBefore) observePlan(choice, "draw");
          if (!remove && choice.burn) observePlan(choice, "lifeloss");
        }
        if (damage >= KILL_LIFE) break;
      }
      if (failedDraw) break;
      if (turn >= 2 && turn <= 6 && hand.some((c) => c.face.costs.length && c.cmc <= manaStart && c.cmc > 0 && !castable(c, sources, manaStart))) colourBlocked = true;
      const aura = board.reduce((s, b) => s + b.attach, 0);
      const anthems = board.reduce((s, b) => s + b.anthem, 0);
      // Mana creatures assigned to the mana pool cannot double as attackers or blockers.
      const bodies = board.filter((b) => b.creature && !producers.includes(b));
      const ready = bodies.filter((b) => startBoard.includes(b) || b.haste);
      const attackers = damage >= KILL_LIFE ? [] :
        combatLine(ready, bodies.length - ready.length, opp, race.life, KILL_LIFE - damage, anthems, defensive);
      for (const a of attackers) {
        const power = Math.max(0, a.power + anthems);
        damage += power * (a.evasive ? THROUGH_EVASIVE : THROUGH_GROUND);
        if (a.lifelink && power) { race.gain(power, board); observePlan(a, "lifegain"); }
      }
      if (attackers.length) damage += aura * THROUGH_GROUND;
      if (damage >= KILL_LIFE) killTurn = turn;
      else {
        for (const b of board) if (b.effects.endMill) race.mill(b.effects.endMill * race.gainedThisTurn);
        if (race.opponentDrawFailed()) { killTurn = turn; decked++; }
      }
      if (killTurn > MAX_TURNS) {
        const attackingOpp = opp.slice();
        for (const blocker of bodies) {
          if (!blocker.vigilance && attackers.includes(blocker)) continue;
          const target = attackingOpp.shift();
          if (target === undefined) break;
          blocked = true;
          if (blocker.lifelink) race.gain(blocker.power + anthems, board);
          if (blocker.toughness + anthems <= target) board.splice(board.indexOf(blocker), 1);
          if (blocker.power + anthems >= target) opp.splice(opp.indexOf(target), 1);
        }
        race.life -= attackingOpp.reduce((x, y) => x + y, 0);
        if (race.life > 0 && rand() < OPP_ON_CURVE) {
          const counter = hand.find((c) => c.counters && payment(sources, spent, c.face.costs));
          if (counter) {
            spent = payment(sources, spent, counter.face.costs)!;
            hand.splice(hand.indexOf(counter), 1);
            castThisTurn++;
            if (turn <= 4) answered = true;
          } else opp.unshift(OPP_CURVE[turn - 1]);
        }
      }
      if (turn <= 3) castTurns123 += castThisTurn;
      if (turn <= 5) spellsByT5 += castThisTurn;
      if (turn >= 2 && turn <= 6 && manaStart > 0) { useNum += spent.mv; useDen += manaStart; }
      if (turn === 4) landsT4 = play.length;
      if (turn === 5) powerT5 = board.filter((b) => b.creature).reduce((s, b) => s + b.power + anthems, 0) + aura;
      if (turn === 6 && race.life >= 8 && (answered || blocked) && opp.reduce((s, p) => s + p, 0) <= 4) stable++;
      if (turn <= 6 && shape && !accessAt6) accessAt6 = planDone(shape, seen);
      if (turn <= 6 && answered && damage >= 4 && race.life > 0 && !tempoHit) { tempo++; tempoHit = true; }
      const mana = manaStart - spent.mv;
      if (turn >= 5 && turn <= 9 && mana >= 3 && hand.some((c) => c.isLand) && !hand.some((c) => !c.isLand && c.cmc <= mana)) floodTurns++;
      if (killTurn <= MAX_TURNS || race.life <= 0) break;
    }
    killSum += killTurn;
    if (killTurn <= MAX_TURNS) raceWins++;
    else if (!failedDraw && race.life > 0) survived++;
    if (answered) interactive++;
    if (earlyPayoff) accelerated++;
    if (accessAt6) seenPlan++;
    gainEvents += race.gainEvents;
    gained += race.gained;
    milled += race.milled;
    if (killTurn <= 5) k5++;
    if (killTurn <= 7) k7++;
    if (killTurn <= 9) k9++;
    if (killTurn >= 4 && landsT4 < landsNeeded) screw++;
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
    survivalRate: survived / trials,
    deckingWinRate: decked / trials,
    interactionRate: interactive / trials,
    stabilizationRate: stable / trials,
    tempoRate: tempo / trials,
    acceleratedRate: accelerated / trials,
    meanLifeGained: gained / trials,
    meanGainEvents: gainEvents / trials,
    meanOpponentMilled: milled / trials,
    planSeenByTurn6: shape ? seenPlan / trials : null,
    unsupportedOracleIds,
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
