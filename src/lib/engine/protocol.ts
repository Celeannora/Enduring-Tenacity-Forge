/**
 * engine/protocol.ts — Bounded runtime validation for engine-bridge protocol v1.
 *
 * Bridges are local processes but still untrusted input: every response is
 * validated here before it reaches application state. These validators are
 * the source of truth for the limits in docs/engine-protocol.md.
 */

import type {
  AiPlayable,
  EngineCapabilities,
  EnginePoolStatus,
  EngineDeck,
  EngineId,
  EngineSupport,
  GameOutcome,
  GameRecord,
  GameReview,
  MatchupRequest,
  ReviewBoard,
  ReviewEvent,
  ReviewEventType,
  ReviewSide,
  SimulationRunWire,
} from "./types";

export const PROTOCOL_VERSION = 1;
export const MAX_REQUEST_BYTES = 256 * 1024;
// Turn-by-turn reviews of up to 100 games per matchup run to several MiB; the bridge is on loopback.
export const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
export const MAX_DECK_SECTION_ENTRIES = 250;
export const MAX_ENTRY_QUANTITY = 99;
export const MAX_GAMES_PER_JOB = 100_000;
export const MAX_CARD_LIST = 500;
export const UINT32_MAX = 0xffffffff;

export const JOB_STATUSES = ["queued", "running", "done", "cancelled", "failed"] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export const ERROR_CODES = [
  "unauthorized", "forbidden_origin", "bad_request", "not_found",
  "payload_too_large", "busy", "unsupported", "internal",
] as const;
export type EngineErrorCode = (typeof ERROR_CODES)[number];

export class EngineProtocolError extends Error {
  constructor(public readonly path: string, detail: string) {
    super(`Engine protocol violation at ${path}: ${detail}`);
    this.name = "EngineProtocolError";
  }
}

// ── primitive checks ─────────────────────────────────────────────────────────

type Obj = Record<string, unknown>;

function obj(v: unknown, path: string): Obj {
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new EngineProtocolError(path, "expected object");
  return v as Obj;
}

function str(v: unknown, path: string, min: number, max: number, pattern?: RegExp): string {
  if (typeof v !== "string") throw new EngineProtocolError(path, "expected string");
  if (v.length < min || v.length > max) throw new EngineProtocolError(path, `string length must be ${min}..${max}`);
  if (pattern && !pattern.test(v)) throw new EngineProtocolError(path, "string has invalid characters");
  return v;
}

function optStr(v: unknown, path: string, max: number): string | undefined {
  return v === undefined ? undefined : str(v, path, 0, max);
}

function int(v: unknown, path: string, min: number, max: number): number {
  if (typeof v !== "number" || !Number.isInteger(v)) throw new EngineProtocolError(path, "expected integer");
  if (v < min || v > max) throw new EngineProtocolError(path, `integer must be ${min}..${max}`);
  return v;
}

function bool(v: unknown, path: string): boolean {
  if (typeof v !== "boolean") throw new EngineProtocolError(path, "expected boolean");
  return v;
}

function arr<T>(v: unknown, path: string, max: number, item: (x: unknown, p: string) => T, min = 0): T[] {
  if (!Array.isArray(v)) throw new EngineProtocolError(path, "expected array");
  if (v.length < min || v.length > max) throw new EngineProtocolError(path, `array length must be ${min}..${max}`);
  return v.map((x, i) => item(x, `${path}[${i}]`));
}

function oneOf<T extends string>(v: unknown, path: string, values: readonly T[]): T {
  if (typeof v !== "string" || !(values as readonly string[]).includes(v)) {
    throw new EngineProtocolError(path, `expected one of ${values.join(", ")}`);
  }
  return v as T;
}

const ENGINE_IDS: readonly EngineId[] = ["forge", "xmage"];
const AI_PLAYABLE: readonly AiPlayable[] = ["yes", "poor", "unknown"];
const OUTCOMES: readonly GameOutcome[] = ["win", "loss", "draw", "timeout"];
const JOB_ID = /^[A-Za-z0-9_-]+$/;

// ── responses ────────────────────────────────────────────────────────────────

export function parseCapabilities(v: unknown): EngineCapabilities {
  const o = obj(v, "$");
  if (o.protocol !== PROTOCOL_VERSION) throw new EngineProtocolError("$.protocol", `unsupported protocol ${String(o.protocol)}`);
  const features = obj(o.features, "$.features");
  const limits = obj(o.limits, "$.limits");
  return {
    protocol: 1,
    engine: oneOf(o.engine, "$.engine", ENGINE_IDS),
    engineVersion: str(o.engineVersion, "$.engineVersion", 1, 64),
    engineCommit: o.engineCommit === undefined ? "" : str(o.engineCommit, "$.engineCommit", 0, 64),
    bridgeVersion: str(o.bridgeVersion, "$.bridgeVersion", 1, 64),
    aiProfiles: arr(o.aiProfiles, "$.aiProfiles", 32, (x, p) => str(x, p, 1, 64)),
    formats: arr(o.formats, "$.formats", 64, (x, p) => str(x, p, 1, 64)),
    features: {
      deckCheck: bool(features.deckCheck, "$.features.deckCheck"),
      matchups: bool(features.matchups, "$.features.matchups"),
      lineVerify: bool(features.lineVerify, "$.features.lineVerify"),
      ...(features.earlyStop === undefined ? {} : { earlyStop: bool(features.earlyStop, "$.features.earlyStop") }),
      ...(features.enginePool === undefined ? {} : { enginePool: bool(features.enginePool, "$.features.enginePool") }),
    },
    limits: {
      maxGamesPerJob: int(limits.maxGamesPerJob, "$.limits.maxGamesPerJob", 1, MAX_GAMES_PER_JOB),
      maxConcurrentJobs: int(limits.maxConcurrentJobs, "$.limits.maxConcurrentJobs", 1, 64),
    },
  };
}

function parseSupport(v: unknown, path: string): EngineSupport {
  const o = obj(v, path);
  const reason = optStr(o.reason, `${path}.reason`, 500);
  return {
    oracleId: str(o.oracleId, `${path}.oracleId`, 1, 64),
    supported: bool(o.supported, `${path}.supported`),
    aiPlayable: oneOf(o.aiPlayable, `${path}.aiPlayable`, AI_PLAYABLE),
    ...(reason ? { reason } : {}),
  };
}

/**
 * Validate a deck-check response. When `requested` is given, every requested
 * oracle id must be answered exactly once and no others may appear.
 */
export function parseDeckCheck(v: unknown, requested?: ReadonlySet<string>): EngineSupport[] {
  const o = obj(v, "$");
  const cards = arr(o.cards, "$.cards", MAX_DECK_SECTION_ENTRIES * 2, parseSupport);
  const seen = new Set<string>();
  for (const c of cards) {
    if (seen.has(c.oracleId)) throw new EngineProtocolError("$.cards", `duplicate oracleId ${c.oracleId}`);
    seen.add(c.oracleId);
    if (requested && !requested.has(c.oracleId)) throw new EngineProtocolError("$.cards", `unrequested oracleId ${c.oracleId}`);
  }
  if (requested) {
    for (const id of requested) if (!seen.has(id)) throw new EngineProtocolError("$.cards", `missing oracleId ${id}`);
  }
  return cards;
}

export function parseJobAccepted(v: unknown): { jobId: string } {
  const o = obj(v, "$");
  return { jobId: str(o.jobId, "$.jobId", 1, 64, JOB_ID) };
}

// ── match reviews (optional, bounded) ─────────────────────────────────────────

export const MAX_REVIEW_TURNS = 1000;
export const MAX_REVIEW_EVENTS = 600;
export const MAX_REVIEW_TEXT = 400;
export const MAX_HAND_CARDS = 30;
const REVIEW_EVENT_TYPES: readonly ReviewEventType[] = [
  "game_outcome", "turn", "mulligan", "zone_change", "player_control", "damage", "life",
  "land", "discard", "combat", "information", "stack_resolve", "stack_add", "effect_replaced", "other",
];

function parseSide(v: unknown, path: string): ReviewSide {
  const o = obj(v, path);
  const n = (k: string, min = 0, max = 10_000) => int(o[k], `${path}.${k}`, min, max);
  const side: ReviewSide = { life: n("life", -1_000_000, 1_000_000), hand: n("hand"), library: n("library"), lands: n("lands"), creatures: n("creatures"), graveyard: n("graveyard") };
  if (o.handCards !== undefined) side.handCards = arr(o.handCards, `${path}.handCards`, MAX_HAND_CARDS, (x, p) => str(x, p, 1, 200));
  return side;
}

function parseBoard(v: unknown, path: string): ReviewBoard {
  const o = obj(v, path);
  const b: ReviewBoard = {};
  if (o.you !== undefined) b.you = parseSide(o.you, `${path}.you`);
  if (o.opponent !== undefined) b.opponent = parseSide(o.opponent, `${path}.opponent`);
  return b;
}

function parseEvent(v: unknown, path: string): ReviewEvent {
  const o = obj(v, path);
  const raw = str(o.type, `${path}.type`, 1, 32);
  const type = (REVIEW_EVENT_TYPES as readonly string[]).includes(raw) ? (raw as ReviewEventType) : "other";
  const e: ReviewEvent = { type, text: str(o.text, `${path}.text`, 1, MAX_REVIEW_TEXT) };
  if (o.card !== undefined) e.card = str(o.card, `${path}.card`, 1, 200);
  return e;
}

export function parseGameReview(v: unknown, path = "$.review"): GameReview {
  const o = obj(v, path);
  let count = 0;
  const events = (x: unknown, p: string) => {
    const list = arr(x, p, MAX_REVIEW_EVENTS, parseEvent);
    count += list.length;
    if (count > MAX_REVIEW_EVENTS) throw new EngineProtocolError(p, `more than ${MAX_REVIEW_EVENTS} events in one game`);
    return list;
  };
  const pregame = events(o.pregame, `${path}.pregame`);
  const turns = arr(o.turns, `${path}.turns`, MAX_REVIEW_TURNS, (t, p) => {
    const to = obj(t, p);
    return {
      turn: int(to.turn, `${p}.turn`, 1, MAX_REVIEW_TURNS),
      active: oneOf(to.active, `${p}.active`, ["you", "opponent"] as const),
      title: str(to.title, `${p}.title`, 0, MAX_REVIEW_TEXT),
      ...(to.start !== undefined ? { start: parseBoard(to.start, `${p}.start`) } : {}),
      events: events(to.events, `${p}.events`),
    };
  });
  const review: GameReview = { pregame, turns, truncated: o.truncated === true };
  if (o.end !== undefined) review.end = parseBoard(o.end, `${path}.end`);
  return review;
}

function parseGameRecord(games: number) {
  return (v: unknown, path: string): GameRecord => {
    const o = obj(v, path);
    const rec: GameRecord = {
      game: int(o.game, `${path}.game`, 1, games),
      outcome: oneOf(o.outcome, `${path}.outcome`, OUTCOMES),
      turns: int(o.turns, `${path}.turns`, 0, 1000),
      onPlay: bool(o.onPlay, `${path}.onPlay`),
    };
    // A malformed review never costs the result: drop the review, keep the counts.
    if (o.review !== undefined) {
      try { rec.review = parseGameReview(o.review, `${path}.review`); } catch { /* ignore bad review */ }
    }
    return rec;
  };
}

export function parseRunWire(v: unknown, path = "$.result"): SimulationRunWire {
  const o = obj(v, path);
  const games = int(o.games, `${path}.games`, 0, MAX_GAMES_PER_JOB);
  const wins = int(o.wins, `${path}.wins`, 0, games);
  const losses = int(o.losses, `${path}.losses`, 0, games);
  const draws = int(o.draws, `${path}.draws`, 0, games);
  const timeouts = int(o.timeouts, `${path}.timeouts`, 0, games);
  if (wins + losses + draws + timeouts !== games) {
    throw new EngineProtocolError(`${path}.games`, "wins + losses + draws + timeouts must equal games");
  }
  const ids = (x: unknown, p: string) => str(x, p, 1, 64);
  const run: SimulationRunWire = {
    engine: oneOf(o.engine, `${path}.engine`, ENGINE_IDS),
    engineVersion: str(o.engineVersion, `${path}.engineVersion`, 1, 64),
    aiProfile: str(o.aiProfile, `${path}.aiProfile`, 1, 64),
    seed: int(o.seed, `${path}.seed`, 0, UINT32_MAX),
    games, wins, losses, draws, timeouts,
    unsupportedCards: arr(o.unsupportedCards, `${path}.unsupportedCards`, MAX_CARD_LIST, ids),
    aiPoorCards: arr(o.aiPoorCards, `${path}.aiPoorCards`, MAX_CARD_LIST, ids),
    durationMs: int(o.durationMs, `${path}.durationMs`, 0, Number.MAX_SAFE_INTEGER),
  };
  if (o.gameRecords !== undefined) {
    run.gameRecords = arr(o.gameRecords, `${path}.gameRecords`, games, parseGameRecord(games));
  }
  if (o.stoppedEarly !== undefined && bool(o.stoppedEarly, `${path}.stoppedEarly`)) {
    run.stoppedEarly = true;
    run.gamesRequested = int(o.gamesRequested, `${path}.gamesRequested`, games, MAX_GAMES_PER_JOB);
  }
  return run;
}

/** Validate `GET/POST /v1/pool`. */
export function parsePool(v: unknown): EnginePoolStatus {
  const o = obj(v, "$");
  const max = int(o.max, "$.max", 1, 64);
  return {
    engines: int(o.engines, "$.engines", 1, max),
    ready: int(o.ready, "$.ready", 0, max),
    starting: o.starting === undefined ? 0 : int(o.starting, "$.starting", 0, max),
    max,
    recommended: int(o.recommended, "$.recommended", 1, max),
    cores: int(o.cores, "$.cores", 1, 4096),
    memoryMb: int(o.memoryMb, "$.memoryMb", 0, Number.MAX_SAFE_INTEGER),
    perEngineMb: int(o.perEngineMb, "$.perEngineMb", 0, 1 << 20),
  };
}

export interface JobStatusResponse {
  jobId: string;
  status: JobStatus;
  progress: { gamesCompleted: number; gamesTotal: number };
  result?: SimulationRunWire;
  error?: { code: EngineErrorCode; message: string };
}

function parseErrorObject(v: unknown, path: string): { code: EngineErrorCode; message: string } {
  const o = obj(v, path);
  return {
    code: oneOf(o.code, `${path}.code`, ERROR_CODES),
    message: o.message === undefined ? "" : str(o.message, `${path}.message`, 0, 2000),
  };
}

export function parseJobStatus(v: unknown, expectedJobId?: string): JobStatusResponse {
  const o = obj(v, "$");
  const jobId = str(o.jobId, "$.jobId", 1, 64, JOB_ID);
  if (expectedJobId !== undefined && jobId !== expectedJobId) {
    throw new EngineProtocolError("$.jobId", "does not match the requested job");
  }
  const status = oneOf(o.status, "$.status", JOB_STATUSES);
  const p = obj(o.progress, "$.progress");
  const gamesTotal = int(p.gamesTotal, "$.progress.gamesTotal", 0, MAX_GAMES_PER_JOB);
  const progress = { gamesCompleted: int(p.gamesCompleted, "$.progress.gamesCompleted", 0, gamesTotal), gamesTotal };
  const out: JobStatusResponse = { jobId, status, progress };
  if (status === "done") {
    if (o.result === undefined) throw new EngineProtocolError("$.result", "required when status is done");
    out.result = parseRunWire(o.result);
  } else if (o.result !== undefined) {
    throw new EngineProtocolError("$.result", "only allowed when status is done");
  }
  if (status === "failed") {
    if (o.error === undefined) throw new EngineProtocolError("$.error", "required when status is failed");
    out.error = parseErrorObject(o.error, "$.error");
  } else if (o.error !== undefined) {
    throw new EngineProtocolError("$.error", "only allowed when status is failed");
  }
  return out;
}

/** Parse a non-2xx error body; returns null when it is not a valid error body. */
export function parseErrorBody(v: unknown): { code: EngineErrorCode; message: string } | null {
  try {
    return parseErrorObject(obj(v, "$").error, "$.error");
  } catch {
    return null;
  }
}

// ── outgoing request validation ──────────────────────────────────────────────

function checkDeck(deck: EngineDeck, path: string): void {
  str(deck.name, `${path}.name`, 0, 200);
  const entry = (e: unknown, p: string) => {
    const o = obj(e, p);
    int(o.quantity, `${p}.quantity`, 1, MAX_ENTRY_QUANTITY);
    const c = obj(o.card, `${p}.card`);
    str(c.oracleId, `${p}.card.oracleId`, 1, 64);
    str(c.name, `${p}.card.name`, 1, 200);
    str(c.forgeName, `${p}.card.forgeName`, 1, 200);
    str(c.forgeScript, `${p}.card.forgeScript`, 0, 200);
    str(c.forgeEdition, `${p}.card.forgeEdition`, 0, 16);
    str(c.xmageSet, `${p}.card.xmageSet`, 0, 16);
    str(c.xmageNumber, `${p}.card.xmageNumber`, 0, 16);
  };
  arr(deck.main, `${path}.main`, MAX_DECK_SECTION_ENTRIES, entry, 1);
  arr(deck.side, `${path}.side`, MAX_DECK_SECTION_ENTRIES, entry);
}

export function validateDeck(deck: EngineDeck, path = "deck"): void {
  checkDeck(deck, path);
}

export function validateMatchupRequest(req: MatchupRequest, maxGames = MAX_GAMES_PER_JOB): void {
  checkDeck(req.deck, "deck");
  checkDeck(req.opponent, "opponent");
  int(req.games, "games", 1, Math.min(maxGames, MAX_GAMES_PER_JOB));
  int(req.seed, "seed", 0, UINT32_MAX);
  str(req.aiProfile, "aiProfile", 1, 64);
  if (req.opponentAiProfile !== undefined) str(req.opponentAiProfile, "opponentAiProfile", 1, 64);
  if (req.perGameTimeoutSec !== undefined) int(req.perGameTimeoutSec, "perGameTimeoutSec", 10, 3600);
  if (req.earlyStop !== undefined) bool(req.earlyStop, "earlyStop");
  if (req.allowUnsupported !== undefined) bool(req.allowUnsupported, "allowUnsupported");
  if (req.format !== undefined) str(req.format, "format", 1, 64);
  if (req.bestOf !== undefined && req.bestOf !== 1) throw new EngineProtocolError("bestOf", "v1 supports single games only");
}

// ── session discovery ────────────────────────────────────────────────────────

export const SESSION_STATES = ["loading", "ready", "failed"] as const;
export type EngineSessionState = (typeof SESSION_STATES)[number];

export interface EngineSession {
  engine: EngineId;
  state: EngineSessionState;
  message: string;
  token: string;
}

/** Validate `GET /v1/session` (bundled bridges only; see docs/engine-protocol.md §3). */
export function parseSession(v: unknown): EngineSession {
  const o = obj(v, "$");
  if (o.protocol !== PROTOCOL_VERSION) throw new EngineProtocolError("$.protocol", `unsupported protocol ${String(o.protocol)}`);
  return {
    engine: oneOf(o.engine, "$.engine", ENGINE_IDS),
    state: oneOf(o.state, "$.state", SESSION_STATES),
    message: o.message === undefined ? "" : str(o.message, "$.message", 0, 500),
    token: str(o.token, "$.token", 16, 128, /^[A-Za-z0-9_-]+$/),
  };
}
