/**
 * engine/types.ts — The SimulationEngine port.
 *
 * Optional, local rules engines (Forge, XMage) run behind a loopback HTTP
 * bridge and are reached through this port. The wire contract is specified in
 * docs/engine-protocol.md (protocol v1); runtime validation lives in
 * ./protocol.ts. Nothing in this file has runtime behaviour.
 *
 * Honesty rule: a SimulationRun is AI-vs-AI evidence from one engine, AI
 * profile and seed. It is never ladder/market data and must never be blended
 * into the live competitive track (see src/lib/meta/liveWinRate.ts).
 */

export type EngineId = "forge" | "xmage";

/** How the app names a card to an engine. See ./identity.ts. */
export interface EngineCardRef {
  /** Canonical identity in this app (Scryfall oracle_id). */
  oracleId: string;
  /** Scryfall full name, e.g. "Fire // Ice". */
  name: string;
  /** Forge card-db name: split "A // B"; DFC/MDFC/adventure/flip → front face. */
  forgeName: string;
  /** Predicted Forge cardsfolder path, e.g. "f/fire_ice.txt". A hint; the bridge is authoritative. */
  forgeScript: string;
  /** Forge edition code ("" when unknown). */
  forgeEdition: string;
  /** XMage set code ("" when unknown). */
  xmageSet: string;
  /** XMage collector number ("" when unknown). */
  xmageNumber: string;
}

export interface EngineDeckEntry {
  quantity: number;
  card: EngineCardRef;
}

export interface EngineDeck {
  name: string;
  main: EngineDeckEntry[];
  side: EngineDeckEntry[];
}

export type AiPlayable = "yes" | "poor" | "unknown";

export interface EngineSupport {
  oracleId: string;
  supported: boolean;
  aiPlayable: AiPlayable;
  reason?: string;
}

export interface EngineCapabilities {
  protocol: 1;
  engine: EngineId;
  engineVersion: string;
  engineCommit: string;
  bridgeVersion: string;
  aiProfiles: string[];
  formats: string[];
  features: {
    deckCheck: boolean;
    matchups: boolean;
    lineVerify: boolean;
    /** The bridge honours `earlyStop` on matchup requests. */
    earlyStop?: boolean;
    /** The bridge exposes GET/POST /v1/pool and can run several engines. */
    enginePool?: boolean;
  };
  limits: { maxGamesPerJob: number; maxConcurrentJobs: number };
}

export interface MatchupRequest {
  deck: EngineDeck;
  opponent: EngineDeck;
  /** Number of single games to play. */
  games: number;
  /** uint32 seed; same seed + same inputs ⇒ same results. */
  seed: number;
  aiProfile: string;
  opponentAiProfile?: string;
  perGameTimeoutSec?: number;
  /** Stop once the matchup is clearly lopsided (bridge decides; see docs/engine-protocol.md). */
  earlyStop?: boolean;
  /** Allow running with stripped unsupported cards instead of failing fast (default false). */
  allowUnsupported?: boolean;
  format?: string;
  /** v1 supports single games only. */
  bestOf?: 1;
}

export type GameOutcome = "win" | "loss" | "draw" | "timeout";

export interface GameRecord {
  game: number;
  outcome: GameOutcome;
  turns: number;
  onPlay: boolean;
  /** Turn-by-turn record of the game, when the bridge supplies one. */
  review?: GameReview;
}

/** One side's public board state at a moment in the game. */
export interface ReviewSide {
  life: number;
  hand: number;
  library: number;
  lands: number;
  creatures: number;
  graveyard: number;
  /** Card names in hand; only sent for the tested deck ("you"). */
  handCards?: string[];
}

export interface ReviewBoard {
  you?: ReviewSide;
  opponent?: ReviewSide;
}

export type ReviewEventType =
  | "game_outcome" | "turn" | "mulligan" | "zone_change" | "player_control" | "damage" | "life"
  | "land" | "discard" | "combat" | "information" | "stack_resolve" | "stack_add" | "effect_replaced" | "other";

export interface ReviewEvent {
  type: ReviewEventType;
  /** Engine log text with player names replaced by "You" / "Opponent". */
  text: string;
  card?: string;
}

export interface ReviewTurn {
  /** 1-based game turn (both players' turns count). */
  turn: number;
  active: "you" | "opponent";
  title: string;
  /** Board at the start of the turn. */
  start?: ReviewBoard;
  events: ReviewEvent[];
}

export interface GameReview {
  pregame: ReviewEvent[];
  turns: ReviewTurn[];
  end?: ReviewBoard;
  /** True when the bridge dropped events past its per-game cap. */
  truncated: boolean;
}

/** Raw counts as reported by a bridge (validated, but not yet interpreted). */
export interface SimulationRunWire {
  engine: EngineId;
  engineVersion: string;
  aiProfile: string;
  seed: number;
  games: number;
  wins: number;
  losses: number;
  draws: number;
  timeouts: number;
  unsupportedCards: string[];
  aiPoorCards: string[];
  durationMs: number;
  gameRecords?: GameRecord[];
  /** Set when the bridge stopped early; `games` is then below `gamesRequested`. */
  stoppedEarly?: boolean;
  gamesRequested?: number;
}

/** A run with every derived number recomputed client-side. */
export interface SimulationRun extends SimulationRunWire {
  /** wins / (wins + losses); null when that denominator is zero. */
  winRate: number | null;
  /** Wilson 95% interval over the same denominator; null when undefined. */
  ci95: [number, number] | null;
}

export interface MatchupProgress {
  gamesCompleted: number;
  gamesTotal: number;
  status: "queued" | "running";
}

/** `GET /v1/pool`: how many engines run games side by side. */
export interface EnginePoolStatus {
  /** Engines asked for. */
  engines: number;
  /** Engines loaded and accepting games. */
  ready: number;
  /** Engines still loading. */
  starting: number;
  max: number;
  recommended: number;
  cores: number;
  memoryMb: number;
  perEngineMb: number;
}

export interface SimulationEngine {
  readonly id: EngineId;
  capabilities(signal?: AbortSignal): Promise<EngineCapabilities>;
  checkDeck(deck: EngineDeck, signal?: AbortSignal): Promise<EngineSupport[]>;
  runMatchup(
    req: MatchupRequest,
    options?: { signal?: AbortSignal; onProgress?: (p: MatchupProgress) => void },
  ): Promise<SimulationRun>;
  /** Optional: engines that can run games side by side. */
  pool?(signal?: AbortSignal): Promise<EnginePoolStatus | null>;
  resizePool?(engines: number, signal?: AbortSignal): Promise<EnginePoolStatus | null>;
}

export interface EngineSettings {
  engineId: "none" | EngineId;
  /** Loopback base URL, e.g. "http://127.0.0.1:17280". */
  baseUrl: string;
  /** Per-launch bearer token issued by the bridge. */
  token: string;
}

/** How hard the app drives the local engine; stored on this computer. */
export interface TestSpeedSettings {
  /** Engines to run side by side; "auto" picks from cores and memory. */
  engines: "auto" | number;
  /** Let the bridge stop a matchup once it is clearly decided. */
  earlyStop: boolean;
  /** A game still going after this is counted as a timeout. */
  perGameTimeoutSec: number;
}

export const DEFAULT_TEST_SPEED: TestSpeedSettings = { engines: "auto", earlyStop: true, perGameTimeoutSec: 60 };

export const DEFAULT_ENGINE_SETTINGS: EngineSettings = {
  engineId: "none",
  baseUrl: "http://127.0.0.1:17280",
  token: "",
};
