/**
 * comboContext.ts — wire combo search into deck generation.
 *
 * The generator and optimizer are deliberately synchronous: `generateDecks()`
 * never performs network I/O. Commander Spellbook data is therefore resolved
 * here, in one async pre-pass, and handed to the synchronous core as plain
 * data via `GenerateOptions.comboSynergyContext.verifiedCombos`, which
 * `weights.ts` already scores (+8 when a candidate completes a package, +12
 * per completed package at the deck level).
 *
 * This module exists because that pre-pass previously lived only in
 * GeneratorPanel. Any headless caller — a worker, a script, a test — generated
 * decks with an empty combo context and therefore could never reward a
 * package, no matter what the deck was built around.
 *
 * The candidate set is derived the same way the UI derives it: the generator's
 * own pool plus the caller's seed and focus cards. No card names are hardcoded;
 * swapping the seed deck changes the discovered combos with no code change.
 *
 * Discovery is offline by default. The local Oracle-text detector answers
 * without any third-party service; Commander Spellbook remains available as an
 * explicit opt-in via `searchOptions.allowNetwork`.
 */

import type { CardRecord } from "../types";
import type { GenerateOptions, GenerateMultiResult } from "../generator/types";
import type { VerifiedCombo } from "../generator/comboLookup";
import { buildPool } from "../generator/pool";
import { generateDecks } from "../generator/generator";
import {
  searchCombosForCards,
  toComboPackages,
  type ComboSearchOptions,
  type ComboSearchReport,
} from "./comboSearch";

/**
 * Upper bound on packages handed to the generator. The bundled dataset holds
 * fewer variants than this, so nothing relevant is truncated by ranking.
 */
const PACKAGE_LIMIT = 600;

export interface ComboContextResult {
  verifiedCombos: VerifiedCombo[];
  /** Null when the caller already supplied a context and no search was run. */
  report: ComboSearchReport | null;
  /** Distinct cards sent to the combo source, for diagnostics. */
  candidateCount: number;
}

/**
 * The cards worth asking the combo source about: everything the generator may
 * actually pick from, plus the pieces the caller pinned. Lands are excluded
 * because no combo in the dataset is completed by a basic land, and it keeps
 * the batched payload smaller.
 */
export function comboCandidateCards(options: GenerateOptions, allCards: CardRecord[]): CardRecord[] {
  const pinned = [
    ...(options.seedEntries ?? []).map((entry) => entry.card),
    ...(options.focusEntries ?? []).map((entry) => entry.card),
  ];
  let pooled: CardRecord[] = [];
  try {
    const auto = options.discovery && !(options.discovery.fixedColors ?? options.colors.length > 0);
    pooled = buildPool(allCards, auto ? { ...options, colors: ["W", "U", "B", "R", "G"] } : options);
  } catch {
    // A malformed options object must never turn an optional enrichment into a
    // hard failure; the pinned cards still give the search something to work with.
    pooled = [];
  }
  return [...new Map(
    [...pooled, ...pinned]
      .filter((card) => !card.typeLine.includes("Land"))
      .map((card) => [card.oracleId, card]),
  ).values()];
}

/**
 * Resolve verified combos for one generation call.
 *
 * A caller-supplied `comboSynergyContext` wins: it may come from a cache, from
 * the UI's own pre-pass, or from an offline build with deliberate signals, and
 * silently replacing it would make generation non-reproducible. In that case no
 * request is made at all.
 */
export async function buildComboSynergyContext(
  options: GenerateOptions,
  allCards: CardRecord[],
  searchOptions: ComboSearchOptions = {},
): Promise<ComboContextResult> {
  const existing = options.comboSynergyContext?.verifiedCombos;
  if (existing !== undefined) {
    return { verifiedCombos: existing, report: null, candidateCount: 0 };
  }

  const candidates = comboCandidateCards(options, allCards);
  if (candidates.length === 0) {
    return { verifiedCombos: [], report: null, candidateCount: 0 };
  }

  // Pinned pieces are repeated across request batches so a package built
  // around a seed card is never lost to a batch boundary.
  const anchorOracleIds = [
    ...(options.seedEntries ?? []).map((entry) => entry.card.oracleId),
    ...(options.focusEntries ?? []).map((entry) => entry.card.oracleId),
  ];
  // A discovery request can encompass an entire format. Never issue one
  // network lookup per palette or more than one 600-card batch for that run.
  if (options.discovery && searchOptions.allowNetwork && candidates.length > 600) {
    const pinned = new Set(anchorOracleIds);
    candidates.sort((a, b) => Number(pinned.has(b.oracleId)) - Number(pinned.has(a.oracleId)));
    candidates.length = 600;
  }
  const report = await searchCombosForCards(candidates, {
    format: (searchOptions.format ?? options.format ?? "standard"),
    // Ranking is truncating, and the generator needs every package that touches
    // a pool card, not just the shortest ones. The bundled dataset is small
    // enough to hand over whole.
    limit: PACKAGE_LIMIT,
    ...searchOptions,
    anchorOracleIds,
  });
  return {
    // Offline detection is the primary source: locally detected loops carry
    // source "Oracle text" so scoring can use them without misrepresenting
    // them as curated records.
    verifiedCombos: toComboPackages(report.combos),
    report,
    candidateCount: candidates.length,
  };
}

/**
 * Attach a resolved combo context and run the synchronous generator.
 *
 * Only the discovered packages are added; the generator's own heuristic chain
 * pre-pass still runs inside `generateDecks()` and is not overridden here.
 */
export async function generateDecksWithComboContext(
  options: GenerateOptions,
  allCards: CardRecord[],
  searchOptions: ComboSearchOptions = {},
): Promise<{ result: GenerateMultiResult; report: ComboSearchReport | null; verifiedCombos: VerifiedCombo[] }> {
  const context = await buildComboSynergyContext(options, allCards, searchOptions);
  const withCombos: GenerateOptions = {
    ...options,
    comboSynergyContext: {
      chains: options.comboSynergyContext?.chains ?? [],
      verifiedCombos: context.verifiedCombos,
    },
  };
  return { result: generateDecks(withCombos, allCards), report: context.report, verifiedCombos: context.verifiedCombos };
}
