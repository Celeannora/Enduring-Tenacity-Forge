import type { CardRecord } from "./types";
import type { DeckEntry } from "./legality";
import { BASIC_LAND_NAMES } from "./legality";
import type { ConstructedFormat } from "./formats";
import { isCardLegalInFormat } from "./formats";
import { karstenSourcesNeeded, naturalTurn, type Color } from "./karsten";
import { countLandSources } from "./landSources";
import { hypergeometricCDF } from "./hypergeometric";

// ─── Pip parsing ────────────────────────────────────────────────────────────

export interface PipCount {
  W: number;
  U: number;
  B: number;
  R: number;
  G: number;
  C: number; // generic / colorless
  total: number;
}

/**
 * Parse a Scryfall mana cost string like "{2}{W}{U}" or "{W/U}{W/U}"
 * and return weighted pip counts.
 * - Mono symbols  {W}         → 1.0 of that color
 * - Hybrid        {W/U}       → 0.5 W + 0.5 U
 * - Phyrexian     {W/P}       → 0.5 W (life can pay the other 0.5)
 * - Hybrid/life   {W/U/P}     → 0.25 W + 0.25 U
 * - Generic       {N}, {X}    → no colored contribution
 * - Snow          {S}         → ignored for color purposes
 */
export function parsePips(manaCost: string | null): PipCount {
  const counts: PipCount = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0, total: 0 };
  if (!manaCost) return counts;

  const COLORS = new Set(["W", "U", "B", "R", "G"]);

  const symbols = manaCost.match(/\{[^}]+\}/g) ?? [];
  for (const sym of symbols) {
    const inner = sym.slice(1, -1); // strip { }
    const parts = inner.split("/");

    const colorParts = parts.filter(p => COLORS.has(p));
    if (colorParts.length === 0) continue;

    const weight = (parts.includes("P") ? 0.5 : 1) / colorParts.length;
    const bag = counts as unknown as Record<string, number>;
    for (const c of colorParts) {
      bag[c] += weight;
    }
  }

  counts.total = counts.W + counts.U + counts.B + counts.R + counts.G;
  return counts;
}

// ─── Land count algorithm ────────────────────────────────────────────────────

export interface LandRecommendation {
  recommended: number;
  rangeMin: number;
  rangeMax: number;
  avgManaValue: number;
  adjustments: string[];
}

/**
 * Cheap card flow / acceleration in Karsten's sense: mana value 2 or less and
 * either makes mana (dorks, rocks, land ramp) or is a cheap instant/sorcery
 * that draws or filters cards. Death or attack triggers that happen to say
 * "draw a card" do not count; they do not help you hit land drops early.
 */
export function isCheapDrawOrRamp(card: Pick<CardRecord, "cmc" | "typeLine" | "oracleText" | "producedManaJson">): boolean {
  if (card.typeLine.includes("Land") || card.cmc > 2) return false;
  const text = (card.oracleText ?? "").toLowerCase();
  const makesMana = !!card.producedManaJson && card.producedManaJson !== "[]";
  const landRamp = text.includes("search your library for a basic land") || /search your library for (?:a|up to \w+) land/.test(text);
  if (makesMana || landRamp) return true;
  const isSpell = /\b(instant|sorcery)\b/i.test(card.typeLine);
  return isSpell && (/\bdraw (a|two|three) cards?\b/.test(text) || /\b(scry|surveil) \d/.test(text) || text.includes("look at the top"));
}

/**
 * Land count for a 60-card deck, from Frank Karsten's 2022 regression
 * ("How Many Lands Do You Need in Your Deck?", TCGplayer):
 *
 *   lands = 19.59 + 1.90 x (average mana value of nonland cards)
 *                 - 0.28 x (cheap card draw or mana ramp, mana value 2 or less)
 *
 * MDFC spell/land cards count as half a land each, so they reduce the count of
 * dedicated lands. The result is clamped to 18 to 27.
 */
export type LandCountInput = ReadonlyArray<{ quantity: number; card: Pick<CardRecord, "cmc" | "typeLine" | "oracleText" | "producedManaJson" | "layout"> }>;

export function recommendLandCount(entries: LandCountInput, deckSize = 60): LandRecommendation {
  const large = deckSize >= 80;
  const nonlands = entries.filter(
    e => !e.card.typeLine.includes("Land")
  );

  const totalNonlandCards = nonlands.reduce((s, e) => s + e.quantity, 0);
  if (totalNonlandCards === 0) {
    return { recommended: 24, rangeMin: 18, rangeMax: 27, avgManaValue: 0, adjustments: [] };
  }

  const totalCmc = nonlands.reduce((s, e) => s + e.card.cmc * e.quantity, 0);
  const avgMV = totalCmc / totalNonlandCards;

  const adjustments: string[] = [];
  // Karsten's 99-card fit for singleton formats; his 60-card fit otherwise.
  const raw = large ? 31.42 + 3.13 * avgMV - 4 : 19.59 + 1.9 * avgMV;
  adjustments.push(`${raw.toFixed(1)} from the average mana value (${avgMV.toFixed(2)})`);

  const cheap = nonlands.filter(e => isCheapDrawOrRamp(e.card)).reduce((s, e) => s + e.quantity, 0);
  let exact = raw - 0.28 * cheap;
  if (cheap > 0) adjustments.push(`-${(0.28 * cheap).toFixed(1)} for ${cheap} cheap card draw or ramp spell${cheap > 1 ? "s" : ""}`);

  // Modal DFC lands count as 0.5 land
  const mdfcLands = entries
    .filter(e => {
      const layout = e.card.layout;
      return (
        (layout === "modal_dfc" || layout === "transform")
        && e.card.typeLine.includes("Land")
      );
    })
    .reduce((s, e) => s + e.quantity, 0);

  if (mdfcLands > 0) {
    exact -= mdfcLands * 0.5;
    adjustments.push(`-${(mdfcLands * 0.5).toFixed(1)} for ${mdfcLands} modal DFC land${mdfcLands > 1 ? "s" : ""}`);
  }

  let base = Math.round(exact);
  const lo = large ? 30 : 18;
  const hi = large ? 42 : 27;
  base = Math.max(lo, Math.min(hi, base));

  return {
    recommended: base,
    rangeMin: Math.max(lo, base - 1),
    rangeMax: Math.min(hi, base + 1),
    avgManaValue: Math.round(avgMV * 100) / 100,
    adjustments
  };
}

// ─── Color distribution algorithm ────────────────────────────────────────────

/** Select the card requiring the most table sources, not necessarily most pips. */
export function colorSourceDemands(
  cards: ReadonlyArray<Pick<CardRecord, "typeLine" | "manaCost" | "cmc">>
): Map<Color, { pips: number; turn: number }> {
  const demands = new Map<Color, { pips: number; turn: number }>();
  const colors: Color[] = ["W", "U", "B", "R", "G"];
  for (const card of cards) {
    if (card.typeLine.toLowerCase().includes("land")) continue;
    const pips = parsePips(card.manaCost);
    for (const color of colors) {
      if (pips[color] <= 0) continue;
      const cardPips = Math.ceil(pips[color]);
      const turn = naturalTurn(card.cmc, cardPips);
      const current = demands.get(color);
      const sources = karstenSourcesNeeded(cardPips, turn);
      const currentSources = current ? karstenSourcesNeeded(current.pips, current.turn) : 0;
      if (!current || sources > currentSources ||
        (sources === currentSources && (turn < current.turn ||
          (turn === current.turn && cardPips > current.pips)))) {
        demands.set(color, { pips: cardPips, turn });
      }
    }
  }
  return demands;
}

export interface ColorSourceRecommendation {
  color: Color;
  /** Total weighted pips of this color across all nonland cards (pip *share* input). */
  pips: number;
  /** This color's share of all colored pips (used for UI bar widths). */
  ratio: number;
  /**
   * Karsten-correct minimum sources of this color the deck needs, based on the
   * most demanding card of that color (its pip count at its natural turn).
   */
  recommendedSources: number;
  /** Pip count of the single most demanding card of this color (1, 2, 3, …). */
  requiredPips: number;
  /** Natural turn of the card that drives {@link recommendedSources}. */
  requiredByTurn: number;
  /** Actual weighted sources of this color the deck currently runs. */
  actualSources: number;
  /** True when the deck's actual sources fall short of the Karsten requirement. */
  criticallyUndersourced: boolean;
}

/**
 * Per-color source recommendations driven by Frank Karsten's 2022 tables.
 *
 * Unlike the old proportional heuristic (which set a flat 14/8/6 floor by color
 * count and never looked at the deck's actual lands), this:
 *   - sizes each color's requirement by the *hardest* card of that color — its
 *     colored-pip count at its natural turn (a {W}{W} two-drop needs ~20 W
 *     sources regardless of how many colors the deck plays);
 *   - counts the deck's *actual* typed-land and MDFC sources (see
 *     {@link countLandSources}) and flags undersourcing only when the real
 *     count falls short of the Karsten requirement.
 */
export function recommendColorSources(
  entries: DeckEntry[],
  _totalLands: number
): ColorSourceRecommendation[] {
  const nonlands = entries.filter(e => !e.card.typeLine.includes("Land"));

  const totalPips: PipCount = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0, total: 0 };
  const demand = colorSourceDemands(nonlands.map(entry => entry.card));

  const COLORS: Color[] = ["W", "U", "B", "R", "G"];

  for (const entry of nonlands) {
    const pips = parsePips(entry.card.manaCost);
    const qty = entry.quantity;
    for (const c of COLORS) {
      totalPips[c] += pips[c] * qty;
    }
    totalPips.total += pips.total * qty;
  }

  const activeColors = COLORS.filter(c => totalPips[c] > 0);
  const actual = countLandSources(entries);

  return activeColors.map(color => {
    const ratio = totalPips.total > 0 ? totalPips[color] / totalPips.total : 0;
    const { pips: requiredPips, turn: requiredByTurn } = demand.get(color)!;
    const recommendedSources = karstenSourcesNeeded(requiredPips, requiredByTurn);
    const actualSources = Math.round(actual[color] * 10) / 10;
    return {
      color,
      pips: Math.round(totalPips[color] * 10) / 10,
      ratio: Math.round(ratio * 1000) / 1000,
      recommendedSources,
      requiredPips,
      requiredByTurn,
      actualSources,
      criticallyUndersourced: actualSources < recommendedSources,
    };
  });
}

// ─── Color role classification ───────────────────────────────────────────────

export type ColorRole = "main" | "secondary" | "splash";

export interface ColorRoleTarget {
  color: Color;
  role: ColorRole;
  /**
   * How many effective sources (lands + nonland fixers) this color should
   * have in the finished deck.  Derived from Karsten tables for main/secondary
   * and from Limited splash guidelines for splashes.
   */
  targetSources: number;
  /**
   * Hard cap on how many *basic* lands of this color to add.  Splashes are
   * typically capped at 1–2 basics; main colors have no cap.
   */
  maxBasics: number;
  /** Number of distinct nonland cards that require this color. */
  cardCount: number;
}

/**
 * Classify each active color in the deck into main / secondary / splash and
 * derive per-color source targets that `pickManaBaseLands` will pursue.
 *
 * Classification heuristics (tuned for 60-card Constructed defaults; the
 * `deckSize` scaling ratio adjusts absolute targets for Limited / Commander):
 *
 * - A color is a **splash** when ≤3 distinct cards use it AND it contributes
 *   <12 % of total weighted pips (or when it has only 1–2 cards regardless of
 *   pip share).  Splash target = 3 + (splashCardCount - 1) * 1, capped at 6.
 *   Max basics for a splash = 2.
 *
 * - A color with moderate presence (4–7 cards, 12–30 % pip share) is
 *   **secondary**.  Karsten target is used but relaxed by 1–2 relative to main.
 *
 * - Everything else is a **main** color.  Full Karsten target is used.
 *
 * Targets are then scaled by `deckSize / 60` so Limited and Commander decks
 * naturally converge to the right numbers (e.g. ~8-9 sources per main color
 * in a 40-card draft deck).
 *
 * @param colorSourceRecs  Output of {@link recommendColorSources}.
 * @param nonlandEntries   The nonland portion of the deck (used to count
 *                         distinct cards per color).
 * @param deckSize         Total cards in deck (including lands), default 60.
 */
export function classifyColorRoles(
  colorSourceRecs: ColorSourceRecommendation[],
  nonlandEntries: DeckEntry[],
  deckSize: number = 60
): ColorRoleTarget[] {
  if (colorSourceRecs.length === 0) return [];

  // Count how many distinct nonland cards use each color (at least 0.25 pips).
  const cardCountByColor: Partial<Record<Color, number>> = {};
  for (const entry of nonlandEntries) {
    const pips = parsePips(entry.card.manaCost);
    const COLORS: Color[] = ["W", "U", "B", "R", "G"];
    for (const c of COLORS) {
      if (pips[c] >= 0.25) {
        cardCountByColor[c] = (cardCountByColor[c] ?? 0) + 1;
      }
    }
  }

  const sizeRatio = Math.max(0.1, deckSize / 60);

  return colorSourceRecs.map(rec => {
    const cardCount = cardCountByColor[rec.color] ?? 0;
    const pipRatio = rec.ratio; // 0–1 share of all colored pips

    // ── Determine role ──────────────────────────────────────────────────────
    let role: ColorRole;
    if (cardCount <= 2 || (cardCount <= 3 && pipRatio < 0.12)) {
      role = "splash";
    } else if (cardCount <= 7 && pipRatio < 0.30) {
      role = "secondary";
    } else {
      role = "main";
    }

    // ── Derive target sources ───────────────────────────────────────────────
    let targetSources: number;
    let maxBasics: number;

    if (role === "splash") {
      // Draftsim rule: 3 sources for 1 card, 4–5 for 2, 6 for 3+
      // CardGameBase: at least X+1 sources for X splash cards.
      const splashCards = Math.max(1, cardCount);
      targetSources = Math.min(6, splashCards + 2); // 3 for 1 card, 4 for 2, 5 for 3, 6 for 4+
      // Scale down for smaller deck sizes (40-card Limited ~wants 2–3 splash sources)
      targetSources = Math.max(2, Math.round(targetSources * sizeRatio));
      maxBasics = 2; // never more than 2 off-color basics for a splash
    } else if (role === "secondary") {
      // Relax Karsten by 1–2; still use karstenSourcesNeeded as the floor
      const karstenBase = rec.recommendedSources;
      targetSources = Math.max(Math.round(karstenBase * sizeRatio) - 1, 6);
      maxBasics = 999; // no hard cap
    } else {
      // Full Karsten target, scaled
      targetSources = Math.max(Math.round(rec.recommendedSources * sizeRatio), 8);
      maxBasics = 999;
    }

    return {
      color: rec.color,
      role,
      targetSources,
      maxBasics,
      cardCount,
    };
  });
}

// ─── Dual land recommendation ─────────────────────────────────────────────────

export type DualLandTier = 1 | 2 | 3;

export interface DualLandSuggestion {
  card: CardRecord;
  tier: DualLandTier;
  tierLabel: string;
  quantity: number;
}

const ENTERS_TAPPED_PATTERNS = [
  "enters tapped",
  "enters the battlefield tapped"
];

const CONDITIONAL_UNTAPPED_PATTERNS = [
  "unless",
  "as long as",
  "if you control",
  "if a player controls",
  "pay 2 life",
  "reveal"
];

function getDualTier(card: CardRecord): DualLandTier {
  const text = (card.oracleText ?? "").toLowerCase();
  const tapped = ENTERS_TAPPED_PATTERNS.some(p => text.includes(p));

  // Unconditionally untapped duals (e.g. Verges, painlands) are Tier 1 even if
  // their activated abilities mention "if you control a Plains or an Island".
  if (!tapped) return 1;

  // Shocklands ("pay 2 life") and fastlands/slowlands enter untapped on curve
  // in Constructed play and belong in Tier 1 (4 copies).
  if (
    text.includes("pay 2 life") ||
    text.includes("two or fewer other lands") ||
    text.includes("two or more other lands")
  ) {
    return 1;
  }

  // Exclude late-game life-threshold taplands ("unless a player has 13 or less life")
  // from Tier 2 since they always enter tapped in the opening turns.
  const conditional =
    !text.includes("13 or less life") &&
    CONDITIONAL_UNTAPPED_PATTERNS.some(p => text.includes(p));
  if (conditional || /(?:when|as) [^.]* enters[^.]*\b(?:surveil|scry)\b/.test(text)) return 2;

  return 3;
}

export function recommendDualLands(
  allCards: CardRecord[],
  activeColors: Array<"W" | "U" | "B" | "R" | "G">,
  _totalLands: number,
  format?: ConstructedFormat
): DualLandSuggestion[] {
  if (activeColors.length < 2) return [];

  const colorSet = new Set(activeColors);

  const TIER_LABELS: Record<DualLandTier, string> = {
    1: "Enters untapped (unconditional)",
    2: "Enters untapped (conditional)",
    3: "Enters tapped"
  };

  const duals = allCards.filter(card => {
    const frontType = card.typeLine.split("//")[0];
    if (!frontType.includes("Land")) return false;
    if (BASIC_LAND_NAMES.has(card.name)) return false;
    if (!isCardLegalInFormat(card, format)) return false;

    const text = (card.oracleText ?? "").toLowerCase();
    // Exclude filter/sink lands that cost mana or require tapping a creature
    // just to produce colored mana.
    if (/\{[1-9x]\}[^{:]*:\s*add\b/i.test(text)) return false;
    if (/tap an untapped (?:creature|artifact)/i.test(text)) return false;

    const ci: string[] = JSON.parse(card.colorIdentityJson || "[]");
    const relevantColors = ci.filter(c => colorSet.has(c as "W" | "U" | "B" | "R" | "G"));
    return relevantColors.length >= 2 && ci.length <= activeColors.length;
  });

  // Deduplicate by oracleId, pick best tier per oracle
  const byOracle = new Map<string, CardRecord>();
  for (const card of duals) {
    const existing = byOracle.get(card.oracleId);
    if (!existing || getDualTier(card) < getDualTier(existing)) {
      byOracle.set(card.oracleId, card);
    }
  }

  const sorted = [...byOracle.values()].sort((a, b) => {
    const tierDiff = getDualTier(a) - getDualTier(b);
    if (tierDiff !== 0) return tierDiff;
    return (a.edhrecRank ?? 99999) - (b.edhrecRank ?? 99999);
  });

  // Suggest quantity based on tier and total land budget
  return sorted.slice(0, 12).map(card => {
    const tier = getDualTier(card);
    const quantity = tier === 1 ? 4 : tier === 2 ? 3 : 2;
    return {
      card,
      tier,
      tierLabel: TIER_LABELS[tier],
      quantity
    };
  });
}

// ─── Mana curve ───────────────────────────────────────────────────────────────

export interface CurveSlot {
  mv: number;
  total: number;
  creatures: number;
  instants: number;
  sorceries: number;
  enchantments: number;
  artifacts: number;
  planeswalkers: number;
  other: number;
}

export function buildManaCurve(entries: DeckEntry[]): CurveSlot[] {
  const nonlands = entries.filter(e => !e.card.typeLine.includes("Land"));

  const slotMap = new Map<number, CurveSlot>();

  const getSlot = (mv: number): CurveSlot => {
    const key = Math.min(mv, 7);
    if (!slotMap.has(key)) {
      slotMap.set(key, { mv: key, total: 0, creatures: 0, instants: 0, sorceries: 0, enchantments: 0, artifacts: 0, planeswalkers: 0, other: 0 });
    }
    return slotMap.get(key)!;
  };

  for (const entry of nonlands) {
    const slot = getSlot(entry.card.cmc);
    const qty = entry.quantity;
    const tl = entry.card.typeLine;

    slot.total += qty;
    if (tl.includes("Creature")) slot.creatures += qty;
    else if (tl.includes("Instant")) slot.instants += qty;
    else if (tl.includes("Sorcery")) slot.sorceries += qty;
    else if (tl.includes("Enchantment")) slot.enchantments += qty;
    else if (tl.includes("Artifact")) slot.artifacts += qty;
    else if (tl.includes("Planeswalker")) slot.planeswalkers += qty;
    else slot.other += qty;
  }

  // Ensure all slots 0-7 exist
  for (let mv = 0; mv <= 7; mv++) getSlot(mv);

  return [...slotMap.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, slot]) => slot);
}

export type ArchetypeCurveProfile = "aggro" | "midrange" | "control" | "combo";

export const IDEAL_CURVES: Record<ArchetypeCurveProfile, number[]> = {
  // index = MV (0-7+), value = % of nonland cards at that MV
  aggro:    [0.05, 0.25, 0.35, 0.20, 0.10, 0.03, 0.01, 0.01],
  midrange: [0.03, 0.10, 0.20, 0.30, 0.20, 0.10, 0.05, 0.02],
  control:  [0.02, 0.05, 0.15, 0.20, 0.20, 0.20, 0.10, 0.08],
  combo:    [0.05, 0.15, 0.25, 0.25, 0.15, 0.10, 0.03, 0.02]
};

// ─── Turn-by-turn castability (hypergeometric approximation) ─────────────────

/**
 * Hypergeometric probability of drawing at least one copy of a card by turn T
 * on the draw (7 + T cards seen).
 *
 * Delegates to the canonical, overflow-safe log-factorial engine in
 * {@link ./hypergeometric} rather than re-deriving combinations here (the old
 * local `combinations`/`hypergeometric` pair overflowed for large N).
 */
export function probAtLeastOneByTurn(
  deckSize: number,
  copiesInDeck: number,
  turn: number // 1 = see 8 cards on draw, etc.
): number {
  const cardsSeen = Math.min(7 + turn, deckSize); // 7 opening + 1 per turn on draw
  const p = hypergeometricCDF(deckSize, copiesInDeck, cardsSeen, 1);
  return Math.round(p * 1000) / 1000;
}

// computeCastabilityWarnings was removed: it flagged cards by the chance of
// *drawing* a copy by turn N, which is a copy-count question, not castability.
// Castability lives in consistencyReport.ts (mana given you hold the card, plus
// Karsten color sources).
