// @vitest-environment node
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { execPath } from "node:process";
import { describe, expect, it } from "vitest";
import { generationBenchmark } from "../../../scripts/benchmark-generation";
import { loadCardIndex } from "../../../scripts/cardIndex";
import { withGenerationFixture } from "../../../scripts/fixtures/generation";
import { MACRO_LABELS } from "../archetypeVocab";
import { parseDecklistText } from "../deckParser";
import { validateDeck } from "../legality";

describe("offline generation benchmark", () => {
  it("replays every guided and matched no-seed build with legal round-trips", async () => {
    const report = await generationBenchmark();
    expect(report.cases.filter(row => !row.ok)).toEqual([]);
    expect(report.failed).toBe(0);
    expect(report.synthetic).toBe(true);
    expect(report.attempted).toBe(18);
    expect(new Set(report.cases.map(row => row.archetype))).toEqual(new Set(MACRO_LABELS));
    const successes = report.cases.filter(row => row.ok);
    const guided = successes.filter(row => row.mode === "guided");
    expect(guided).toHaveLength(9);
    for (const row of guided) {
      expect(row.mainCount).toBe(60);
      expect(row.focusCopies).toHaveLength(row.names.length);
      expect(row.focusCopies.every(qty => qty >= 1 && qty <= 4)).toBe(true);
      expect(successes.find(other => other.id === row.id && other.mode === "no-seed")).toMatchObject({
        archetype: row.archetype, colors: row.colors, names: [], focusCopies: [], mainCount: 60,
      });
    }
    expect(guided.some(row => row.focusCopies.some(qty => qty > 1))).toBe(true);
    expect(await generationBenchmark()).toEqual(report);
  }, 30_000);

  it("selects the eligible printing and keeps the requested format separate from the platform", async () => {
    await withGenerationFixture(async path => {
      const standard = await loadCardIndex(path, "standard", "arena");
      expect(standard.resolve("Scout R1").setCode).toBe("tst");
      expect(standard.resolve("Trial Mage").name).toBe("Trial Mage // Trial Reflection");
      expect(standard.formatPool.filter(c => c.name === "Scout R1")).toHaveLength(1);
      expect(() => standard.resolve("Past Spark")).toThrow();
      expect(() => standard.resolve("Paper Spark")).toThrow();
      expect((await loadCardIndex(path, "modern", "any")).resolve("Paper Spark").name).toBe("Paper Spark");
    });
  });

  it("runs the production CLI with exact and minimum counts, preserving output on a rejected lock", async () => {
    await withGenerationFixture(async path => {
      const out = path + ".txt";
      const cli = (...args: string[]) => spawnSync(execPath, [
        "--import", "tsx", "scripts/generate.ts", "--cards-jsonl", path, "--format", "modern",
        "--colors", "R", "--no-combos", "--out", out, ...args,
      ], { encoding: "utf8", timeout: 25_000 });
      const valid = cli("--seed", "1 Past Spark", "--seed", "2+ Scout R1");
      expect(valid.status, valid.stderr).toBe(0);
      const before = await readFile(out, "utf8");
      const parsed = parseDecklistText(before);
      expect(parsed.unmatched).toEqual([]);
      expect(parsed.sideboard).toEqual([]);
      const modern = await loadCardIndex(path, "modern", "any");
      const entries = parsed.mainboard.map(({ cardName, quantity, board }) => ({
        card: modern.resolve(cardName), quantity, board,
      }));
      expect(validateDeck(entries, "modern")).toMatchObject({ legal: true, mainCount: 60 });
      expect(validateDeck(entries, "standard").legal).toBe(false);
      expect(entries.find(entry => entry.card.name === "Past Spark")?.quantity).toBe(1);
      expect(entries.find(entry => entry.card.name === "Scout R1")?.quantity).toBeGreaterThanOrEqual(2);
      const rejected = cli("--seed-mode", "seed", "--seed", "Scout G1");
      expect(rejected.status).toBe(1);
      expect(rejected.stderr).toMatch(/Scout G1|color/i);
      expect(rejected.stdout).toBe("");
      expect(await readFile(out, "utf8")).toBe(before);
    });
  }, 60_000);
});
