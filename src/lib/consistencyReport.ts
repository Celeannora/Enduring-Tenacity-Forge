/**
 * Consistency Report — combines hypergeometric analysis and Monte Carlo
 * simulation into a single human-readable report for a deck.
 *
 * Covers:
 *  - Turn-by-turn castability for every unique CMC in the deck
 *  - Opening hand statistics (avg lands, keep rate, screw/flood rates)
 *  - Per-card flagging when castability by natural turn is below threshold
 *  - Mana source sufficiency warnings
 */

import { castabilityByTurn } from "./hypergeometric";
import { simulateHands, deckToSimCards } from "./handSimulator";
import type { SimulationSummary } from "./handSimulator";
import { hypergeometricCDF } from "./hypergeometric";
import { karstenSourcesNeeded, naturalTurn as karstenTurn, type Color } from "./karsten";
import { colorSourceDemands, parsePips, recommendLandCount } from "./manaBase";
import { countLandSourcesFromMetadata } from "./landSources";

/**
 * Flat entry type for consistency analysis.
 * Prefer this over DeckEntry from legality.ts which nests CardRecord.
 */
export interface ConsistencyEntry {
  name: string;
  quantity: number;
  cmc: number;
  manaCost: string | null;
  typeLine: string;
  producedManaJson?: string;
  colorIdentityJson?: string;
  cardFacesJson?: string | null;
  oracleText?: string | null;
}

export interface CastabilityData {
  oracleId: string;
  probOnNaturalTurn: number;
  flagged: boolean;
}

export interface ColorShortfall {
  color: Color;
  pips: number;
  have: number;
  need: number;
  /** Every land already makes this color, so only more lands can help. */
  landLimited: boolean;
}

export interface CastabilityRow {
  cardName: string;
  cmc: number;
  copies: number;
  /** Turn the card wants to be cast: max(mana value, heaviest pip count), minimum 1. */
  naturalTurn: number;
  /**
   * Chance of having enough lands on the natural turn, given you hold the card.
   * Land count only; colors are checked separately in {@link colorShort}.
   */
  probOnNaturalTurn: number;
  /** Chance of having drawn at least one copy by the natural turn (copy count, not mana). */
  probSeenByNaturalTurn: number;
  /** Full per-turn breakdown */
  byTurn: Array<{ turn: number; probDrawn: number; probMana: number; probCastable: number; probManaIfDrawn: number }>;
  /** Colors this card needs more sources of (Karsten 2022, 60 cards, ~90%). */
  colorShort: ColorShortfall[];
  /** True when the mana base cannot reliably cast this card on curve: short on a color. */
  flagged: boolean;
  /** Human-readable warning if flagged */
  warning?: string;
}

export interface LandDropRow {
  turn: number;
  /** Chance of having made every land drop by this turn, on the play, with your land count. */
  play: number;
  draw: number;
  /** Same, with the recommended land count. */
  recommendedPlay: number;
  recommendedDraw: number;
}

export interface ManaSourceWarning {
  color: string;
  sources: number;
  required: number;
  /** Every land already makes this color, so the fix is more lands, not different lands. */
  landLimited: boolean;
  message: string;
}

export interface ColorSourceRow {
  color: string;
  /** Lands (and MDFC land faces, fractionally) that make this color. */
  have: number;
  /** Karsten's requirement for the hardest card of this color. */
  need: number;
  /** That hardest requirement: pip count and the turn it's wanted. */
  pips: number;
  turn: number;
  landLimited: boolean;
}

export interface ConsistencyReport {
  deckSize: number;
  landCount: number;
  nonLandCount: number;
  avgManaValue: number;

  /** Monte Carlo hand simulation summary */
  handStats: SimulationSummary;

  /** Per-unique-card castability rows, sorted by CMC ascending */
  castabilityRows: CastabilityRow[];

  /** Per-card castability data keyed by oracleId for scoring feedback */
  castabilityMap: Map<string, CastabilityData>;

  /** Cards whose colors the mana base cannot reliably supply on curve */
  flaggedCards: CastabilityRow[];

  /** Land count recommended for this curve (Karsten 2022 regression). */
  recommendedLands: number;
  /** "low" / "ok" / "high" against the recommended count (one land of slack each way). */
  landVerdict: "low" | "ok" | "high";
  /** Chance of hitting each land drop on curve, turns 1 to 6. */
  landDrops: LandDropRow[];

  /** Mana source sufficiency warnings */
  manaWarnings: ManaSourceWarning[];
  /** Every color the deck asks for, with sources had vs needed. */
  colorSources: ColorSourceRow[];

  /** Overall consistency grade A–F */
  grade: string;

  /** Natural-language summary */
  summary: string;
}


/**
 * Compute a letter grade from 0-100 score.
 */
function round4(n: number): number {
  return parseFloat(n.toFixed(4));
}

function scoreToGrade(score: number): string {
  if (score >= 85) return "A";
  if (score >= 75) return "B";
  if (score >= 62) return "C";
  if (score >= 50) return "D";
  return "F";
}

/**
 * Build a full consistency report for a deck.
 *
 * @param mainboard  Array of { name, quantity, cmc, manaCost, typeLine, producedManaJson }
 * @param trials     Monte Carlo iterations for hand simulation (default 10 000)
 * @param onDraw     Whether to model the player as being on the draw
 */
export function buildConsistencyReport(
  mainboard: ConsistencyEntry[],
  trials = 10_000,
  onDraw = true
): ConsistencyReport {
  const deckSize = mainboard.reduce((s, e) => s + e.quantity, 0);
  const landEntries = mainboard.filter(e => e.typeLine.toLowerCase().includes("land"));
  const nonLandEntries = mainboard.filter(e => !e.typeLine.toLowerCase().includes("land"));
  const landCount = landEntries.reduce((s, e) => s + e.quantity, 0);
  const nonLandCount = nonLandEntries.reduce((s, e) => s + e.quantity, 0);

  // Average mana value (nonland only)
  const totalCmc = nonLandEntries.reduce((s, e) => s + e.cmc * e.quantity, 0);
  const avgManaValue = nonLandCount > 0 ? parseFloat((totalCmc / nonLandCount).toFixed(2)) : 0;

  // ── Monte Carlo hand simulation ──────────────────────────────────────────
  const simCards = deckToSimCards(mainboard);
  const handStats = simulateHands(simCards, trials, 7);

  // ── Mana: land count, land drops and per-card colors ─────────────────────
  const actualSources = countLandSourcesFromMetadata(mainboard.map(card => ({ card, quantity: card.quantity })));
  const recommendedLands = recommendLandCount(mainboard.map(e => ({
    quantity: e.quantity,
    card: { cmc: e.cmc, typeLine: e.typeLine, oracleText: e.oracleText ?? null, producedManaJson: e.producedManaJson ?? "[]", layout: "normal" },
  }))).recommended;
  const landVerdict: ConsistencyReport["landVerdict"] =
    landCount < recommendedLands - 1 ? "low" : landCount > recommendedLands + 1 ? "high" : "ok";
  const dropOdds = (lands: number, turn: number, draw: boolean) =>
    deckSize > 0 ? hypergeometricCDF(deckSize, Math.min(lands, deckSize), Math.min(deckSize, 7 + turn - (draw ? 0 : 1)), turn) : 0;
  const landDrops: LandDropRow[] = [1, 2, 3, 4, 5, 6].map(turn => ({
    turn,
    play: round4(dropOdds(landCount, turn, false)),
    draw: round4(dropOdds(landCount, turn, true)),
    recommendedPlay: round4(dropOdds(recommendedLands, turn, false)),
    recommendedDraw: round4(dropOdds(recommendedLands, turn, true)),
  }));

  // ── Per-card castability (hypergeometric) ────────────────────────────────
  const castabilityRows: CastabilityRow[] = [];
  const COLORS: Color[] = ["W", "U", "B", "R", "G"];

  for (const entry of nonLandEntries) {
    const pips = parsePips(entry.manaCost);
    const maxPips = Math.max(0, ...COLORS.map(c => Math.ceil(pips[c])));
    const turnWanted = karstenTurn(entry.cmc, maxPips);
    const byTurn = castabilityByTurn(
      deckSize,
      entry.quantity,
      entry.cmc,
      landCount,
      Math.max(8, turnWanted + 2),
      onDraw
    );

    const atTurn = byTurn.find(r => r.turn === turnWanted);
    const colorShort: ColorShortfall[] = [];
    for (const c of COLORS) {
      if (pips[c] <= 0) continue;
      const need = karstenSourcesNeeded(Math.ceil(pips[c]), karstenTurn(entry.cmc, Math.ceil(pips[c])));
      const have = Math.round(actualSources[c] * 10) / 10;
      if (have < need) colorShort.push({ color: c, pips: Math.ceil(pips[c]), have, need, landLimited: have >= landCount });
    }
    // A shortfall where every land already makes the color is a land-count
    // question, reported once for the deck, not a per-card color problem.
    const flagged = colorShort.some(cs => !cs.landLimited);

    let warning: string | undefined;
    if (colorShort.length > 0) {
      warning = colorShort.map(cs => cs.landLimited
        ? `${entry.name} needs ${cs.need} ${cs.color} sources to be cast on turn ${turnWanted} about 90% of the time. All ${landCount} lands already make ${cs.color}, so only more lands would help.`
        : `${entry.name} needs ${cs.need} ${cs.color} sources to be cast on turn ${turnWanted} about 90% of the time; the deck has ${cs.have}.`).join(" ");
    }

    castabilityRows.push({
      cardName: entry.name,
      cmc: entry.cmc,
      copies: entry.quantity,
      naturalTurn: turnWanted,
      probOnNaturalTurn: atTurn?.probManaIfDrawn ?? 0,
      probSeenByNaturalTurn: atTurn?.probDrawn ?? 0,
      byTurn,
      colorShort,
      flagged,
      warning,
    });
  }

  castabilityRows.sort((a, b) => a.cmc - b.cmc || a.cardName.localeCompare(b.cardName));
  const flaggedCards = castabilityRows.filter(r => r.flagged);

  // Build castability map keyed by card name (fallback) — note: source entries lack oracleId
  const castabilityMap = new Map<string, CastabilityData>();
  for (const row of castabilityRows) {
    castabilityMap.set(row.cardName, {
      oracleId: row.cardName, // best available; consumers may need to resolve by name
      probOnNaturalTurn: row.probOnNaturalTurn,
      flagged: row.flagged,
    });
  }

  // ── Mana source sufficiency (Frank Karsten 2022 tables) ──────────────────
  // The requirement is driven by the *hardest* card of each color (its pip
  // count on its natural turn), not by a flat per-color-count floor. This is
  // what stops the old false flag where a deck running 18 sources of a color
  // was warned against an arbitrary "8 recommended".
  const manaWarnings: ManaSourceWarning[] = [];
  const colorSources: ColorSourceRow[] = [];
  const demands = colorSourceDemands(mainboard);

  for (const [color, demand] of demands) {
    const required = karstenSourcesNeeded(demand.pips, demand.turn);
    const sources = actualSources[color];
    colorSources.push({ color, have: Math.round(sources * 10) / 10, need: required, pips: demand.pips, turn: demand.turn, landLimited: sources >= landCount });
    if (sources < required) {
      const pipText = `{${color}}`.repeat(demand.pips);
      const landLimited = sources >= landCount;
      manaWarnings.push({
        color,
        sources,
        required,
        landLimited,
        message: landLimited
          ? `A ${pipText} card on turn ${demand.turn} needs ${required} ${color} sources for about 90% (Karsten). All ${landCount} lands already make ${color}, so the only fix is more lands or a cheaper ${color} requirement.`
          : `${sources} ${color} source${sources !== 1 ? "s" : ""}; Karsten recommends ${required} to cast a ${pipText} card on turn ${demand.turn}.`,
      });
    }
  }
  manaWarnings.sort((a, b) => a.color.localeCompare(b.color));
  const WUBRG = "WUBRG";
  colorSources.sort((a, b) => WUBRG.indexOf(a.color) - WUBRG.indexOf(b.color));

  // ── Grade calculation ────────────────────────────────────────────────────
  // Score components (all 0-100):
  // 1. Keep rate contribution (target >= 0.75)
  const keepScore = Math.min(100, (handStats.keepRate / 0.75) * 40);
  // 2. Low screw rate contribution (target <= 0.15)
  const screwScore = Math.min(100, ((1 - handStats.screwRate) / 0.85) * 20);
  // 3. Low flood rate contribution (target <= 0.20)
  const floodScore = Math.min(100, ((1 - handStats.floodRate) / 0.80) * 20);
  // 4. Average castability of flagged cards (fewer flags = better)
  const flagPenalty = flaggedCards.length * 4;
  const castScore = Math.max(0, 20 - flagPenalty);

  const totalScore = keepScore + screwScore + floodScore + castScore;
  const grade = scoreToGrade(totalScore);

  // ── Summary text ─────────────────────────────────────────────────────────
  const keepPct = Math.round(handStats.keepRate * 100);
  const screwPct = Math.round(handStats.screwRate * 100);
  const floodPct = Math.round(handStats.floodRate * 100);
  const flagCount = flaggedCards.length;

  const summaryParts: string[] = [
    `${deckSize}-card deck with ${landCount} lands (avg MV ${avgManaValue}).`,
    `Opening hands: ${keepPct}% keepable, ${screwPct}% mana-screwed, ${floodPct}% flooded.`,
  ];
  if (landVerdict !== "ok") {
    summaryParts.push(`${landCount} lands; about ${recommendedLands} suit this curve.`);
  }
  if (flagCount > 0) {
    summaryParts.push(
      `${flagCount} card${flagCount !== 1 ? "s" : ""} short of colored sources.`
    );
  }
  if (manaWarnings.length > 0) {
    summaryParts.push(
      `${manaWarnings.length} color source warning${manaWarnings.length !== 1 ? "s" : ""}: ${manaWarnings.map(w => w.color).join(", ")}.`
    );
  }
  summaryParts.push(`Consistency grade: ${grade}.`);

  return {
    deckSize,
    landCount,
    nonLandCount,
    avgManaValue,
    handStats,
    castabilityRows,
    castabilityMap,
    flaggedCards,
    recommendedLands,
    landVerdict,
    landDrops,
    manaWarnings,
    colorSources,
    grade,
    summary: summaryParts.join(" "),
  };
}
