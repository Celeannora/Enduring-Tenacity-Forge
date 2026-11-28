import { describe, it, expect } from "vitest";
import { makeEngine } from "../factory";
import { EngineProtocolError } from "../protocol";
import { EngineConfigError, EngineHttpError, normalizeLoopbackBaseUrl, SidecarEngine, type SidecarDeps } from "../sidecarClient";
import { DEFAULT_ENGINE_SETTINGS } from "../types";
import { capabilities, deck, matchup } from "./fixtures";

const TOKEN = "t0k3n-abcdefghijklmnop";
const settings = { baseUrl: "http://127.0.0.1:17280/", token: TOKEN };

interface Call { method: string; url: string; headers: Record<string, string>; body?: unknown }
type Handler = (call: Call) => { status?: number; body?: unknown; raw?: string; headers?: Record<string, string> };

function fakeBridge(handler: Handler) {
  const calls: Call[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call: Call = {
      method: init?.method ?? "GET",
      url: String(input),
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    };
    calls.push(call);
    if (init?.signal?.aborted) throw Object.assign(new Error("aborted"), { name: "AbortError" });
    const r = handler(call);
    const text = r.raw ?? (r.body === undefined ? "" : JSON.stringify(r.body));
    return new Response(text, { status: r.status ?? 200, headers: r.headers });
  }) as typeof fetch;
  const deps: SidecarDeps = { fetch: fetchImpl, sleep: async () => undefined };
  return { calls, deps };
}

const done = (games: number, extra: Record<string, unknown> = {}) => ({
  jobId: "job1", status: "done", progress: { gamesCompleted: games, gamesTotal: games },
  result: {
    engine: "forge", engineVersion: "2.0.07", aiProfile: "Default", seed: 42, games,
    wins: 6, losses: 3, draws: 1, timeouts: 0, unsupportedCards: [], aiPoorCards: [], durationMs: 5, ...extra,
  },
});

function standardBridge(statuses: unknown[]) {
  let i = 0;
  return fakeBridge(({ method, url }) => {
    if (url.endsWith("/v1/capabilities")) return { body: capabilities() };
    if (method === "POST" && url.endsWith("/v1/matchups")) return { status: 202, body: { jobId: "job1" } };
    if (method === "GET" && url.endsWith("/v1/jobs/job1")) return { body: statuses[Math.min(i++, statuses.length - 1)] };
    if (method === "DELETE") return { status: 204 };
    return { status: 404, body: { error: { code: "not_found", message: "nope" } } };
  });
}

describe("loopback URL policy", () => {
  it("accepts loopback hosts only", () => {
    expect(normalizeLoopbackBaseUrl("http://127.0.0.1:17280/")).toBe("http://127.0.0.1:17280");
    expect(normalizeLoopbackBaseUrl("http://localhost:1")).toBe("http://localhost:1");
    expect(normalizeLoopbackBaseUrl("http://[::1]:17280")).toBe("http://[::1]:17280");
    for (const url of [
      "http://192.168.1.5:17280", "http://example.com", "http://127.0.0.1.evil.com", "file:///etc/passwd",
      "http://user:pw@127.0.0.1", "http://127.0.0.1/?x=1", "not a url",
    ]) expect(() => normalizeLoopbackBaseUrl(url)).toThrow(EngineConfigError);
  });

  it("refuses a missing or malformed token", () => {
    expect(() => new SidecarEngine("forge", { ...settings, token: "" })).toThrow(EngineConfigError);
    expect(() => new SidecarEngine("forge", { ...settings, token: "short" })).toThrow(EngineConfigError);
    expect(() => new SidecarEngine("forge", { ...settings, token: "has a space in it 12345" })).toThrow(EngineConfigError);
  });
});

describe("SidecarEngine", () => {
  it("sends the bearer token and caches capabilities", async () => {
    const { calls, deps } = standardBridge([]);
    const engine = new SidecarEngine("forge", settings, deps);
    await engine.capabilities();
    await engine.capabilities();
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("http://127.0.0.1:17280/v1/capabilities");
    expect(calls[0].headers.Authorization).toBe(`Bearer ${TOKEN}`);
  });

  it("rejects a bridge that reports a different engine", async () => {
    const { deps } = fakeBridge(() => ({ body: capabilities({ engine: "xmage" }) }));
    await expect(new SidecarEngine("forge", settings, deps).capabilities()).rejects.toThrow(EngineProtocolError);
  });

  it("checks decks against the requested oracle ids", async () => {
    const d = deck("A", ["a1"], ["s1"]);
    const { calls, deps } = fakeBridge(({ url }) =>
      url.endsWith("/v1/capabilities")
        ? { body: capabilities() }
        : { body: { cards: [{ oracleId: "a1", supported: true, aiPlayable: "yes" }, { oracleId: "s1", supported: true, aiPlayable: "poor" }] } },
    );
    const result = await new SidecarEngine("forge", settings, deps).checkDeck(d);
    expect(result.map((r) => r.aiPlayable)).toEqual(["yes", "poor"]);
    expect(calls[1].body).toEqual({ deck: d });
  });

  it("polls to completion, reports progress and recomputes the win rate", async () => {
    const running = (n: number) => ({ jobId: "job1", status: "running", progress: { gamesCompleted: n, gamesTotal: 10 } });
    const { calls, deps } = standardBridge([running(0), running(4), done(10, { winRate: 0.99 })]);
    const progress: number[] = [];
    const run = await new SidecarEngine("forge", settings, deps).runMatchup(matchup(), { onProgress: (p) => progress.push(p.gamesCompleted) });
    expect(progress).toEqual([0, 4]);
    expect(run.winRate).toBeCloseTo(6 / 9, 12);
    expect(run.ci95).not.toBeNull();
    expect(calls.filter((c) => c.method === "POST")[0].body).toEqual(matchup());
  });

  it("backs off between polls up to the cap", async () => {
    const running = { jobId: "job1", status: "running", progress: { gamesCompleted: 0, gamesTotal: 10 } };
    const bridge = standardBridge([running, running, running, running, running, running, running, running, done(10)]);
    const delays: number[] = [];
    const engine = new SidecarEngine("forge", settings, { ...bridge.deps, sleep: async (ms) => { delays.push(ms); } });
    await engine.runMatchup(matchup());
    expect(delays).toEqual([250, 375, 563, 845, 1268, 1902, 2000, 2000]);
  });

  it("rejects results that do not match the request", async () => {
    for (const extra of [{ seed: 7 }, { engine: "xmage" }]) {
      const { deps } = standardBridge([done(10, extra)]);
      await expect(new SidecarEngine("forge", settings, deps).runMatchup(matchup())).rejects.toThrow(EngineProtocolError);
    }
    const { deps } = standardBridge([{ jobId: "job1", status: "running", progress: { gamesCompleted: 0, gamesTotal: 5 } }]);
    await expect(new SidecarEngine("forge", settings, deps).runMatchup(matchup())).rejects.toThrow(EngineProtocolError);
    const back = standardBridge([
      { jobId: "job1", status: "running", progress: { gamesCompleted: 5, gamesTotal: 10 } },
      { jobId: "job1", status: "running", progress: { gamesCompleted: 2, gamesTotal: 10 } },
    ]);
    await expect(new SidecarEngine("forge", settings, back.deps).runMatchup(matchup())).rejects.toThrow(/backwards/);
  });

  it("surfaces failed jobs and HTTP errors", async () => {
    const failed = standardBridge([{ jobId: "job1", status: "failed", progress: { gamesCompleted: 1, gamesTotal: 10 }, error: { code: "internal", message: "AI crashed" } }]);
    await expect(new SidecarEngine("forge", settings, failed.deps).runMatchup(matchup())).rejects.toMatchObject({ code: "internal", message: "AI crashed" });

    const busy = fakeBridge(({ url }) =>
      url.endsWith("/v1/capabilities") ? { body: capabilities() } : { status: 429, body: { error: { code: "busy", message: "one at a time" } } },
    );
    const err = await new SidecarEngine("forge", settings, busy.deps).runMatchup(matchup()).catch((e) => e);
    expect(err).toBeInstanceOf(EngineHttpError);
    expect(err).toMatchObject({ status: 429, code: "busy" });

    const garbage = fakeBridge(() => ({ status: 500, raw: "<html>" }));
    await expect(new SidecarEngine("forge", settings, garbage.deps).capabilities()).rejects.toMatchObject({ status: 500, code: "http" });

    const unreachable = new SidecarEngine("forge", settings, { fetch: (async () => { throw new TypeError("Failed to fetch"); }) as typeof fetch });
    await expect(unreachable.capabilities()).rejects.toThrow(/not reachable/);
  });

  it("rejects requests over the bridge limits before sending", async () => {
    const { calls, deps } = standardBridge([]);
    await expect(new SidecarEngine("forge", settings, deps).runMatchup(matchup({ games: 1001 }))).rejects.toThrow(EngineProtocolError);
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });

  it("refuses oversized and non-JSON responses", async () => {
    const big = fakeBridge(() => ({ raw: "x".repeat(16 * 1024 * 1024 + 1) }));
    await expect(new SidecarEngine("forge", settings, big.deps).capabilities()).rejects.toThrow(/16 MiB/);
    const declared = fakeBridge(() => ({ raw: "{}", headers: { "content-length": String(20 * 1024 * 1024) } }));
    await expect(new SidecarEngine("forge", settings, declared.deps).capabilities()).rejects.toThrow(/16 MiB/);
    const notJson = fakeBridge(() => ({ raw: "hello" }));
    await expect(new SidecarEngine("forge", settings, notJson.deps).capabilities()).rejects.toThrow(EngineProtocolError);
  });

  it("cancels the remote job when the caller aborts", async () => {
    const running = { jobId: "job1", status: "running", progress: { gamesCompleted: 0, gamesTotal: 10 } };
    const bridge = standardBridge([running]);
    const controller = new AbortController();
    const engine = new SidecarEngine("forge", settings, {
      ...bridge.deps,
      sleep: async () => { controller.abort(); throw Object.assign(new Error("aborted"), { name: "AbortError" }); },
    });
    await expect(engine.runMatchup(matchup(), { signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    expect(bridge.calls.some((c) => c.method === "DELETE" && c.url.endsWith("/v1/jobs/job1"))).toBe(true);
  });

  it("does not call the bridge when already aborted", async () => {
    const { calls, deps } = standardBridge([]);
    const controller = new AbortController();
    controller.abort();
    await expect(new SidecarEngine("forge", settings, deps).capabilities(controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(calls).toHaveLength(0);
  });

  it("times out a stalled request", async () => {
    const stall = (async (_i: RequestInfo | URL, init?: RequestInit) =>
      new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))))) as typeof fetch;
    const engine = new SidecarEngine("forge", settings, { fetch: stall, requestTimeoutMs: 20 });
    await expect(engine.capabilities()).rejects.toThrow(/did not answer/);
  });
});

describe("makeEngine", () => {
  it("is off by default and builds sidecars for forge and xmage", () => {
    expect(makeEngine(DEFAULT_ENGINE_SETTINGS)).toBeNull();
    expect(makeEngine({ engineId: "forge", ...settings })?.id).toBe("forge");
    expect(makeEngine({ engineId: "xmage", ...settings })?.id).toBe("xmage");
  });
});
