/**
 * engine/sidecarClient.ts — SimulationEngine over the loopback HTTP bridge
 * protocol v1 (docs/engine-protocol.md).
 *
 * Security posture:
 *  - refuses any base URL whose host is not loopback;
 *  - sends the per-launch bearer token on every request;
 *  - caps response size and validates every body (./protocol.ts);
 *  - never trusts bridge-derived numbers (./evidence.ts recomputes them).
 */

import { finalizeRun } from "./evidence";
import {
  EngineProtocolError,
  MAX_REQUEST_BYTES,
  MAX_RESPONSE_BYTES,
  parseCapabilities,
  parseDeckCheck,
  parseErrorBody,
  parseJobAccepted,
  parseJobStatus,
  parsePool,
  parseSession,
  type EngineSession,
  validateDeck,
  validateMatchupRequest,
  type EngineErrorCode,
} from "./protocol";
import type {
  EngineCapabilities,
  EngineDeck,
  EngineId,
  EnginePoolStatus,
  EngineSettings,
  EngineSupport,
  MatchupProgress,
  MatchupRequest,
  SimulationEngine,
  SimulationRun,
} from "./types";

export class EngineHttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: EngineErrorCode | "http",
    message: string,
  ) {
    super(message);
    this.name = "EngineHttpError";
  }
}

export class EngineConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EngineConfigError";
  }
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

/** Parse and validate a loopback base URL; returns it without a trailing slash. */
export function normalizeLoopbackBaseUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new EngineConfigError(`Engine URL is not a valid URL: ${raw}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new EngineConfigError("Engine URL must use http: or https:");
  }
  if (!LOOPBACK_HOSTS.has(url.hostname)) {
    throw new EngineConfigError(`Engine URL must point at this computer (127.0.0.1, localhost or [::1]), not ${url.hostname}`);
  }
  if (url.username || url.password) throw new EngineConfigError("Engine URL must not contain credentials");
  if (url.search || url.hash) throw new EngineConfigError("Engine URL must not contain a query or fragment");
  return url.origin + url.pathname.replace(/\/+$/, "");
}

function abortError(): Error {
  const err = new Error("The engine run was cancelled.");
  err.name = "AbortError";
  return err;
}

/** Combine signals without relying on AbortSignal.any (not universally available). */
function linkSignals(signals: (AbortSignal | undefined)[]): { signal: AbortSignal; dispose: () => void } {
  const controller = new AbortController();
  const listeners: [AbortSignal, () => void][] = [];
  for (const s of signals) {
    if (!s) continue;
    if (s.aborted) {
      controller.abort();
      break;
    }
    const onAbort = () => controller.abort();
    s.addEventListener("abort", onAbort, { once: true });
    listeners.push([s, onAbort]);
  }
  return {
    signal: controller.signal,
    dispose: () => listeners.forEach(([s, l]) => s.removeEventListener("abort", l)),
  };
}

export interface SidecarDeps {
  fetch?: typeof fetch;
  /** Resolves after `ms`, or rejects with AbortError when the signal aborts. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Per-request timeout in ms (default 15 000). */
  requestTimeoutMs?: number;
  /** Polling backoff (defaults 250 → ×1.5 → 2000 ms). */
  pollInitialMs?: number;
  pollMaxMs?: number;
}

const defaultSleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(abortError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });

export class SidecarEngine implements SimulationEngine {
  readonly id: EngineId;
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly requestTimeoutMs: number;
  private readonly pollInitialMs: number;
  private readonly pollMaxMs: number;
  private capsCache: EngineCapabilities | null = null;

  constructor(id: EngineId, settings: Pick<EngineSettings, "baseUrl" | "token">, deps: SidecarDeps = {}) {
    this.id = id;
    this.baseUrl = normalizeLoopbackBaseUrl(settings.baseUrl);
    if (!settings.token || settings.token.length < 16 || /\s/.test(settings.token)) {
      throw new EngineConfigError("Engine token is missing or malformed; copy it from the engine launcher.");
    }
    this.token = settings.token;
    this.fetchImpl = deps.fetch ?? ((...args) => fetch(...args));
    this.sleep = deps.sleep ?? defaultSleep;
    this.requestTimeoutMs = deps.requestTimeoutMs ?? 15_000;
    this.pollInitialMs = deps.pollInitialMs ?? 250;
    this.pollMaxMs = deps.pollMaxMs ?? 2_000;
  }

  private async request(method: "GET" | "POST" | "DELETE", path: string, body?: unknown, signal?: AbortSignal): Promise<unknown> {
    if (signal?.aborted) throw abortError();
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), this.requestTimeoutMs);
    const linked = linkSignals([signal, timeout.signal]);
    try {
      let payload: string | undefined;
      if (body !== undefined) {
        payload = JSON.stringify(body);
        if (new TextEncoder().encode(payload).length > MAX_REQUEST_BYTES) {
          throw new EngineConfigError("Request is too large for the engine bridge (256 KiB limit).");
        }
      }
      let res: Response;
      try {
        res = await this.fetchImpl(`${this.baseUrl}${path}`, {
          method,
          headers: {
            Authorization: `Bearer ${this.token}`,
            Accept: "application/json",
            ...(payload !== undefined ? { "Content-Type": "application/json" } : {}),
          },
          body: payload,
          signal: linked.signal,
          credentials: "omit",
          cache: "no-store",
          redirect: "error",
        });
      } catch (e) {
        if (signal?.aborted) throw abortError();
        if (timeout.signal.aborted) throw new EngineHttpError(0, "http", `Engine bridge did not answer within ${this.requestTimeoutMs} ms.`);
        throw new EngineHttpError(0, "http", `Engine bridge is not reachable at ${this.baseUrl} (${(e as Error).message}).`);
      }
      const declared = Number(res.headers.get("content-length") ?? "0");
      if (declared > MAX_RESPONSE_BYTES) throw new EngineProtocolError("$", "response exceeds 16 MiB");
      const text = await res.text();
      if (text.length > MAX_RESPONSE_BYTES) throw new EngineProtocolError("$", "response exceeds 16 MiB");
      let json: unknown = undefined;
      if (text.length > 0) {
        try {
          json = JSON.parse(text);
        } catch {
          if (res.ok) throw new EngineProtocolError("$", "response is not valid JSON");
        }
      }
      if (!res.ok) {
        const err = parseErrorBody(json);
        throw new EngineHttpError(res.status, err?.code ?? "http", err?.message || `Engine bridge returned HTTP ${res.status}.`);
      }
      return json;
    } finally {
      clearTimeout(timer);
      linked.dispose();
    }
  }

  async capabilities(signal?: AbortSignal): Promise<EngineCapabilities> {
    if (this.capsCache) return this.capsCache;
    const caps = parseCapabilities(await this.request("GET", "/v1/capabilities", undefined, signal));
    if (caps.engine !== this.id) {
      throw new EngineProtocolError("$.engine", `bridge reports engine "${caps.engine}" but "${this.id}" was configured`);
    }
    this.capsCache = caps;
    return caps;
  }

  /** Engines running side by side, or null when the bridge has a single engine. */
  async pool(signal?: AbortSignal): Promise<EnginePoolStatus | null> {
    const caps = await this.capabilities(signal);
    if (!caps.features.enginePool) return null;
    return parsePool(await this.request("GET", "/v1/pool", undefined, signal));
  }

  /** Ask for `engines` engines; new ones take a few seconds each to load. */
  async resizePool(engines: number, signal?: AbortSignal): Promise<EnginePoolStatus | null> {
    const caps = await this.capabilities(signal);
    if (!caps.features.enginePool) return null;
    if (!Number.isInteger(engines) || engines < 1 || engines > 64) throw new EngineConfigError("Engine count must be a whole number from 1 to 64.");
    return parsePool(await this.request("POST", "/v1/pool", { engines }, signal));
  }

  async checkDeck(deck: EngineDeck, signal?: AbortSignal): Promise<EngineSupport[]> {
    validateDeck(deck);
    const caps = await this.capabilities(signal);
    if (!caps.features.deckCheck) throw new EngineHttpError(501, "unsupported", `${this.id} bridge does not support deck checks.`);
    const requested = new Set([...deck.main, ...deck.side].map((e) => e.card.oracleId));
    return parseDeckCheck(await this.request("POST", "/v1/decks/check", { deck }, signal), requested);
  }

  async runMatchup(
    req: MatchupRequest,
    options: { signal?: AbortSignal; onProgress?: (p: MatchupProgress) => void } = {},
  ): Promise<SimulationRun> {
    const { signal, onProgress } = options;
    const caps = await this.capabilities(signal);
    if (!caps.features.matchups) throw new EngineHttpError(501, "unsupported", `${this.id} bridge does not run matchups.`);
    validateMatchupRequest(req, caps.limits.maxGamesPerJob);

    const { jobId } = parseJobAccepted(await this.request("POST", "/v1/matchups", req, signal));
    const path = `/v1/jobs/${encodeURIComponent(jobId)}`;

    const cancelRemote = () => {
      // Best effort; never surfaces errors to the caller.
      this.request("DELETE", path).catch(() => undefined);
    };

    let delay = this.pollInitialMs;
    let lastCompleted = -1;
    try {
      for (;;) {
        const status = parseJobStatus(await this.request("GET", path, undefined, signal), jobId);
        if (status.progress.gamesTotal !== req.games) {
          throw new EngineProtocolError("$.progress.gamesTotal", "does not match the requested number of games");
        }
        if (status.status === "queued" || status.status === "running") {
          if (status.progress.gamesCompleted < lastCompleted) {
            throw new EngineProtocolError("$.progress.gamesCompleted", "progress went backwards");
          }
          lastCompleted = status.progress.gamesCompleted;
          onProgress?.({ ...status.progress, status: status.status });
          await this.sleep(delay, signal);
          delay = Math.min(this.pollMaxMs, Math.round(delay * 1.5));
          continue;
        }
        if (status.status === "done" && status.result) {
          const wire = status.result;
          if (wire.engine !== this.id) throw new EngineProtocolError("$.result.engine", "does not match the configured engine");
          if (wire.seed !== req.seed >>> 0) throw new EngineProtocolError("$.result.seed", "does not match the requested seed");
          const early = req.earlyStop === true && wire.stoppedEarly === true && wire.gamesRequested === req.games && wire.games <= req.games;
          if (wire.games !== req.games && !early) throw new EngineProtocolError("$.result.games", "does not match the requested number of games");
          return finalizeRun(wire);
        }
        if (status.status === "cancelled") throw abortError();
        const err = status.error;
        throw new EngineHttpError(500, err?.code ?? "internal", err?.message || "The engine run failed.");
      }
    } catch (e) {
      if ((e as Error).name === "AbortError" || signal?.aborted) {
        cancelRemote();
        throw abortError();
      }
      throw e;
    }
  }
}

/**
 * Ask a bundled bridge for its per-launch session (state and bearer token).
 * Only bridges started by the one-shot setup expose this; the bridge answers
 * only to the app's own origin, so other websites cannot read the token.
 */
export async function fetchEngineSession(
  baseUrl: string,
  deps: Pick<SidecarDeps, "fetch" | "requestTimeoutMs"> & { signal?: AbortSignal } = {},
): Promise<EngineSession> {
  const base = normalizeLoopbackBaseUrl(baseUrl);
  const fetchImpl = deps.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), deps.requestTimeoutMs ?? 5_000);
  const linked = linkSignals([deps.signal, timeout.signal]);
  try {
    let res: Response;
    try {
      res = await fetchImpl(`${base}/v1/session`, {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: linked.signal,
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
      });
    } catch (e) {
      if (deps.signal?.aborted) throw abortError();
      throw new EngineHttpError(0, "http", `Engine bridge is not reachable at ${base} (${(e as Error).message}).`);
    }
    const text = await res.text();
    if (text.length > 16_384) throw new EngineProtocolError("$", "session response is too large");
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    if (!res.ok) {
      const err = parseErrorBody(json);
      throw new EngineHttpError(res.status, err?.code ?? "http", err?.message || `Engine bridge returned HTTP ${res.status}.`);
    }
    return parseSession(json);
  } finally {
    clearTimeout(timer);
    linked.dispose();
  }
}
