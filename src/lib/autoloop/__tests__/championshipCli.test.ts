import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseArgs, runChampionshipCli } from "../../../../scripts/championship";
import { finalizeRun, SidecarEngine } from "../../engine";
import * as candidates from "../candidates";

describe("championship arguments", () => {
  it("distinguishes one literal uint32 seed from a seed count or CSV", () => {
    const parse = (...args: string[]) => parseArgs(["-d", "a", ...args]).seeds;
    expect(parse("--seed", "0")).toEqual([0]);
    expect(parse("--seed", "4294967295")).toEqual([4294967295]);
    expect(parse("--seeds", "2")).toHaveLength(2);
    expect(parse("--seeds", "4,5")).toEqual([4, 5]);
  });

  it.each([
    { args: ["--optimize", "--anchor", "ref"], error: /exactly one --deck/ },
    { args: ["--deck", "a", "-d", "b", "--optimize"], error: /exactly one --deck/ },
    { args: ["--anchor", "ref"], error: /at least one --deck/ },
    { args: ["--deck", "--anchor", "ref"], error: /Missing value/ },
    { args: ["--deck", "a", "--optimise"], error: /Unknown option/ },
    { args: ["--deck", "a", "--games", "0"], error: /positive integer/ },
    { args: ["--deck", "a", "--seed", "4294967296"], error: /32-bit/ },
    { args: ["--deck", "a", "--seed", "1,2"], error: /one literal/ },
    { args: ["--deck", "a", "--seed", "1", "--seeds", "2"], error: /only one seed option/ },
    { args: ["--deck", "a", "--seeds", "2,2"], error: /distinct/ },
    { args: ["--deck", "a", "--seeds", "1,bad"], error: /32-bit/ },
    { args: ["--deck", "a", "--holdout-games", "1"], error: /require --optimize/ },
  ])("rejects ambiguous or invalid input: $args", ({ args, error }) => {
    expect(() => parseArgs(args)).toThrow(error);
  });
});

describe("championship CLI", () => {
  let dir: string;
  const file = (name: string) => join(dir, name);
  const reference = "Name Reference\nDeck\n60 Forest\nSideboard\n1 Forest\n";

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "championship-"));
    vi.stubEnv("ETF_CARDS_JSONL", undefined);
    vi.stubEnv("ETF_ENGINE_TOKEN", "simulated-local-engine");
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    writeFileSync(file("ref"), reference);
    writeFileSync(file("candidate"), "Name Candidate\nDeck\n60 Swamp\n");
    writeFileSync(file("cards"), ["Swamp", "Island", "Forest"].map((name, i) => JSON.stringify({
      name, id: name, oracle_id: name, type_line: `Basic Land — ${name}`, lang: "en",
      layout: "normal", cmc: 0, color_identity: [], set_name: "Foundations",
      oracle_text: "", legalities: { standard: "legal" }, set: "fdn", collector_number: String(i + 1),
      games: ["arena", "paper"], arena_id: i + 1, released_at: "2024-11-15",
    })).join("\n"));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  it("rejects missing and malformed Oracle data and conflicting files before simulation", async () => {
    const args = ["--deck", file("candidate"), "--anchor", file("ref"), "--optimize"];
    const run = (...extra: string[]) => runChampionshipCli([...args, ...extra]);
    await expect(run()).rejects.toThrow(/requires --cards-jsonl/);
    await expect(run("--cards-jsonl", file("absent"))).rejects.toThrow(/absent/);
    writeFileSync(file("broken"), "{");
    await expect(run("--cards-jsonl", file("broken"))).rejects.toThrow(/broken:1: invalid JSON/);
    await expect(run("--cards-jsonl", file("cards"), "--export", file("ref"))).rejects.toThrow(/conflicts/);
    await expect(run("--cards-jsonl", file("cards"), "--anchor", file("candidate"))).rejects.toThrow(/Duplicate/);
    writeFileSync(file("candidate"), "Deck\n60 Unknown\n");
    await expect(run("--cards-jsonl", file("cards"))).rejects.toThrow(/Unknown/);
    writeFileSync(file("candidate"), "Deck\n59 Swamp\n");
    await expect(run("--cards-jsonl", file("cards"))).rejects.toThrow(/Mainboard has 59/);
    expect(readFileSync(file("ref"), "utf8")).toBe(reference);
  });

  // Simulate only the external engine and the proposed swap. The CLI, search,
  // challenge, reference runs, JSON writer and Arena export are production code.
  it.each([
    { anchorFirst: true, status: "rejected", games: 300 },
    { anchorFirst: false, status: "promoted", games: 300 },
    { anchorFirst: true, status: "inconclusive", games: 10 },
  ])("uses the candidate, not the anchor, and exports the $status outcome", async ({ anchorFirst, status, games }) => {
    const build = vi.spyOn(candidates, "buildCandidates").mockImplementation(async ({ cardPool }) => [{
      label: "Try Island",
      changes: [
        { oracleId: "Swamp", name: "Swamp", delta: -1 },
        { oracleId: "Island", name: "Island", delta: 1, card: cardPool!.find((card) => card.name === "Island")! },
      ],
    }]);
    vi.spyOn(SidecarEngine.prototype, "checkDeck").mockResolvedValue([]);
    const simulate = vi.spyOn(SidecarEngine.prototype, "runMatchup").mockImplementation(async (req) => {
      const variant = req.deck.main.some((e) => e.card.name === "Island");
      const strong = variant && (req.games === 8 || status !== "rejected");
      const wins = Math.round(req.games * (strong ? 0.9 : 0.5));
      return finalizeRun({
        engine: "forge", engineVersion: "test", aiProfile: req.aiProfile, seed: req.seed, games: req.games,
        wins, losses: req.games - wins, draws: 0, timeouts: 0, unsupportedCards: [], aiPoorCards: [], durationMs: 1,
      });
    });
    const anchor = ["--anchor", file("ref")];
    const deck = ["--deck", file("candidate")];
    await runChampionshipCli([
      ...(anchorFirst ? [...anchor, ...deck] : [...deck, ...anchor]),
      "--optimize", "--cards-jsonl", file("cards"), "--rounds", "1", "--opponents", "1", "--seed", "19",
      "--holdout-seeds", "42,99", "--holdout-games", String(games), "--out", file("json"), "--export", file("winner"),
    ]);
    expect(build.mock.calls[0][0].main[0].card.name).toBe("Swamp");
    const report = JSON.parse(readFileSync(file("json"), "utf8"));
    expect(report).toMatchObject({ mode: "bo1", target: { name: "Candidate" }, holdout: { status } });
    expect(report.provisionalPromotions).toHaveLength(1);
    expect(report.promotions).toHaveLength(status === "promoted" ? 1 : 0);
    const { confirm, screen, holdout, holdoutVariant } = report.seedPlan;
    expect(confirm).toEqual([19]);
    expect(holdout).toEqual([42, 99]);
    const seeds = [...confirm, ...screen, ...holdout, ...holdoutVariant];
    expect(new Set(seeds).size).toBe(seeds.length);
    const referenceRuns = simulate.mock.calls.map(([r]) => r).filter((r) => r.deck.name === "Reference");
    expect(referenceRuns.map((r) => r.seed)).toEqual(status === "promoted" ? holdoutVariant : holdout);
    expect(referenceRuns.map((r) => r.games)).toEqual([games, games]);
    expect(report.references[0].name).toBe("Reference");
    const winner = readFileSync(file("winner"), "utf8");
    expect(winner).toContain("Name Candidate");
    expect(winner).toContain(status === "promoted" ? "59 Swamp" : "60 Swamp");
    expect(winner.includes("1 Island")).toBe(status === "promoted");
    expect(winner).not.toContain("Forest");
    expect(readFileSync(file("ref"), "utf8")).toBe(reference);
  });
});
