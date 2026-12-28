import { isCardFlow, isConditional, isManaSink, standaloneValue, STANDALONE_FLOOR } from "./playability";
import { countLandSources } from '../landSources';
import { isComboPackagePresent } from './comboRequirements';
import { interactionScoreTerm, interactionValue } from "./interaction";
import { classCoverageProbability, comboPlanIds, planAssemblyProbability } from "./comboPlan";
import { cardSemantics } from "../cardSemantics";
import { directedPackageAccess } from "./quantitySynergy";
import { generationMainboardSize } from "./validation";
import type { CardRecord } from "../types";
import type { DeckEntry } from "../legality";
import type { Archetype } from "../archetype";
import { assignRoles, isThreat, type CardRole } from "../roles";
import { computePowerScore, isSingletonFormat } from "../powerScore";
import type { ConstructedFormat } from "../formats";
import { IDEAL_CURVES, recommendColorSources, parsePips, type ArchetypeCurveProfile } from "../manaBase";
import type { DeckScenarioCoverage, GenerateOptions, KeywordFocus, ScoreBreakdown } from "./types";
import { axisScore, crossAxisCompositionBonus, keywordFocusToAxes, summarizeSynergyConnections, synergyDensityMultiplier, tribalCardBonus } from "./synergyModel";
import { colorAffinity } from "./colorWeights";
import {
  getCardConfig,
  getDeckConfig,
  KEYWORD_VALUE_MATRIX,
  type MTGKeyword,
} from "../config/scoringConfig";
import { computeMetaPerformance } from "../meta/metaScoring";
import { getBundledMetaContext } from "../meta/snapshot";
import { computeCardAdvantageScore } from "../scoreEngine";
import { getCompetitivePower } from "../competitivePower";
import { scoreCandidate, tallyRoleCounts } from "./seedSynergy";
import {
  ARCHETYPE_PROFILES,
  computeProfileLoss,
  computeRedundancyScore,
  rolesToBuckets,
  cmcToCurveBin,
  type CurveBin,
  type RoleBucket,
} from "../config/archetypeProfiles";
import { computeScenarioRobustness, simulateCardAgainstScenario } from "../simulation/scenarioSimulator";
import type { OpponentScenario } from "../simulation/scenarioTypes";

/**
 * Research-backed scoring engine.
 *
 * Per-card score:
 *   cardScore(c, deck) =
 *     roleWeight(archetype, c) * powerScore(c)            // base power × role fit
 *   + axis fit and supported event routes, weighted by draw access
 *   + keywordBonus(c, keywordFocus)                       // user mechanic preference
 *   - cmcPenalty(c, archetype, speed)                     // off-curve penalty
 *   - pricePenalty(c, totalBudgetUsd)                     // budget pressure
 *
 * Whole-deck score:
 *   deckScore(deck, opts) =
 *     Σ cardScore(c, deck)
 *   - 4.0 * curveDeviation(deck, archetype, speed)        // Wasserstein-1 vs ideal
 *   - 6.0 * (1 - manaBaseCoverage(deck))                  // Frank Karsten coverage
 *
 * Higher = better. Optimizer maximizes this.
 */

// Per-archetype role multipliers — how much each card type matters.
const ROLE_WEIGHT: Record<Archetype, Partial<Record<CardRole | "Threat" | "default", number>>> = {
  Aggro:     { Beater: 2.1, EvasiveThreat: 2.3, Removal: 1.8, Protection: 1.2, BoardWipe: 0.05, Counterspell: 0.1, CardDraw: 0.8, Ramp: 0.2, Threat: 1.8, default: 0.55 },
  Midrange:  { Beater: 1.6, EvasiveThreat: 1.6, ValueEngine: 2.4, Removal: 2.2, Discard: 2.0, CardDraw: 1.8, BoardWipe: 1.4, Counterspell: 1.4, Threat: 1.5, default: 0.8 },
  Control:   { BoardWipe: 2.7, Counterspell: 2.8, CardDraw: 2.4, Removal: 2.4, Discard: 2.0, Bounce: 1.7, Finisher: 1.5, default: 0.45 },
  Tempo:     { EvasiveThreat: 2.4, Counterspell: 2.3, Bounce: 2.0, Removal: 1.8, Discard: 1.7, CardDraw: 1.5, Threat: 1.5, default: 0.65 },
  Combo:     { Tutor: 2.4, CardDraw: 2.0, Ramp: 1.6, Counterspell: 1.8, Discard: 1.8, Finisher: 1.5, default: 0.75 },
  Ramp:      { Ramp: 2.5, LandFetch: 2.2, BoardWipe: 1.8, Removal: 1.6, Finisher: 1.9, CardDraw: 1.5, default: 0.65 },
  Prison:    { BoardWipe: 2.2, Removal: 2.2, Counterspell: 2.0, CardDraw: 1.8, ValueEngine: 1.6, Finisher: 1.4, default: 0.5 },
  Unknown:   { Removal: 1.9, Counterspell: 1.5, Discard: 1.5, CardDraw: 1.4, Threat: 1.3, default: 0.75 },
};

const ARCHETYPE_TO_CURVE_PROFILE: Record<Archetype, ArchetypeCurveProfile> = {
  Aggro: "aggro", Tempo: "aggro",
  Midrange: "midrange",
  Control: "control", Prison: "control",
  Combo: "combo", Ramp: "control",
  Unknown: "midrange",
};

const KEYWORD_PATTERNS: Record<KeywordFocus, RegExp> = {
  Flying:    /\bflying\b/i,
  Trample:   /\btrample\b/i,
  Tokens:    /\b(create|creates) .* token/i,
  "Go-Wide Tokens": /\b(create|creates) .* token|tokens you control|creatures you control get/i,
  Sacrifice: /\bsacrifice (a|an|another)\b/i,
  Aristocrats: /\bsacrifice|whenever .* dies|each opponent loses|drain/i,
  Graveyard: /\bgraveyard\b/i,
  Reanimator: /return .* from your graveyard|reanimate|graveyard/i,
  Mill: /\bmill|put .* library .* graveyard/i,
  Lifegain:  /\bgain (\d+|x) life|\blifelink\b/i,
  Counters:  /\b\+1\/\+1 counter|\bcounter on\b/i,
  "+1/+1 Counters": /\b\+1\/\+1 counter|proliferate|adapt|evolve/i,
  Discard:   /\bdiscard(?:s|ed|ing)?\b|target (?:opponent|player) discards|each (?:opponent|player) discards|whenever .* discards/i,
  "Hand Disruption": /target (?:opponent|player) reveals|target (?:opponent|player) discards|each opponent discards|look at .* hand|exile .* from .* hand|opponent.*discard/i,
  "Self-Discard/Looting": /you may discard|discard a card:?|draw .* discard|discard .* draw|loot|rummage|from your graveyard|return .* from your graveyard/i,
  Spellslinger: /instant or sorcery|whenever you cast|magecraft|storm/i,
  Prowess: /\bprowess\b|whenever you cast .* noncreature/i,
  "ETB/Blink": /enters the battlefield|exile .* then return|blink|flicker/i,
  Enchantress: /enchantment|constellation|whenever you cast an enchantment/i,
  Artifacts: /artifact|treasure token|clue token|food token/i,
  Ramp: /add \{|search your library for .* land|mana/i,
  "Big Mana": /add \{|search your library for .* land|mana|costs? .* less|x spell|x damage/i,
  "Tribal Support": /choose a creature type|creatures? of the chosen type|other .* you control get|for each .* you control/i,
  "Voltron/Auras": /aura|equip|enchanted creature|equipped creature|get[s]? \+|has lifelink|has flying/i,
  Stompy: /trample|power [4-9]|gets \+\d\/\+\d|creatures you control get/i,
  "Flash/Draw-Go": /\bflash\b|as though .* flash|counter target|draw .* card|instant|until end of turn|return target/i,
  "Evasion Tempo": /\bflying\b|\bmenace\b|can't be blocked|unblockable|return target|counter target|tap target/i,
  "Artifacts/Tokens": /artifact|treasure token|clue token|food token|map token|blood token|whenever .* artifact|for each artifact/i,
  "Draw-Go Control": /counter target|draw .* card|instant|flash|destroy target|exile target/i,
};

export function roleMultiplier(card: CardRecord, archetype: Archetype): number {
  const weights = ROLE_WEIGHT[archetype];
  const def = weights.default ?? 1.0;
  const roles = assignRoles(card);
  if (roles.length === 0) return def;

  let max = def;
  if (isThreat(roles) && weights.Threat) max = Math.max(max, weights.Threat);
  for (const r of roles) {
    const w = weights[r];
    if (w !== undefined && w > max) max = w;
  }
  return max;
}

export function keywordBonus(card: CardRecord, focus: KeywordFocus[] | undefined): number {
  if (!focus || focus.length === 0) return 0;
  const haystack = (card.oracleText ?? "") + " " + (card.keywordsJson ?? "") + " " + (card.typeLine ?? "");
  let bonus = 0;
  for (const kw of focus) {
    if (KEYWORD_PATTERNS[kw].test(haystack)) bonus += 4;
  }
  return bonus;
}

export function focusCardBonus(card: CardRecord, options: GenerateOptions): number {
  const focusEntries = options.focusEntries ?? [];
  if (focusEntries.length === 0) return 0;
  return focusEntries.some((entry) => entry.card.oracleId === card.oracleId) ? 14 : 0;
}

/**
 * Soft-prefer bonus. Cards in `preferEntries` are not pinned into the deck,
 * but receive a strong score boost so the optimizer is much more likely to
 * include them. Smaller than focusCardBonus because the card isn't locked.
 */
export function preferCardBonus(card: CardRecord, options: GenerateOptions): number {
  const preferEntries = options.preferEntries ?? [];
  if (preferEntries.length === 0) return 0;
  if (!preferEntries.some((entry) => entry.card.oracleId === card.oracleId)) return 0;
  const roles = assignRoles(card);
  let bonus = 55;
  if (roles.includes("Ramp") || roles.includes("LandFetch")) bonus += 16;
  if (roles.includes("CardDraw") || roles.includes("Tutor")) bonus += 14;
  if (roles.some((role) => ["Removal", "Counterspell", "BoardWipe", "Bounce", "Discard"].includes(role))) bonus += 12;
  return bonus;
}

/** Penalize cards above the target average MV for the archetype/speed. */
export function cmcPenalty(card: CardRecord, archetype: Archetype, targetAvgCmc: number): number {
  if (card.typeLine.includes("Land")) return 0;
  const overshoot = Math.max(0, card.cmc - (targetAvgCmc + 1));
  // Stronger penalty for fast archetypes
  const slope = archetype === "Aggro" ? 4 : 2;
  return overshoot * slope;
}

/** Penalize expensive cards proportional to total deck budget. */
export function pricePenalty(card: CardRecord, totalBudgetUsd: number | undefined): number {
  if (totalBudgetUsd == null || card.priceUsd == null) return 0;
  // If a single card eats >5% of budget, penalize linearly above that.
  const fivePct = totalBudgetUsd * 0.05;
  if (card.priceUsd <= fivePct) return 0;
  return Math.min(15, (card.priceUsd - fivePct) * 0.5);
}

function efficiencyScore(card: CardRecord, roles: CardRole[], archetype: Archetype): number {
  if (card.typeLine.includes("Land")) return 0;
  let score = 0;
  if (roles.includes("Removal") && card.cmc <= 2) score += 4;
  else if (roles.includes("Removal") && card.cmc <= 3) score += 2;
  if (roles.includes("Counterspell") && card.cmc <= 3) score += 4;
  if (roles.includes("Discard") && card.cmc <= 2) score += 3;
  if (roles.includes("Bounce") && card.cmc <= 2) score += 2;
  if (roles.includes("BoardWipe") && card.cmc <= 4) score += 3;
  if (roles.includes("CardDraw") && card.cmc <= 3) score += 2;
  if (isThreat(roles) && (archetype === "Aggro" || archetype === "Tempo") && card.cmc <= 2) score += 3;
  return score;
}

function flexibilityScore(card: CardRecord, roles: CardRole[]): number {
  const text = (card.oracleText ?? "").toLowerCase();
  let score = 0;
  if (roles.length >= 2) score += 1.5;
  if (/choose (one|two)|up to one|or planeswalker|nonland permanent|artifact or enchantment|creature or planeswalker/i.test(text)) score += 2.5;
  if (card.layout === "split" || card.layout === "adventure" || card.layout === "modal_dfc") score += 1.5;
  if ((roles.includes("Removal") || roles.includes("Counterspell")) && roles.includes("CardDraw")) score += 2;
  return score;
}

function ladderBo1Score(card: CardRecord, roles: CardRole[], options: GenerateOptions): number {
  if (options.format !== "standard" || options.playEnvironment !== "bo1") return 0;
  let score = 0;
  const text = (card.oracleText ?? "").toLowerCase();
  if (roles.some((r) => ["Removal", "Counterspell", "Discard", "Bounce", "BoardWipe"].includes(r))) score += card.cmc <= 3 ? 2.5 : 1;
  if (roles.includes("Lifegain") && (options.archetype === "Control" || options.archetype === "Midrange")) score += 1;
  if (roles.includes("GraveyardHate")) {
    if (roles.some((r) => r === "Removal" || r === "Discard" || r === "CardDraw") || text.includes("draw a card")) {
      score += 1.5;
    } else {
      score -= 1.5;
    }
  }
  if (card.cmc <= 2 && /creatures your opponents control enter tapped/i.test(text)) score += 1.5;
  if (card.cmc >= 5 && options.archetype !== "Ramp" && options.archetype !== "Control") score -= 2;
  return score;
}

export function redundantCopyPenalty(card: CardRecord, deckSoFar: DeckEntry[]): number {
  if (card.typeLine.includes("Land")) return 0;
  const text = (card.oracleText ?? "").toLowerCase();
  const isParadigm = /\bparadigm\b/i.test(card.typeLine) || /\bparadigm\b/i.test(text);
  const isStaticTapTax =
    card.typeLine.includes("Enchantment") &&
    /creatures your opponents control enter tapped/i.test(text);
  if (!isParadigm && !isStaticTapTax) return 0;
  const existing = deckSoFar
    .filter((e) => e.card.oracleId === card.oracleId)
    .reduce((sum, e) => sum + e.quantity, 0);
  if (existing < 2) return 0;
  return (existing - 1) * 4;
}

const CONTROL_DONOR = /(?:target opponent|an opponent) gains control of|exchange control of/i;

/** True when a card already in the deck can give a permanent you control to an opponent. */
function deckHasControlDonor(deckSoFar: DeckEntry[]): boolean {
  return deckSoFar.some((e) => CONTROL_DONOR.test(e.card.oracleText ?? ""));
}

function deadCardPenalty(card: CardRecord, roles: CardRole[], options: GenerateOptions, deckSoFar: DeckEntry[] = []): number {
  if (card.typeLine.includes("Land")) return 0;
  let penalty = redundantCopyPenalty(card, deckSoFar);
  // Cards that can make the controller lose the game on their own (deferred
  // costs, pacts) carry a standing risk the base power score does not price.
  // The risk is a plan, not a flaw, once the deck can hand the permanent to an opponent.
  if (/\byou lose the game\b/i.test(card.oracleText ?? "") && !deckHasControlDonor(deckSoFar)) penalty += 60;
  // A combo plan already supplies its own top end; extra six-plus drops only slow the assembly turn.
  if (card.cmc >= 6 && options.comboPlan) penalty += 25;
  if (card.cmc >= 6 && options.archetype !== "Ramp" && options.archetype !== "Control") penalty += 3;
  if (roles.includes("BoardWipe") && (options.archetype === "Aggro" || options.archetype === "Tempo")) penalty += 5;
  if (options.playEnvironment === "bo1" && roles.includes("GraveyardHate") && roles.length === 1) penalty += 2;
  return penalty;
}

/**
 * Reward the deck-general utility captured by broadTags (ramp/tutor/draw) when
 * it lines up with what the archetype actually wants. broadTags were previously
 * only consumed by engineRole classification; this surfaces their value directly
 * in card selection.
 *
 * - Tutor in a Combo deck: +3 (finding the combo piece is the whole plan).
 * - Ramp in a Ramp/Control deck: +2 (accelerates into payoffs / stabilises).
 * - Card draw when the deck is card-starved (cardAdvantageScore < 40): +2.
 *
 * Capped at +3 total so a single card can't stack every bonus.
 */
export function broadTagBonus(
  card: CardRecord,
  broadTags: Set<string>,
  deckContext: { archetype: Archetype; cardAdvantageScore: number }
): number {
  if (card.typeLine.includes("Land")) return 0;
  let bonus = 0;
  if (broadTags.has("tutor") && deckContext.archetype === "Combo") bonus += 3;
  if (broadTags.has("ramp") && (deckContext.archetype === "Ramp" || deckContext.archetype === "Control")) bonus += 2;
  if (broadTags.has("draw") && deckContext.cardAdvantageScore < 40) bonus += 2;
  return Math.min(3, bonus);
}

export function cardScore(
  card: CardRecord,
  deckSoFar: DeckEntry[],
  options: GenerateOptions,
  targetAvgCmc: number
): number {
  return cardScoreDetail(card, deckSoFar, options, targetAvgCmc).total;
}

export interface CardScoreDetail {
  total: number;
  /** Score before seed transformation; keeps rejection exports additive. */
  genericTotal?: number;
  roleMultiplier: number;
  powerScore: number;
  colorAffinity: number;
  rolePowerContribution: number;
  synergyScore: number;
  synergyContribution: number;
  directionalScore: number;
  directionalContribution: number;
  synergyMultiplier: number;
  compositionBonus: number;
  signalScore: number;
  signalContribution: number;
  efficiencyContribution: number;
  flexibilityContribution: number;
  scenarioRobustnessContribution: number;
  ladderContribution: number;
  focusBonus: number;
  focusCardBonus: number;
  preferCardBonus: number;
  tribalBonus: number;
  broadTagBonus: number;
  /** Additive reward when this card completes a precomputed chain/combo. */
  comboContribution: number;
  cmcPenalty: number;
  pricePenalty: number;
  /**
   * Soft scenario-coverage warning for UI display only. It must never filter,
   * exclude, or veto a card.
   */
  scenarioZeroCoverageWarning: boolean;
  /**
   * Only populated when options.seedSynergyContext is set (i.e. this
   * generation call was given seedEntries). Role-gap-aware multiplier/bonus
   * from seedSynergy.ts::scoreCandidate, applied on top of the generic
   * score above. -Infinity means the card fills zero seed roles and is
   * hard-rejected regardless of standalone power — callers filtering
   * candidates by score must treat -Infinity as "exclude", not clamp it.
   */
  seedSynergyNote?: string;
  /** Net transform applied by seed scoring, for additive explanation. */
  seedAdjustment?: number;
}

/**
 * Human-playability adjustment, name-free. Bodies that do little alone, cards
 * whose text needs another event, and decks short on card flow are all things a
 * win-rate gauntlet hides but a player feels every game.
 */
export function playabilityScoreTerm(card: CardRecord, deckSoFar: DeckEntry[]): number {
  if (card.typeLine.includes("Land")) return 0;
  let term = 0;
  const isBody = /creature/i.test(card.typeLine.split("//")[0]);
  const flow = isCardFlow(card);
  const answer = interactionValue(card) > 0;
  const v = standaloneValue(card);
  if (isBody && !flow && !answer && v < STANDALONE_FLOOR) term -= (STANDALONE_FLOOR - v) * 30;
  if (isConditional(card)) {
    const condCopies = deckSoFar.reduce((n, e) => n + (e.board === "main" && isConditional(e.card) ? e.quantity : 0), 0);
    term -= Math.min(18, 5 + 1.5 * condCopies);
  }
  if (flow) {
    const flowCopies = deckSoFar.reduce((n, e) => n + (e.board === "main" && isCardFlow(e.card) ? e.quantity : 0), 0);
    if (flowCopies < 6) term += 10;
  }
  if (isManaSink(card)) {
    const sinks = deckSoFar.reduce((n, e) => n + (e.board === "main" && isManaSink(e.card) ? e.quantity : 0), 0);
    if (sinks < 3) term += 5;
  }
  return term;
}

export function cardScoreDetail(
  card: CardRecord,
  deckSoFar: DeckEntry[],
  options: GenerateOptions,
  targetAvgCmc: number
): CardScoreDetail {
  const roles = assignRoles(card);
  const power = computePowerScore(card, getCompetitivePower(card), options.format);
  const role = roleMultiplier(card, options.archetype);
  const pieStrength = options.colorPieStrength ?? 1.0;
  const colorAff = colorAffinity(card, pieStrength);
  const focus = keywordBonus(card, options.keywordFocus);
  const focusCard = focusCardBonus(card, options);
  const preferCard = preferCardBonus(card, options);
  const tribal = tribalCardBonus(card, options.tribalSupport);
  const deckAxes = options.synergyAxes ?? keywordFocusToAxes(options.keywordFocus ?? []);
  const { profile, events } = cardSemantics(card);
  const broadBonus = broadTagBonus(card, profile.broadTags, {
    archetype: options.archetype,
    cardAdvantageScore: computeCardAdvantageScore(deckSoFar),
  });
  let directional: number;
  let synergyMultiplier = 1;
  let compositionBonus: number;
  if (options.quantitySynergy === false) {
    // Ablation: legacy distinct-row signals. The frozen revision, not this
    // switch, is the historical baseline for all other model changes.
    const deckProfiles = deckSoFar.filter(e => !e.card.typeLine.includes("Land")).map(e => cardSemantics(e.card).profile);
    directional = axisScore(card, profile, deckAxes, deckProfiles);
    synergyMultiplier = synergyDensityMultiplier(summarizeSynergyConnections(profile, deckProfiles));
    compositionBonus = crossAxisCompositionBonus(profile, deckProfiles);
  } else {
    const route = directedPackageAccess(card, deckSoFar, generationMainboardSize(options));
    // Preserve theme fit but replace both row-count density terms and the
    // loose cross-axis co-occurrence reward. A route earns one term, not
    // three different rewards for the same edge. Amplification needs fuel.
    const fit = events.some(e => e.role === "amplifier") ? 0 : axisScore(card, profile, deckAxes, []);
    directional = Math.min(40, fit + (route.kind === "pair" ? 6 * route.support : 0));
    compositionBonus = route.kind === "activated" || route.kind === "amplifier" ? 18 * route.support : 0;
  }
  const cmcPen = cmcPenalty(card, options.archetype, targetAvgCmc);
  const pricePen = pricePenalty(card, options.totalBudgetUsd);
  const efficiency = efficiencyScore(card, roles, options.archetype);
  const flexibility = flexibilityScore(card, roles);
  const ladder = ladderBo1Score(card, roles, options);
  const deadCardPen = deadCardPenalty(card, roles, options, deckSoFar);
  const comboContribution = comboCandidateBonus(card, deckSoFar, options);
  // Load config for current format/environment
  const cardCfg = getCardConfig(options.format, options.playEnvironment);

  const rawRolePowerContribution = role * power * colorAff;
  const rolePowerContribution = rawRolePowerContribution <= cardCfg.rolePowerLinearCap
    ? rawRolePowerContribution
    : cardCfg.rolePowerLinearCap + Math.log1p(rawRolePowerContribution - cardCfg.rolePowerLinearCap) * cardCfg.rolePowerLogSlope;

  // Config-driven directional contribution with log-compression
  const rawSynergy = directional * synergyMultiplier;
  let compressedSynergy: number;
  if (rawSynergy <= cardCfg.directionalLinearCap) {
    compressedSynergy = rawSynergy;
  } else {
    compressedSynergy = cardCfg.directionalLinearCap + Math.log1p(rawSynergy - cardCfg.directionalLinearCap) * cardCfg.directionalLogSlope;
  }
  const directionalContribution = Math.min(cardCfg.directionalMaxContribution, cardCfg.directionalScalar * compressedSynergy);
  const efficiencyContribution = cardCfg.efficiencyScalar * efficiency;
  const flexibilityContribution = cardCfg.flexibilityScalar * flexibility;
  const ladderContribution = cardCfg.ladderScalar * ladder;
  const activeScenarios = options.activeScenarios;
  const scenarioRobustness = activeScenarios?.length && !card.typeLine.includes("Land")
    ? computeScenarioRobustness(card, activeScenarios)
    : undefined;
  const scenarioRobustnessContribution = scenarioRobustness
    ? cardCfg.scenarioRobustnessScalar * scenarioRobustness.rawScore
    : 0;
  const scenarioZeroCoverageWarning = scenarioRobustness?.zeroCoverage ?? false;

  const playabilityTerm = playabilityScoreTerm(card, deckSoFar);
  const genericTotal =
    playabilityTerm +
    rolePowerContribution +
    directionalContribution +
    compositionBonus +
    efficiencyContribution +
    flexibilityContribution +
    scenarioRobustnessContribution +
    ladderContribution +
    focus +
    focusCard +
    preferCard +
    tribal +
    broadBonus +
    comboContribution +
    interactionScoreTerm(card, options.metaProfile) -
    cmcPen -
    pricePen -
    deadCardPen;

  // Seed synergy layer — strictly opt-in and additive-on-top: only runs when
  // this generation call supplied seedEntries (options.seedSynergyContext,
  // derived generically in generator.ts from whatever seed cards were given,
  // never hardcoded to a specific deck). It re-expresses the generic score
  // above through seedSynergy.ts's role-gap multiplier and rejects any
  // nonland card that fills zero seed roles, regardless of standalone power.
  let total = genericTotal;
  let seedSynergyNote: string | undefined;
  const seedCtx = options.seedSynergyContext;
  if (seedCtx && seedCtx.seedPackage.length > 0 && !card.typeLine.includes("Land")) {
    const counts = tallyRoleCounts(deckSoFar, seedCtx.seedPackage, seedCtx.resourceSpec);
    const seedResult = scoreCandidate(
      card,
      counts,
      genericTotal,
      seedCtx.seedPackage,
      seedCtx.resourceSpec,
      seedCtx.roleTargets,
      undefined,
      seedCtx.anthemSpec
    );
    total = seedResult.final;
    seedSynergyNote = seedResult.note;
    // Pinned cards and compiled combo-plan pieces are the deck's purpose; the
    // zero-seed-role veto must never reject the very cards that define it.
    // Answers the field demands are never vetoed for lacking a seed role: they are
    // penalised instead, so the interaction floor can still pick the best of them.
    if (!Number.isFinite(total) && options.metaProfile && interactionValue(card, options.metaProfile) > 0) {
      total = genericTotal - 15;
      seedSynergyNote = "Field answer: soft penalty instead of seed-role veto";
    }
    if (!Number.isFinite(total) && (pinnedOracleIds(options).has(card.oracleId) || comboPlanIds(options.comboPlan).has(card.oracleId))) {
      total = genericTotal;
      seedSynergyNote = "Exempt from seed-role veto: pinned or combo-plan piece";
    }
  }

  return {
    total,
    genericTotal,
    roleMultiplier: role,
    powerScore: power,
    colorAffinity: colorAff,
    rolePowerContribution,
    synergyScore: directional,
    synergyContribution: directionalContribution,
    directionalScore: directional,
    directionalContribution,
    synergyMultiplier,
    compositionBonus,
    signalScore: directional,
    signalContribution: directionalContribution * 0.12,
    efficiencyContribution,
    flexibilityContribution,
    scenarioRobustnessContribution,
    ladderContribution,
    focusBonus: focus,
    focusCardBonus: focusCard,
    preferCardBonus: preferCard,
    tribalBonus: tribal,
    broadTagBonus: broadBonus,
    comboContribution,
    cmcPenalty: cmcPen,
    pricePenalty: pricePen + deadCardPen,
    scenarioZeroCoverageWarning,
    seedSynergyNote,
    seedAdjustment: total - genericTotal,
  };
}

/**
 * Wasserstein-1 distance between the deck's nonland CMC distribution and
 * the archetype's ideal curve. Lower = better fit.
 * Range: 0 (exact match) to ~2 (worst case).
 */
export function curveDeviation(entries: DeckEntry[], archetype: Archetype): number {
  const profile = ARCHETYPE_TO_CURVE_PROFILE[archetype];
  const ideal = IDEAL_CURVES[profile];

  const nonlands = entries.filter((e) => !e.card.typeLine.includes("Land"));
  const total = nonlands.reduce((s, e) => s + e.quantity, 0);
  if (total === 0) return 2;

  const actual = new Array<number>(8).fill(0);
  for (const e of nonlands) {
    const slot = Math.min(7, Math.floor(e.card.cmc));
    actual[slot] += e.quantity;
  }
  const actualPct = actual.map((c) => c / total);

  // Cumulative distribution function distance (Wasserstein-1 on integer support).
  let cumA = 0;
  let cumB = 0;
  let dist = 0;
  for (let i = 0; i < 8; i++) {
    cumA += actualPct[i];
    cumB += ideal[i];
    dist += Math.abs(cumA - cumB);
  }
  return dist;
}

/**
 * Coverage of the Frank-Karsten "minimum sources per pip" thresholds.
 * Returns 0–1 (1 = fully covered, 0 = catastrophically undersourced).
 */
export function manaBaseCoverage(entries: DeckEntry[]): number {
  const lands = entries.filter((e) => e.card.typeLine.includes("Land"));
  const totalLands = lands.reduce((s, e) => s + e.quantity, 0);
  if (totalLands === 0) return 0;

  const sourcesPerColor = countLandSources(entries);

  const recs = recommendColorSources(entries, totalLands);
  if (recs.length === 0) return 1;

  let covered = 0;
  for (const rec of recs) {
    const have = sourcesPerColor[rec.color];
    const need = rec.recommendedSources;
    if (need <= 0) covered += 1;
    else covered += Math.min(1, have / need);
  }
  return covered / recs.length;
}

import { compositionPenalty as computeCompositionPenalty, normalizeCompositionTargets } from './compositionTargets';

export interface DeckScore {
  compositionPenalty?: number;
  total: number;
  cardScoreSum: number;
  curveDeviation: number;
  manaBaseCoverage: number;
  /** role-profile loss (lower is better, 0 = perfect fit). */
  profileLoss: number;
  /** redundancy score (0–20, higher = more robust engines). */
  redundancyScore: number;
  /** meta performance score ([−20, +20], positive = favorable matchups). */
  metaPerformance: number;
  /** curve penalty term. */
  curvePenalty: number;
  /** mana coverage penalty term. */
  manaPenalty: number;
  /** role profile penalty term. */
  profilePenalty: number;
  /** redundancy contribution term. */
  redundancyContribution: number;
  /** meta performance contribution term. */
  metaPerformanceContribution: number;
  /** Additive reward for fully assembled chains and verified combos. */
  comboContribution: number;
  /** scenario coverage consistency contribution term. */
  scenarioConsistencyContribution: number;
  /** Per-scenario coverage detail when scenario scoring was enabled. */
  scenarioCoverage?: DeckScenarioCoverage;
}

/**
 * Summarize whether the current deck has an on-time answer to each active
 * opponent scenario. Multiple copies of a card do not affect coverage.
 */
export function computeDeckScenarioCoverage(
  entries: DeckEntry[],
  scenarios: OpponentScenario[],
): DeckScenarioCoverage {
  const nonlands = entries.filter((entry) => !entry.card.typeLine.includes("Land"));
  const coverageEntries = scenarios.map((scenario) => {
    const answeringCards: string[] = [];
    const seenNames = new Set<string>();

    for (const entry of nonlands) {
      if (!simulateCardAgainstScenario(entry.card, scenario).onTime || seenNames.has(entry.card.name)) continue;
      seenNames.add(entry.card.name);
      if (answeringCards.length < 3) answeringCards.push(entry.card.name);
    }

    return {
      scenarioId: scenario.id,
      scenarioName: scenario.name,
      sourceArchetypeNames: scenario.sourceArchetypeIds.length === 0
        ? []
        : [scenario.name.replace(/\s+Scenario$/, "")],
      covered: answeringCards.length > 0,
      answeringCards,
    };
  });
  const coveredCount = coverageEntries.filter((entry) => entry.covered).length;
  const totalScenarios = coverageEntries.length;

  return {
    scenarios: coverageEntries,
    coveredCount,
    totalScenarios,
    consistencyScore: totalScenarios === 0 ? 0 : Math.round((coveredCount / totalScenarios) * 100),
  };
}

/**
 * Compute deck-level role bucket counts and curve histogram from entries.
 */
function computeDeckRoleProfile(entries: DeckEntry[]): {
  buckets: Partial<Record<RoleBucket, number>>;
  curve: Record<CurveBin, number>;
  landCount: number;
} {
  const buckets: Partial<Record<RoleBucket, number>> = {};
  const curve: Record<CurveBin, number> = { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0 };
  let landCount = 0;

  for (const e of entries) {
    if (e.card.typeLine.includes("Land")) {
      landCount += e.quantity;
    } else {
      const roles = assignRoles(e.card);
      const roleBuckets = rolesToBuckets(roles, e.card.cmc);
      for (const bucket of roleBuckets) {
        buckets[bucket] = (buckets[bucket] ?? 0) + e.quantity;
      }
      // Also count synergy engine cards (any card with an active engine-related role)
      const { profile } = cardSemantics(e.card);
      const er = profile.engineRole;
      if (er === "engine" || er === "enabler" || er === "payoff") {
        buckets["synergyEngine"] = (buckets["synergyEngine"] ?? 0) + e.quantity;
      }

      const bin = cmcToCurveBin(e.card.cmc);
      curve[bin] = (curve[bin] ?? 0) + e.quantity;
    }
  }
  return { buckets, curve, landCount };
}

/**
 * Compute redundancy metrics from synergy profiles of all nonland cards.
 */
function computeDeckRedundancy(entries: DeckEntry[], quantitative: boolean): number {
  const nonlands = entries.filter((e) => !e.card.typeLine.includes("Land"));
  if (nonlands.length === 0) return 0;

  // Aggregate per-axis counts across the deck using sourceTags and payoffTags
  const axisData = new Map<string, { sources: number; payoffs: number; engines: number }>();
  const seen = new Set<string>();
  for (const { card } of nonlands) {
    if (quantitative && seen.has(card.oracleId)) continue;
    seen.add(card.oracleId);
    const { profile: p, events } = cardSemantics(card);
    const sources = quantitative
      ? [...p.sourceTags].filter(axis => events.some(e => e.axis === axis && e.role === "source" && !e.requires))
      : p.sourceTags;
    const payoffs = quantitative
      ? [...p.payoffTags].filter(axis => events.some(e => e.axis === axis && e.role === "payoff"))
      : p.payoffTags;
    for (const axis of sources) {
      const existing = axisData.get(axis) ?? { sources: 0, payoffs: 0, engines: 0 };
      existing.sources += 1;
      axisData.set(axis, existing);
    }
    for (const axis of payoffs) {
      const existing = axisData.get(axis) ?? { sources: 0, payoffs: 0, engines: 0 };
      existing.payoffs += 1;
      axisData.set(axis, existing);
    }
    // Count engines/enablers per axis — if the card has an engine role and any source/payoff tag,
    // attribute an engine count to those axes
    if (p.engineRole === "engine") {
      for (const axis of new Set([...sources, ...payoffs])) {
        const existing = axisData.get(axis) ?? { sources: 0, payoffs: 0, engines: 0 };
        existing.engines += 1;
        axisData.set(axis, existing);
      }
    }
  }

  // Determine primary axes by coverage (simple heuristic: sources + payoffs >= 5)
  const axisProfiles = Array.from(axisData.entries()).map(([, data]) => ({
    sources: data.sources,
    payoffs: data.payoffs,
    engines: data.engines,
    isPrimary: data.sources + data.payoffs >= 5,
  }));

  const metrics = computeRedundancyScore(axisProfiles);
  return metrics.score;
}

export function deckScore(
  entries: DeckEntry[],
  options: GenerateOptions,
  targetAvgCmc: number
): DeckScore {
  // A sideboard is a separate configuration, not extra support in game one.
  entries = entries.filter((entry) => entry.board === "main");
  const deckCfg = getDeckConfig(options.format, options.playEnvironment);

  const composition = normalizeCompositionTargets(options);
  const compositionPenalty = composition ? computeCompositionPenalty(entries, options) : 0;

  let cardScoreSum = 0;
  for (const e of entries) {
    if (e.card.typeLine.includes("Land")) continue;
    const score = cardScore(e.card, entries, options, targetAvgCmc);
    // A rejected seed-synergy card should normally be filtered before deck
    // construction. Keep this defensive path finite for optimizer trials or
    // externally supplied entries, while making the invalid card decisively
    // worse than any valid alternative.
    cardScoreSum += Number.isFinite(score) ? score * e.quantity : -1000 * e.quantity;
  }
  const curveDev = curveDeviation(entries, options.archetype);
  const coverage = manaBaseCoverage(entries);

  // Compute role profile loss
  const profile = computeDeckRoleProfile(entries);
  const archetypeProfile = ARCHETYPE_PROFILES[options.archetype];
  const profileLoss = computeProfileLoss(
    profile.buckets,
    profile.curve,
    profile.landCount,
    archetypeProfile,
    entries.reduce((sum, entry) => sum + entry.quantity, 0) || 60,
  );

  // Compute redundancy score
  const redundancy = computeDeckRedundancy(entries, options.quantitySynergy !== false);

  // Apply config-driven multipliers
  const curvePenalty = deckCfg.curveDeviationMultiplier * curveDev;
  const manaPenalty = deckCfg.manaCoverageMultiplier * (1 - coverage);
  const profilePenalty = deckCfg.roleProfileLossMultiplier * profileLoss;
  const redundancyContribution = deckCfg.redundancyMultiplier * redundancy;

  // Compute meta performance against specified targets
  const metaPerf = computeMetaPerformance(
    entries.map((e) => ({ card: e.card, quantity: e.quantity })),
    options.metaTargets ?? undefined,
    getBundledMetaContext(),
  );
  const metaPerformanceContribution = deckCfg.metaPerformanceMultiplier * metaPerf;
  const comboContribution = deckComboBonus(entries, options);
  const scenarioCoverage = options.activeScenarios?.length
    ? computeDeckScenarioCoverage(entries, options.activeScenarios)
    : undefined;
  const scenarioConsistencyContribution = scenarioCoverage
    ? deckCfg.scenarioConsistencyMultiplier
      * (scenarioCoverage.consistencyScore / 100)
      * scenarioCoverage.totalScenarios
    : 0;

  const total =
    cardScoreSum +
    redundancyContribution +
    metaPerformanceContribution +
    // Deck-level bonus rewards a complete multi-piece engine, not merely
    // isolated pairwise links. It is additive; card scores and all penalties
    // remain intact.
    comboContribution +
    scenarioConsistencyContribution -
    curvePenalty -
    manaPenalty -
    profilePenalty - compositionPenalty;

  return {
    total,
    cardScoreSum,
    curveDeviation: curveDev,
    manaBaseCoverage: coverage,
    profileLoss,
    ...(composition ? { compositionPenalty } : {}),
    redundancyScore: redundancy,
    metaPerformance: metaPerf,
    curvePenalty,
    manaPenalty,
    profilePenalty,
    redundancyContribution,
    metaPerformanceContribution,
    comboContribution,
    scenarioConsistencyContribution,
    scenarioCoverage,
  };
}

export function buildScoreBreakdown(
  entries: DeckEntry[],
  options: GenerateOptions,
  targetAvgCmc: number
): ScoreBreakdown {
  entries = entries.filter((entry) => entry.board === "main");
  const cardScores = entries
    .filter((e) => !e.card.typeLine.includes("Land"))
    .map((entry) => {
      const detail = cardScoreDetail(entry.card, entries, options, targetAvgCmc);
      const perCopyScore = Number.isFinite(detail.total) ? detail.total : -1000;
      return {
        oracleId: entry.card.oracleId,
        name: entry.card.name,
        quantity: entry.quantity,
        board: entry.board,
        perCopyScore,
        contribution: perCopyScore * entry.quantity,
        roleMultiplier: detail.roleMultiplier,
        powerScore: detail.powerScore,
        rolePowerContribution: detail.rolePowerContribution,
        colorAffinity: detail.colorAffinity,
        synergyScore: detail.synergyScore,
        synergyContribution: detail.synergyContribution,
        directionalScore: detail.directionalScore,
        directionalContribution: detail.directionalContribution,
        synergyMultiplier: detail.synergyMultiplier,
        compositionBonus: detail.compositionBonus,
        signalScore: detail.signalScore,
        signalContribution: detail.signalContribution,
        efficiencyContribution: detail.efficiencyContribution,
        flexibilityContribution: detail.flexibilityContribution,
        scenarioRobustnessContribution: detail.scenarioRobustnessContribution,
        scenarioZeroCoverageWarning: detail.scenarioZeroCoverageWarning,
        ladderContribution: detail.ladderContribution,
        comboContribution: detail.comboContribution,
        preferCardBonus: detail.preferCardBonus,
        broadTagBonus: detail.broadTagBonus,
        seedAdjustment: Number.isFinite(detail.total) ? detail.seedAdjustment ?? 0 : perCopyScore - (detail.genericTotal ?? 0),
        focusBonus: detail.focusBonus,
        focusCardBonus: detail.focusCardBonus,
        tribalBonus: detail.tribalBonus,
        cmcPenalty: detail.cmcPenalty,
        pricePenalty: detail.pricePenalty,
      };
    })
    .sort((a, b) => b.contribution - a.contribution);

  const score = deckScore(entries, options, targetAvgCmc);

  return {
    cardScores,
    totals: {
      cardScoreSum: score.cardScoreSum,
      curvePenalty: score.curvePenalty,
      manaPenalty: score.manaPenalty,
      profilePenalty: score.profilePenalty,
      redundancyContribution: score.redundancyContribution,
      comboContribution: score.comboContribution,
      metaPerformanceContribution: score.metaPerformanceContribution,
      scenarioConsistencyContribution: score.scenarioConsistencyContribution,
      ...(score.compositionPenalty === undefined ? {} : { compositionPenalty: score.compositionPenalty }),
      finalScore: score.total,
    },
  };
}

/**
 * How much completing a verified package is worth at candidate level.
 *
 * A package anchored to a card the caller pinned — a seed or focus entry — is
 * the deck's stated purpose, so completing it is worth a card slot outright.
 * An unanchored package is a bonus on top of an otherwise good card; it stays
 * conservative so unrelated combos in a large pool cannot reshape a deck.
 *
 * Both values were calibrated against observed scores rather than guessed:
 * unanchored pool candidates routinely score 55-70 while a combo piece scores
 * around 20, so the previous flat +8 could never change a selection.
 */
const PINNED_COMBO_BONUS = 40;
const UNPINNED_COMBO_BONUS = 8;
const PINNED_COMBO_CAP = 60;
const UNPINNED_COMBO_CAP = 14;

/**
 * Candidate-level bonus appears when adding `card` completes every other piece
 * of a precomputed chain or verified combo. The seed-role veto still runs after
 * this addition and remains final.
 */
export function comboCandidateBonus(card: CardRecord, deckSoFar: DeckEntry[], options: GenerateOptions): number {
  const context = options.comboSynergyContext;
  if (!context) return 0;
  const present = mainOracleIds(deckSoFar);
  const pinned = pinnedOracleIds(options);
  let bonus = 0;
  let pinnedMatched = false;
  for (const chain of context.chains) {
    // Typed graph chains are proposals. Access already prices their underlying
    // interactions; a row-presence bonus would also bypass activation checks.
    // Preserve independently supplied, untyped package signals.
    if (options.quantitySynergy !== false && chain.axes.length) continue;
    if (chain.oracleIds.includes(card.oracleId) && chain.oracleIds.every((id) => id === card.oracleId || present.has(id))) {
      bonus += Math.min(6, chain.chainScore);
    }
  }
  for (const combo of context.verifiedCombos) {
    const withCandidate: DeckEntry[] = present.has(card.oracleId) ? deckSoFar : [...deckSoFar, { card, quantity: 1, board: "main" }];
    if (combo.cardOracleIds.includes(card.oracleId) && isComboPackagePresent(combo, withCandidate)) {
      const anchored = combo.cardOracleIds.some((id) => pinned.has(id));
      if (anchored) pinnedMatched = true;
      bonus += anchored ? PINNED_COMBO_BONUS : UNPINNED_COMBO_BONUS;
    }
  }
  return Math.min(pinnedMatched ? PINNED_COMBO_CAP : UNPINNED_COMBO_CAP, bonus);
}

/** Oracle identities the caller pinned as seed or focus entries. */
function pinnedOracleIds(options: GenerateOptions): Set<string> {
  return new Set([
    ...(options.seedEntries ?? []).map((entry) => entry.card.oracleId),
    ...(options.focusEntries ?? []).map((entry) => entry.card.oracleId),
  ]);
}

/** Weight on the deck-level probability that the combo plan is assembled by turn 6. */
const PLAN_ASSEMBLY_WEIGHT = 240;
/** Package presence only counts in full when the pieces are drawn together this often. */
const FULL_CREDIT_PAIR_PROBABILITY = 0.25;

/**
 * Whole-deck combo value. Presence alone no longer earns credit: a package of
 * single copies is almost never assembled, so each package is scaled by the
 * hypergeometric chance of drawing all its pieces by turn 6, and the compiled
 * plan adds a term for the chance of drawing every class (hub, partner,
 * starter). Adding a copy of a bottleneck class therefore always helps.
 */
export function deckComboBonus(entries: DeckEntry[], options: GenerateOptions): number {
  const context = options.comboSynergyContext;
  if (!context) return 0;
  const present = mainOracleIds(entries);
  const chainBonus = context.chains
    .filter(chain => options.quantitySynergy === false || !chain.axes.length)
    .filter((chain) => containsAll(present, chain.oracleIds))
    .reduce((sum, chain) => sum + Math.min(8, chain.chainScore * 1.5), 0);
  const counts = new Map<string, number>();
  let size = 0;
  for (const e of entries) {
    if (e.board !== "main") continue;
    counts.set(e.card.oracleId, (counts.get(e.card.oracleId) ?? 0) + e.quantity);
    size += e.quantity;
  }
  const planIds = comboPlanIds(options.comboPlan);
  const verifiedBonus = context.verifiedCombos
    .filter((combo) => isComboPackagePresent(combo, entries))
    .filter((combo) => !combo.cardOracleIds.every((id) => planIds.has(id)))
    .reduce((sum, combo) => {
      const p = size >= 40 ? classCoverageProbability(size, combo.cardOracleIds.map((id) => counts.get(id) ?? 0), 12) : 0;
      return sum + 12 * Math.min(1, p / FULL_CREDIT_PAIR_PROBABILITY);
    }, 0);
  const planBonus = options.comboPlan ? PLAN_ASSEMBLY_WEIGHT * planAssemblyProbability(entries, options.comboPlan) : 0;
  return Math.min(32, chainBonus + verifiedBonus) + planBonus;
}

function mainOracleIds(entries: DeckEntry[]): Set<string> {
  return new Set(entries.filter((entry) => entry.board === "main").map((entry) => entry.card.oracleId));
}

function containsAll(present: Set<string>, oracleIds: string[]): boolean {
  return oracleIds.length > 0 && oracleIds.every((id) => present.has(id));
}

/** Compute the avg-CMC target for an archetype, optionally overridden by SpeedProfile. */
export function targetAvgCmcFor(options: GenerateOptions, defaultAvg: number): number {
  const explicit = normalizeCompositionTargets(options)?.targetAverageManaValue;
  if (explicit !== undefined) return explicit;
  if (options.speed === "fast") return Math.min(defaultAvg, 2.2);
  if (options.speed === "slow") return Math.max(defaultAvg, 3.4);
  if (options.speed === "midrange") return 3.0;
  return defaultAvg;
}

/**
 * Used by the pool builder to pre-rank by simple heuristic before deeper scoring.
 *
 * In 60-card constructed the EDHREC penalty and game-changer bonus are dropped:
 * both measure Commander popularity, and subtracting them ranked the most
 * popular Commander cards *above* real constructed staples. They remain active
 * in singleton formats, where EDHREC rank is genuinely the best available
 * popularity signal.
 */
export function quickRank(card: CardRecord, archetype: Archetype, format?: ConstructedFormat): number {
  const base = roleMultiplier(card, archetype) * computePowerScore(card, getCompetitivePower(card), format);
  if (isSingletonFormat(format)) {
    return base - (card.edhrecRank ? card.edhrecRank / 1000 : 5) + (card.gameChanger ? 5 : 0);
  }
  return base;
}

/** Pip parser re-export so the optimizer can use it for color-source counting. */
export { parsePips };

// ── Keyword value matrix (sonar.md Part 6) ──────────────────────────────────

const ORACLE_KEYWORD_MAP: Array<{ keyword: MTGKeyword; pattern: RegExp }> = [
  { keyword: "flying",         pattern: /\bflying\b/i },
  { keyword: "menace",         pattern: /\bmenace\b/i },
  { keyword: "trample",        pattern: /\btrample\b/i },
  { keyword: "haste",          pattern: /\bhaste\b/i },
  { keyword: "lifelink",       pattern: /\blifelink\b/i },
  { keyword: "deathtouch",     pattern: /\bdeathtouch\b/i },
  { keyword: "vigilance",      pattern: /\bvigilance\b/i },
  { keyword: "flash",          pattern: /\bflash\b/i },
  { keyword: "reach",          pattern: /\breach\b/i },
  { keyword: "first_strike",   pattern: /\bfirst strike\b/i },
  { keyword: "double_strike",  pattern: /\bdouble strike\b/i },
  { keyword: "hexproof",       pattern: /\bhexproof\b/i },
  { keyword: "indestructible", pattern: /\bindestructible\b/i },
  { keyword: "ward",           pattern: /\bward\b/i },
  { keyword: "surveil",        pattern: /\bsurveil\b/i },
  { keyword: "mill",           pattern: /\bmill\b/i },
  { keyword: "self_mill",      pattern: /put .* from .* library .* graveyard|mill .* own library/i },
  { keyword: "token_gen",      pattern: /create .* token/i },
  { keyword: "sacrifice",      pattern: /\bsacrifice\b/i },
];

/**
 * Apply per-archetype keyword multipliers to a base card score.
 * For each keyword the card has, looks up its archetype-specific multiplier
 * and scales the base score by the product of all applicable multipliers.
 *
 * Returns the adjusted score (always ≥ baseScore, as all multipliers ≥ 0.7).
 */
export function applyKeywordValueMatrix(
  baseScore: number,
  card: CardRecord,
  archetype: Archetype,
): number {
  const archetypeMatrix = KEYWORD_VALUE_MATRIX[archetype];
  if (!archetypeMatrix) return baseScore;

  const haystack = [card.oracleText ?? "", card.keywordsJson ?? "", card.typeLine ?? ""].join(" ");
  let multiplier = 1.0;

  for (const { keyword, pattern } of ORACLE_KEYWORD_MAP) {
    if (!pattern.test(haystack)) continue;
    const kw = archetypeMatrix[keyword];
    if (kw != null) multiplier *= kw;
  }

  // Clamp: never reduce score below 70% of base (prevent matrix from nuking viable cards)
  multiplier = Math.max(0.7, multiplier);
  return baseScore * multiplier;
}
