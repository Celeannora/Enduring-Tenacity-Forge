/**
 * comboSearch.ts — find the combos a deck or card set actually contains.
 *
 * Two independent sources, merged into one ranked list:
 *
 *   1. Commander Spellbook (https://commanderspellbook.com) via its public
 *      `POST /find-my-combos/` endpoint. This is the authoritative community
 *      database and it *does* model two-card loops, including
 *      Enduring Tenacity + Bloodthirsty Conqueror (variant 5755-6191).
 *
 *   2. A local heuristic detector that derives mutual-trigger loops purely
 *      from Oracle text. It exists for two reasons: the app must still answer
 *      when the network is unavailable, and the repository's own heuristic
 *      chain detector deliberately refuses loops with fewer than three cards
 *      (see analysis/comboChainDetector.ts), so the cheapest and most common
 *      combos in constructed Magic are invisible to it.
 *
 * Neither source is a rules engine. Spellbook results are community-verified
 * but their prerequisites are not established by deck membership alone, and
 * heuristic results are structural text matches. Both are reported with an
 * explicit `source` and `confidence` so callers can tell them apart.
 *
 * No card names appear in this module. Every heuristic decision derives from
 * `oracleText` alone.
 */

import type { CardRecord } from "../types";
import type { DeckEntry } from "../legality";
import type { ConstructedFormat } from "../formats";
import { getFormatRules } from "../formats";
import { snapshotVariantsForFormat } from "./comboSnapshot";
import type { VerifiedCombo } from "../generator/comboLookup";

const FIND_MY_COMBOS_URL = "https://backend.commanderspellbook.com/find-my-combos/";
const REQUEST_TIMEOUT_MS = 15_000;
/**
 * Hard server-side limit, confirmed against the live endpoint: posting more
 * than 600 `main` entries returns HTTP 400 with "Ensure this field has no more
 * than 600 elements." A whole candidate pool routinely exceeds this, so the
 * request is batched rather than sent once and rejected.
 */
const MAX_ENTRIES_PER_REQUEST = 600;

export type ComboSource = "commander-spellbook" | "heuristic";

/** How much weight a result deserves. Verified means a human-curated database entry. */
export type ComboConfidence = "verified" | "heuristic";

export interface ComboPiece {
  /** Oracle identity when the piece resolved to a local card, otherwise null. */
  oracleId: string | null;
  name: string;
  /** Copies the combo needs on the battlefield. */
  required: number;
  /** Copies the supplied deck actually contains. */
  present: number;
}

export interface ComboResult {
  id: string;
  source: ComboSource;
  confidence: ComboConfidence;
  cardOracleIds: string[];
  pieces: ComboPiece[];
  /** Distinct cards in the combo. Two is the strongest possible result. */
  cardCount: number;
  description: string;
  prerequisites?: string;
  /** Best-effort list of what the combo produces, when the source reports it. */
  produces: string[];
  /** True when the supplied deck holds every piece at its required count. */
  complete: boolean;
  /** Names of pieces the deck is short on. Empty when complete. */
  missing: string[];
}

export interface ComboSearchOptions {
  /** Defaults to "standard". Also gates which Spellbook variants are returned. */
  format?: ConstructedFormat;
  /** Injected for tests; defaults to global fetch. */
  fetchImpl?: typeof fetch;
  /**
   * Network lookup is opt-in. Combo discovery is offline by default: the local
   * Oracle-text detector answers without a third-party service, so generation
   * never depends on one being reachable.
   */
  allowNetwork?: boolean;
  /** Set false to skip local detection. Defaults to true. */
  includeHeuristic?: boolean;
  /** Hard cap on returned results after ranking. Defaults to 50. */
  limit?: number;
  /**
   * Cards that must appear in every batched request. Passing the deck's pinned
   * or seeded pieces keeps combos that involve them discoverable even when the
   * candidate set has to be split across multiple requests.
   */
  anchorOracleIds?: string[];
}

export type ComboSearchStatus = "verified" | "heuristic-only" | "network-failed";

export interface ComboSearchReport {
  combos: ComboResult[];
  status: ComboSearchStatus;
  /** Human-readable notes about degraded behaviour, never thrown. */
  warnings: string[];
}

/** Cards supplied as a set rather than a deck: each is treated as one copy. */
export function searchCombosForCards(
  cards: CardRecord[],
  options: ComboSearchOptions = {},
): Promise<ComboSearchReport> {
  return searchCombos(
    cards.map((card) => ({ card, quantity: 1, board: "main" as const })),
    options,
  );
}

/**
 * Find every combo contained in `entries`.
 *
 * The whole deck is sent in a single batched request, never one request per
 * card or per scoring iteration. Network failure degrades to heuristic results
 * and never throws.
 */
export async function searchCombos(
  entries: DeckEntry[],
  options: ComboSearchOptions = {},
): Promise<ComboSearchReport> {
  const format = options.format ?? "standard";
  const limit = options.limit ?? 50;
  const warnings: string[] = [];
  const mainboard = entries.filter((entry) => entry.board === "main" && entry.quantity > 0);
  if (mainboard.length === 0) return { combos: [], status: "heuristic-only", warnings };

  const index = buildDeckIndex(mainboard);
  const byId = new Map<string, ComboResult>();
  const addVerified = (variant: SpellbookVariant) => {
    if (byId.has(variant.id)) return;
    const combo = toComboResult(variant, index);
    // A combo holding none of the supplied cards is not "in" this deck; it
    // would only dilute ranking with packages the caller cannot assemble.
    if (!combo.pieces.some((piece) => piece.present > 0)) return;
    byId.set(variant.id, combo);
  };

  // Bundled curated data is the primary source: a synchronous local read, so
  // verified combos are available with no network at all.
  const bundled = snapshotVariantsForFormat(format);
  for (const variant of bundled) addVerified(variant);
  let status: ComboSearchStatus = byId.size > 0 ? "verified" : "heuristic-only";

  if (options.allowNetwork === true) {
    const remote = await queryCommanderSpellbook(
      mainboard,
      format,
      options.fetchImpl ?? fetch,
      options.anchorOracleIds ?? [],
    );
    if (remote === null) {
      if (byId.size === 0) status = "network-failed";
      warnings.push(
        "Commander Spellbook lookup failed; results come from the bundled snapshot and local detection.",
      );
    } else {
      for (const variant of remote) addVerified(variant);
      status = "verified";
    }
  }

  const results: ComboResult[] = [...byId.values()];

  if (options.includeHeuristic !== false) {
    const verifiedSets = new Set(
      results.map((combo) => combo.cardOracleIds.slice().sort().join("|")),
    );
    for (const pair of detectHeuristicLoops(index)) {
      // A verified database entry always supersedes the text heuristic for the
      // same pair, so the stronger claim wins instead of double-counting.
      if (verifiedSets.has(pair.cardOracleIds.slice().sort().join("|"))) continue;
      results.push(pair);
    }
  }

  const ranked = results
    .filter((combo) => combo.pieces.length > 0)
    .sort(compareCombos)
    .slice(0, limit);
  return { combos: ranked, status, warnings };
}

/**
 * Convert search results into the package shape the generator's combo scoring
 * consumes (`GenerateOptions.comboSynergyContext.verifiedCombos`).
 *
 * Every entry keeps its provenance in `source`, so a locally detected loop is
 * never presented as a curated database record. Entries whose pieces did not
 * resolve to a local Oracle identity are dropped: the generator matches
 * packages by Oracle identity, so an unresolvable piece can never complete.
 */
export function toComboPackages(combos: ComboResult[]): VerifiedCombo[] {
  return combos
    .filter((combo) => combo.pieces.every((piece) => piece.oracleId !== null))
    .map((combo) => {
      const requiredQuantities: Record<string, number> = {};
      for (const piece of combo.pieces) {
        if (!piece.oracleId) continue;
        requiredQuantities[piece.oracleId] = piece.required;
      }
      return {
        id: combo.id,
        cardOracleIds: combo.cardOracleIds,
        cardNames: combo.pieces.map((piece) => piece.name),
        description: combo.description,
        explanation: combo.prerequisites
          ? `${combo.pieces.map((p) => p.name).join(" + ")} — ${combo.description} Prerequisites: ${combo.prerequisites}`
          : `${combo.pieces.map((p) => p.name).join(" + ")} — ${combo.description}`,
        source: combo.confidence === "verified" ? "Commander Spellbook" as const : "Oracle text" as const,
        requiredQuantities,
        prerequisites: combo.prerequisites,
        // Unknown prerequisites are unknown, not satisfied; the combo plan compiles
        // recognised ones into a starter class.
        prerequisitesSatisfied: combo.prerequisites?.trim() ? undefined : true,
      };
    });
}

/**
 * Curated-record subset of `toComboPackages`. Retained for callers that must
 * distinguish community-verified packages from locally detected ones.
 */
export function toVerifiedCombos(combos: ComboResult[]): VerifiedCombo[] {
  return toComboPackages(combos.filter((combo) => combo.confidence === "verified"));
}

// ── Commander Spellbook ────────────────────────────────────────────────────

export interface SpellbookVariant {
  id: string;
  uses: Array<{ name: string; oracleId: string | null; quantity: number }>;
  description: string;
  prerequisites: string;
  produces: string[];
  /** Spellbook's own per-format legality flags, keyed by its format ids. */
  legalities: Record<string, boolean>;
}

interface DeckIndex {
  /** Lowercased full card name and front face -> copies in the deck. */
  quantityByName: Map<string, number>;
  /** Lowercased name -> Oracle id, used to attach identity to resolved pieces. */
  oracleIdByName: Map<string, string>;
  /** Distinct cards by Oracle identity, for local text-based detection. */
  cards: Map<string, { card: CardRecord; quantity: number }>;
}

function buildDeckIndex(entries: DeckEntry[]): DeckIndex {
  const quantityByName = new Map<string, number>();
  const oracleIdByName = new Map<string, string>();
  const cards = new Map<string, { card: CardRecord; quantity: number }>();
  for (const entry of entries) {
    for (const key of nameKeys(entry.card.name)) {
      quantityByName.set(key, (quantityByName.get(key) ?? 0) + entry.quantity);
      oracleIdByName.set(key, entry.card.oracleId);
    }
    const existing = cards.get(entry.card.oracleId);
    cards.set(entry.card.oracleId, {
      card: entry.card,
      quantity: (existing?.quantity ?? 0) + entry.quantity,
    });
  }
  return { quantityByName, oracleIdByName, cards };
}

/**
 * A split, modal or transforming card answers to its full name or its front
 * face. Spellbook and Scryfall disagree about which one they use, so every
 * lookup registers both.
 */
function nameKeys(name: string): string[] {
  const full = name.trim().toLocaleLowerCase();
  const front = full.split(" // ")[0];
  return front === full ? [full] : [full, front];
}

async function queryCommanderSpellbook(
  entries: DeckEntry[],
  format: ConstructedFormat,
  fetchImpl: typeof fetch,
  anchorOracleIds: string[] = [],
): Promise<SpellbookVariant[] | null> {
  const batches = batchEntries(entries, new Set(anchorOracleIds));
  const merged = new Map<string, SpellbookVariant>();
  for (const batch of batches) {
    const variants = await requestBatch(batch, fetchImpl);
    // A partial answer would be reported as a complete verified one, so any
    // failed batch degrades the whole lookup to the documented failure path.
    if (variants === null) return null;
    for (const variant of variants) {
      if (isLegalForFormat(variant, format)) merged.set(variant.id, variant);
    }
  }
  return [...merged.values()];
}

/**
 * Split entries into request-sized batches. Anchors are repeated in every
 * batch so a combo pairing an anchor with any candidate stays discoverable.
 */
export function batchEntries(entries: DeckEntry[], anchorOracleIds: Set<string>): DeckEntry[][] {
  if (entries.length <= MAX_ENTRIES_PER_REQUEST) return [entries];

  const anchors = entries.filter((entry) => anchorOracleIds.has(entry.card.oracleId));
  // Without usable anchors, plain sequential batching is the only option.
  if (anchors.length === 0 || anchors.length >= MAX_ENTRIES_PER_REQUEST) {
    const batches: DeckEntry[][] = [];
    for (let start = 0; start < entries.length; start += MAX_ENTRIES_PER_REQUEST) {
      batches.push(entries.slice(start, start + MAX_ENTRIES_PER_REQUEST));
    }
    return batches;
  }

  const anchorIds = new Set(anchors.map((entry) => entry.card.oracleId));
  const rest = entries.filter((entry) => !anchorIds.has(entry.card.oracleId));
  const capacity = MAX_ENTRIES_PER_REQUEST - anchors.length;
  const batches: DeckEntry[][] = [];
  for (let start = 0; start < rest.length; start += capacity) {
    batches.push([...anchors, ...rest.slice(start, start + capacity)]);
  }
  return batches.length > 0 ? batches : [anchors];
}

async function requestBatch(entries: DeckEntry[], fetchImpl: typeof fetch): Promise<SpellbookVariant[] | null> {
  const controller = typeof AbortController === "undefined" ? null : new AbortController();
  const timer = controller ? setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS) : null;
  try {
    const response = await fetchImpl(FIND_MY_COMBOS_URL, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({
        main: entries.map((entry) => ({ card: entry.card.name, quantity: entry.quantity })),
      }),
      signal: controller?.signal,
    });
    if (!response.ok) return null;
    const payload: unknown = await response.json();
    return parseSpellbookVariants(payload);
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Accepts both the JSON:API `results.included` shape and a plain `results` array. */
export function parseSpellbookVariants(payload: unknown): SpellbookVariant[] {
  const root = asRecord(payload);
  if (!root) return [];
  const results = asRecord(root.results);
  const rawList = Array.isArray(results?.included)
    ? results.included
    : Array.isArray(root.results)
      ? root.results
      : Array.isArray(root.included)
        ? root.included
        : [];
  const out: SpellbookVariant[] = [];
  for (const raw of rawList) {
    const variant = asRecord(raw);
    if (!variant || typeof variant.id !== "string") continue;
    const usesRaw = Array.isArray(variant.uses) ? variant.uses : [];
    const uses: SpellbookVariant["uses"] = [];
    for (const useRaw of usesRaw) {
      const use = asRecord(useRaw);
      const card = asRecord(use?.card);
      if (!use || !card || typeof card.name !== "string") continue;
      const quantity = typeof use.quantity === "number" && Number.isInteger(use.quantity) && use.quantity > 0
        ? use.quantity
        : 1;
      uses.push({
        name: card.name,
        oracleId: typeof card.oracleId === "string" ? card.oracleId : null,
        quantity,
      });
    }
    if (uses.length < 2) continue;
    out.push({
      id: variant.id,
      uses,
      description: typeof variant.description === "string" ? variant.description.trim() : "",
      prerequisites: [variant.easyPrerequisites, variant.notablePrerequisites]
        .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
        .join(" ")
        .trim(),
      produces: parseProduces(variant.produces),
      legalities: parseLegalities(variant.legalities),
    });
  }
  return out;
}

function parseProduces(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    const record = asRecord(item);
    if (!record) continue;
    const feature = asRecord(record.feature);
    const name = typeof feature?.name === "string"
      ? feature.name
      : typeof record.name === "string"
        ? record.name
        : null;
    if (name) out.push(name);
  }
  return [...new Set(out)];
}

function parseLegalities(raw: unknown): Record<string, boolean> {
  const record = asRecord(raw);
  const out: Record<string, boolean> = {};
  if (!record) return out;
  for (const [key, value] of Object.entries(record)) {
    if (typeof value === "boolean") out[key] = value;
  }
  return out;
}

function isLegalForFormat(variant: SpellbookVariant, format: ConstructedFormat): boolean {
  if (Object.keys(variant.legalities).length === 0) return true;
  const key = getFormatRules(format).scryfallLegalityKey;
  return variant.legalities[key] === true;
}

function toComboResult(variant: SpellbookVariant, index: DeckIndex): ComboResult {
  const pieces: ComboPiece[] = variant.uses.map((use) => {
    const key = nameKeys(use.name)[0];
    const present = index.quantityByName.get(key) ?? 0;
    return {
      oracleId: use.oracleId ?? index.oracleIdByName.get(key) ?? null,
      name: use.name,
      required: use.quantity,
      present,
    };
  });
  const merged = mergePieces(pieces);
  const cardOracleIds = [
    ...new Set(merged.map((piece) => piece.oracleId).filter((id): id is string => id !== null)),
  ];
  return {
    id: variant.id,
    source: "commander-spellbook",
    confidence: "verified",
    cardOracleIds,
    pieces: merged,
    cardCount: merged.length,
    description: variant.description || "Verified combo returned by Commander Spellbook.",
    prerequisites: variant.prerequisites || undefined,
    produces: variant.produces,
    complete: merged.every((piece) => piece.present >= piece.required),
    missing: merged.filter((piece) => piece.present < piece.required).map((piece) => piece.name),
  };
}

/** Spellbook lists one entry per printed piece; identical pieces collapse. */
function mergePieces(pieces: ComboPiece[]): ComboPiece[] {
  const merged = new Map<string, ComboPiece>();
  for (const piece of pieces) {
    const key = piece.oracleId ?? nameKeys(piece.name)[0];
    const existing = merged.get(key);
    if (existing) {
      existing.required += piece.required;
      existing.present = Math.max(existing.present, piece.present);
    } else {
      merged.set(key, { ...piece });
    }
  }
  return [...merged.values()];
}

// ── Local heuristic detection ──────────────────────────────────────────────

/**
 * Mutual-trigger loop families. Each family describes two cards that feed each
 * other: A triggers on event X and produces effect Y, B triggers on Y and
 * produces X. Adding a family here is the extension point for new loop shapes;
 * nothing needs to change in the search or ranking code.
 */
interface LoopFamily {
  id: string;
  description: string;
  /** Card A: triggers when its controller gains life. */
  triggersOnOwnLifeGain: RegExp;
  /** Card A: causes an opponent to lose life. */
  causesOpponentLifeLoss: RegExp;
  /** Card B: triggers when an opponent loses life. */
  triggersOnOpponentLifeLoss: RegExp;
  /** Card B: causes its controller to gain life. */
  causesOwnLifeGain: RegExp;
}

const LOOP_FAMILIES: LoopFamily[] = [
  {
    // The drain loop. Both halves are matched on their own clause and are
    // deliberately kept apart: "opponent loses life" (a trigger) must never be
    // read as "target opponent loses that much life" (an effect).
    id: "life-drain-mutual-trigger",
    description:
      "Life gain and opposing life loss trigger each other, draining the opponent without a stopping point.",
    triggersOnOwnLifeGain: /whenever you gain life/i,
    causesOpponentLifeLoss: /(?:target|each) opponent loses (?:that much|\d+) life|opponents? lose that much life/i,
    triggersOnOpponentLifeLoss: /whenever an? opponent loses life|whenever one or more opponents lose life/i,
    causesOwnLifeGain: /you gain (?:that much|\d+) life/i,
  },
];

/**
 * Detect two-card mutual-trigger loops among the deck's own cards.
 *
 * Returns one result per unordered pair, with the direction that formed the
 * loop recorded in the description. This is a structural text match, not a
 * rules simulation: it reports that the two cards reference each other's
 * outputs, not that the loop is guaranteed to terminate the game.
 */
export function detectHeuristicLoops(index: DeckIndex): ComboResult[] {
  const cards = [...index.cards.values()];
  const out: ComboResult[] = [];
  for (let i = 0; i < cards.length; i++) {
    for (let j = i + 1; j < cards.length; j++) {
      for (const family of LOOP_FAMILIES) {
        const [a, b] = [cards[i], cards[j]];
        const forward = isLoopPair(family, a.card, b.card);
        const reverse = forward ? null : isLoopPair(family, b.card, a.card);
        if (!forward && !reverse) continue;
        const [gain, loss] = forward ? [a.card, b.card] : [b.card, a.card];
        out.push({
          id: `heuristic:${family.id}:${a.card.oracleId}:${b.card.oracleId}`,
          source: "heuristic",
          confidence: "heuristic",
          cardOracleIds: [a.card.oracleId, b.card.oracleId],
          pieces: [a, b].map((entry) => ({
            oracleId: entry.card.oracleId,
            name: entry.card.name,
            required: 1,
            present: entry.quantity,
          })),
          cardCount: 2,
          description: `${gain.name} gains life and drains an opponent; ${loss.name} converts the opponent's life loss back into life gain. ${family.description}`,
          produces: ["Infinite life loss", "Infinite life gain"],
          complete: true,
          missing: [],
        });
        break;
      }
    }
  }
  return out;
}

function isLoopPair(family: LoopFamily, gainSide: CardRecord, lossSide: CardRecord): boolean {
  const gainText = gainSide.oracleText ?? "";
  const lossText = lossSide.oracleText ?? "";
  return family.triggersOnOwnLifeGain.test(gainText)
    && family.causesOpponentLifeLoss.test(gainText)
    && family.triggersOnOpponentLifeLoss.test(lossText)
    && family.causesOwnLifeGain.test(lossText);
}

// ── Ranking ────────────────────────────────────────────────────────────────

/**
 * Strongest first: fewer cards, then verified over heuristic, then complete
 * packages over ones the deck is short on, then name for stability.
 */
function compareCombos(a: ComboResult, b: ComboResult): number {
  if (a.cardCount !== b.cardCount) return a.cardCount - b.cardCount;
  if (a.confidence !== b.confidence) return a.confidence === "verified" ? -1 : 1;
  if (a.complete !== b.complete) return a.complete ? -1 : 1;
  if (a.missing.length !== b.missing.length) return a.missing.length - b.missing.length;
  return a.id.localeCompare(b.id);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}
