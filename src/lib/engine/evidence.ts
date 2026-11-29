/**
 * engine/evidence.ts — Turning raw engine counts into honest evidence.
 *
 * - finalizeRun: recompute every derived number client-side.
 * - deckHash / runCacheKey: reproducible identity for caching.
 * - assessRun: decide whether a simulated win rate may be shown at all, and
 *   with what confidence. Simulated evidence is a separate track from live
 *   market data and heuristic scores; nothing here blends them.
 */

import { wilsonInterval } from "./stats";
import type { EngineDeck, MatchupRequest, SimulationRun, SimulationRunWire } from "./types";

export function finalizeRun(wire: SimulationRunWire): SimulationRun {
  const decided = wire.wins + wire.losses;
  return {
    ...wire,
    winRate: decided > 0 ? wire.wins / decided : null,
    ci95: wilsonInterval(wire.wins, decided),
  };
}

/** 32-bit FNV-1a over a string, as 8 hex chars. */
function fnv1a(input: string, seed = 0x811c9dc5): string {
  let h = seed >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

/** Order-independent hash of a deck's (oracleId, quantity) contents. Name is ignored. */
export function deckHash(deck: EngineDeck): string {
  const section = (tag: string, entries: EngineDeck["main"]) => {
    const totals = new Map<string, number>();
    for (const e of entries) totals.set(e.card.oracleId, (totals.get(e.card.oracleId) ?? 0) + e.quantity);
    return [...totals.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([id, q]) => `${tag}:${id}:${q}`)
      .join("|");
  };
  const canonical = `${section("M", deck.main)}#${section("S", deck.side)}`;
  // Two independent 32-bit hashes → 64 bits; ample for a local cache.
  return fnv1a(canonical) + fnv1a(canonical, 0x01000193 ^ 0x5bd1e995);
}

export function runCacheKey(engine: string, engineVersion: string, req: MatchupRequest): string {
  return [
    "v1",
    engine,
    engineVersion,
    req.aiProfile,
    req.opponentAiProfile ?? req.aiProfile,
    req.format ?? "",
    req.perGameTimeoutSec ?? 120,
    req.seed >>> 0,
    req.games,
    req.earlyStop ? "early" : "full",
    deckHash(req.deck),
    deckHash(req.opponent),
  ].join("|");
}

export type EvidenceStatus = "withheld" | "low_confidence" | "ok";

export interface EvidenceAssessment {
  status: EvidenceStatus;
  reasons: string[];
}

export interface AssessOptions {
  /** Share of distinct cards (both decks) the AI plays poorly above which confidence is low. */
  maxAiPoorShare?: number;
  /** Share of games that timed out above which confidence is low. */
  maxTimeoutShare?: number;
  /** Decided games (wins + losses) below which confidence is low. */
  minDecidedGames?: number;
}

export const DEFAULT_ASSESS_OPTIONS: Required<AssessOptions> = {
  maxAiPoorShare: 0.15,
  maxTimeoutShare: 0.1,
  minDecidedGames: 30,
};

function distinctOracleIds(req: Pick<MatchupRequest, "deck" | "opponent">): Set<string> {
  const ids = new Set<string>();
  for (const d of [req.deck, req.opponent]) for (const e of [...d.main, ...d.side]) ids.add(e.card.oracleId);
  return ids;
}

export function assessRun(
  run: SimulationRun,
  req: Pick<MatchupRequest, "deck" | "opponent">,
  options: AssessOptions = {},
): EvidenceAssessment {
  const opts = { ...DEFAULT_ASSESS_OPTIONS, ...options };
  const reasons: string[] = [];

  if (run.unsupportedCards.length > 0) {
    return {
      status: "withheld",
      reasons: [`${run.unsupportedCards.length} card(s) are not implemented in ${run.engine}; the games did not use the real decks.`],
    };
  }
  if (run.winRate === null) {
    return { status: "withheld", reasons: ["No game reached a win or a loss."] };
  }

  const distinct = distinctOracleIds(req).size || 1;
  const poorShare = new Set(run.aiPoorCards).size / distinct;
  if (poorShare > opts.maxAiPoorShare) {
    reasons.push(`The ${run.engine} AI is known to misplay ${run.aiPoorCards.length} card(s) in these decks.`);
  }
  if (run.games > 0 && run.timeouts / run.games > opts.maxTimeoutShare) {
    reasons.push(`${run.timeouts} of ${run.games} games timed out.`);
  }
  const decided = run.wins + run.losses;
  if (decided < opts.minDecidedGames) {
    reasons.push(`Only ${decided} decided game(s); the interval is wide.`);
  }
  return { status: reasons.length ? "low_confidence" : "ok", reasons };
}
