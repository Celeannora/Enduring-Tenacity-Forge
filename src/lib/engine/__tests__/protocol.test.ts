import { describe, it, expect } from "vitest";
import {
  EngineProtocolError,
  parseCapabilities,
  parseDeckCheck,
  parseErrorBody,
  parseJobAccepted,
  parseJobStatus,
  parseRunWire,
  validateDeck,
  validateMatchupRequest,
} from "../protocol";
import { capabilities, deck, matchup } from "./fixtures";

const run = {
  engine: "forge", engineVersion: "2.0.07", aiProfile: "Default", seed: 42,
  games: 10, wins: 5, losses: 3, draws: 1, timeouts: 1,
  unsupportedCards: [], aiPoorCards: [], durationMs: 12,
};

const bad = (fn: () => unknown) => expect(fn).toThrow(EngineProtocolError);

describe("engine protocol validation", () => {
  it("accepts valid capabilities and rejects malformed ones", () => {
    expect(parseCapabilities(capabilities())).toEqual(capabilities());
    const { engineCommit: _omit, ...noCommit } = capabilities();
    void _omit;
    expect(parseCapabilities(noCommit).engineCommit).toBe("");
    for (const broken of [
      null, [], "x",
      { ...capabilities(), protocol: 2 },
      { ...capabilities(), engine: "mtga" },
      { ...capabilities(), engineVersion: "" },
      { ...capabilities(), aiProfiles: "Default" },
      { ...capabilities(), aiProfiles: Array(33).fill("a") },
      { ...capabilities(), features: { deckCheck: "yes", matchups: true, lineVerify: false } },
      { ...capabilities(), limits: { maxGamesPerJob: 0, maxConcurrentJobs: 1 } },
      { ...capabilities(), limits: { maxGamesPerJob: 1.5, maxConcurrentJobs: 1 } },
    ]) bad(() => parseCapabilities(broken));
  });

  it("requires deck-check answers to cover exactly the requested cards", () => {
    const body = { cards: [{ oracleId: "a", supported: true, aiPlayable: "yes" }, { oracleId: "b", supported: false, aiPlayable: "unknown", reason: "no script" }] };
    expect(parseDeckCheck(body, new Set(["a", "b"]))).toHaveLength(2);
    bad(() => parseDeckCheck(body, new Set(["a"])));
    bad(() => parseDeckCheck(body, new Set(["a", "b", "c"])));
    bad(() => parseDeckCheck({ cards: [body.cards[0], body.cards[0]] }));
    bad(() => parseDeckCheck({ cards: [{ ...body.cards[0], aiPlayable: "great" }] }));
    bad(() => parseDeckCheck({ cards: Array(501).fill(body.cards[0]) }));
  });

  it("validates job ids", () => {
    expect(parseJobAccepted({ jobId: "job_1-A" })).toEqual({ jobId: "job_1-A" });
    for (const id of ["", "../etc", "a/b", "a b", "x".repeat(65), 7]) bad(() => parseJobAccepted({ jobId: id }));
  });

  it("checks run counts add up", () => {
    expect(parseRunWire(run)).toEqual(run);
    bad(() => parseRunWire({ ...run, wins: 6 }));
    bad(() => parseRunWire({ ...run, wins: -1, losses: 9 }));
    bad(() => parseRunWire({ ...run, seed: 2 ** 32 }));
    bad(() => parseRunWire({ ...run, unsupportedCards: [""] }));
    bad(() => parseRunWire({ ...run, gameRecords: Array(11).fill({ game: 1, outcome: "win", turns: 5, onPlay: true }) }));
    bad(() => parseRunWire({ ...run, gameRecords: [{ game: 11, outcome: "win", turns: 5, onPlay: true }] }));
    expect(parseRunWire({ ...run, gameRecords: [{ game: 1, outcome: "draw", turns: 9, onPlay: false }] }).gameRecords).toHaveLength(1);
  });

  it("enforces status/result/error consistency", () => {
    const progress = { gamesCompleted: 10, gamesTotal: 10 };
    expect(parseJobStatus({ jobId: "j", status: "done", progress, result: run }, "j").result).toEqual(run);
    expect(parseJobStatus({ jobId: "j", status: "failed", progress, error: { code: "internal", message: "boom" } }).error?.code).toBe("internal");
    bad(() => parseJobStatus({ jobId: "j", status: "done", progress }));
    bad(() => parseJobStatus({ jobId: "j", status: "running", progress, result: run }));
    bad(() => parseJobStatus({ jobId: "j", status: "failed", progress }));
    bad(() => parseJobStatus({ jobId: "j", status: "running", progress, error: { code: "internal" } }));
    bad(() => parseJobStatus({ jobId: "j", status: "paused", progress }));
    bad(() => parseJobStatus({ jobId: "k", status: "queued", progress }, "j"));
    bad(() => parseJobStatus({ jobId: "j", status: "running", progress: { gamesCompleted: 11, gamesTotal: 10 } }));
  });

  it("parses error bodies leniently", () => {
    expect(parseErrorBody({ error: { code: "busy", message: "one job at a time" } })).toEqual({ code: "busy", message: "one job at a time" });
    expect(parseErrorBody({ error: { code: "teapot" } })).toBeNull();
    expect(parseErrorBody("nope")).toBeNull();
  });

  it("validates outgoing requests", () => {
    expect(() => validateMatchupRequest(matchup())).not.toThrow();
    bad(() => validateMatchupRequest(matchup({ games: 0 })));
    bad(() => validateMatchupRequest(matchup({ games: 11 }), 10));
    bad(() => validateMatchupRequest(matchup({ seed: -1 })));
    bad(() => validateMatchupRequest(matchup({ aiProfile: "" })));
    bad(() => validateMatchupRequest(matchup({ perGameTimeoutSec: 5 })));
    bad(() => validateMatchupRequest({ ...matchup(), bestOf: 3 as 1 }));
    bad(() => validateDeck({ ...deck("A", []), main: [] }));
    const d = deck("A", ["a"]);
    bad(() => validateDeck({ ...d, main: [{ ...d.main[0], quantity: 100 }] }));
    bad(() => validateDeck({ ...d, main: Array(251).fill(d.main[0]) }));
  });
});
