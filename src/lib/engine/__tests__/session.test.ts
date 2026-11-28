import { describe, it, expect } from "vitest";
import { EngineProtocolError, parseSession } from "../protocol";
import { EngineConfigError, EngineHttpError, fetchEngineSession } from "../sidecarClient";

const TOKEN = "abcdefghijklmnopqrstuvwxyz012345";
const ok = { protocol: 1, engine: "forge", state: "ready", message: "Forge ready.", token: TOKEN };

function fakeFetch(status: number, body: unknown, seen: string[] = []) {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    seen.push(`${init?.method} ${String(input)} auth=${String((init?.headers as Record<string, string>)?.Authorization)}`);
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  }) as typeof fetch;
}

describe("parseSession", () => {
  it("accepts a ready session", () => {
    expect(parseSession(ok)).toEqual({ engine: "forge", state: "ready", message: "Forge ready.", token: TOKEN });
  });
  it("rejects short or odd tokens, unknown states and wrong protocol", () => {
    expect(() => parseSession({ ...ok, token: "short" })).toThrow(EngineProtocolError);
    expect(() => parseSession({ ...ok, token: `${TOKEN} x` })).toThrow(EngineProtocolError);
    expect(() => parseSession({ ...ok, state: "warming" })).toThrow(EngineProtocolError);
    expect(() => parseSession({ ...ok, protocol: 2 })).toThrow(EngineProtocolError);
  });
});

describe("fetchEngineSession", () => {
  it("GETs /v1/session without a bearer token", async () => {
    const seen: string[] = [];
    const s = await fetchEngineSession("http://127.0.0.1:17280/", { fetch: fakeFetch(200, { ...ok, state: "loading" }, seen) });
    expect(s.state).toBe("loading");
    expect(seen).toEqual(["GET http://127.0.0.1:17280/v1/session auth=undefined"]);
  });
  it("refuses non-loopback hosts before any request", async () => {
    const seen: string[] = [];
    await expect(fetchEngineSession("http://example.com:17280", { fetch: fakeFetch(200, ok, seen) })).rejects.toThrow(EngineConfigError);
    expect(seen).toEqual([]);
  });
  it("maps error bodies and unreachable bridges to EngineHttpError", async () => {
    await expect(
      fetchEngineSession("http://127.0.0.1:17280", { fetch: fakeFetch(403, { error: { code: "forbidden_origin", message: "no" } }) }),
    ).rejects.toMatchObject({ status: 403, code: "forbidden_origin" });
    const down = (async () => { throw new TypeError("connection refused"); }) as typeof fetch;
    await expect(fetchEngineSession("http://127.0.0.1:17280", { fetch: down })).rejects.toBeInstanceOf(EngineHttpError);
  });
  it("rejects malformed bodies", async () => {
    await expect(fetchEngineSession("http://127.0.0.1:17280", { fetch: fakeFetch(200, "not json") })).rejects.toThrow(EngineProtocolError);
  });
});
