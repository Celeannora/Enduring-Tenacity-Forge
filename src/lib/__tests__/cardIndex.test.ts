// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { loadCardIndex } from "../../../scripts/cardIndex";
import { exportGeneratedDeck, parseSeed } from "../../../scripts/generate";
import { forDeckExport, printingSupport } from "../cardPrinting";
import type { GenerateResult } from "../generator/types";
import { validateDeck, type DeckEntry } from "../legality";

const dir = mkdtempSync(join(tmpdir(), "etf-card-index-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let n = 0;
function file(...rows: unknown[]) {
  const path = join(dir, ++n + ".jsonl");
  writeFileSync(path, rows.map(row => typeof row === "string" ? row : JSON.stringify(row)).join("\n"));
  return path;
}
const date = "2026-12-28";
const row = {
  name: "First", oracle_id: "first", id: "printed", lang: "en", layout: "normal", cmc: 2,
  type_line: "Creature", color_identity: ["U"], games: ["arena"], arena_id: 42,
  set: "spm", collector_number: "33", released_at: "2025-09-26", legalities: { standard: "legal" },
};
const basic = { ...row, id: "land", oracle_id: "island", name: "Island", type_line: "Basic Land — Island" };

describe("streaming card index", () => {
  it.each(["alchemy", "explorer", "pioneer", "modern", "historic", "timeless", "legacy", "vintage", "pauper"])(
    "selects %s legality rather than Standard", async format => {
      const path = file(row, { ...row, name: "Foreign", oracle_id: "second", id: "two", legalities: { [format]: "legal" } });
      const index = await loadCardIndex(path, format, "arena", date);
      expect(index.formatPool.map(c => c.name)).toEqual(["Foreign"]);
      expect(() => index.resolve("First")).toThrow(/not legal.*unknown/);
    });

  it("uses the best released printing by identity independent of order; accepts aliases and front faces", async () => {
    const valid = { ...row, name: "Márin // Return", layout: "transform", set: "trk" };
    const alt = { ...valid, set: "om1", id: "digital", printed_name: "Old Title", games: ["mtgo"], arena_id: null };
    const future = { ...valid, id: "future", set: "mdd", released_at: "2027-01-01" };
    for (const rows of [[valid, alt, future], [future, alt, valid]]) {
      const index = await loadCardIndex(file(...rows), "standard", "arena", date);
      expect(index.formatPool).toHaveLength(1);
      expect(index.resolve("Old Title")).toBe(index.resolve("marin"));
      expect(index.resolve("Márin//Return").setCode).toBe("trk");
      expect(index.byName.get("Márin")?.oracleId).toBe("first");
    }
  });

  it("only overlays known identities, never broadens legality and never guesses ambiguous aliases", async () => {
    const a = { ...row, games: ["paper"], arena_id: null };
    const b = { ...row, id: "b", oracle_id: "b", name: "Banned", legalities: { standard: "banned" } };
    const c = { ...row, id: "c", oracle_id: "c", name: "Third" };
    const path = file(a, b, c);
    const overlay = file({ ...row, set: "msh", flavor_name: "Shared" }, { ...c, printed_name: "Shared" },
      { ...b, legalities: row.legalities }, { ...row, id: "d", oracle_id: "d", name: "Unknown" });
    const index = await loadCardIndex(path, "standard", "arena", date, overlay);
    expect(index.resolve("First").setCode).toBe("msh");
    expect(() => index.resolve("Shared")).toThrow(/Ambiguous/);
    expect(() => index.resolve("Unknown")).toThrow(/Unknown card/);
    expect(() => index.resolve("Banned")).toThrow(/banned/);
    expect(index.formatPool).toHaveLength(2);
  });

  it("requires release and Arena support for nonbasics; no speculative set numbers", async () => {
    const path = file(
      { ...row, games: ["paper"] },
      { ...row, id: "a", oracle_id: "a", name: "Unverified", arena_id: undefined },
      { ...row, id: "b", oracle_id: "b", name: "Next", released_at: "2027-01-01" },
      { ...basic, released_at: "2027-01-01" },
      { ...basic, id: "w", oracle_id: "w", name: "Wastes", legalities: { standard: "not_legal" } },
    );
    const index = await loadCardIndex(path, "standard", "arena", date);
    expect(() => index.resolve("First")).toThrow(/no released Arena printing/);
    expect(() => index.resolve("Next")).toThrow(/unreleased/);
    expect(() => index.resolve("Wastes")).toThrow(/not legal/);
    for (const name of ["Island", "Unverified"]) {
      const card = index.resolve(name);
      expect(printingSupport(card, date)).toBe("name-only");
      expect(forDeckExport(card, "arena", date).arenaId).toBeNull();
    }
    const unrestricted = await loadCardIndex(path, "standard", "any", date);
    expect(unrestricted.resolve("First").name).toBe("First");
    expect(() => forDeckExport(unrestricted.resolve("First"), "arena", date)).toThrow(/Arena printing/);
  });

  it("rejects missing and malformed files with a precise diagnostic", async () => {
    await expect(loadCardIndex(join(dir, "missing"), "standard")).rejects.toThrow(/missing/);
    await expect(loadCardIndex(file(""), "standard")).rejects.toThrow(/no eligible/);
    await expect(loadCardIndex(file(row, "", "{"), "standard")).rejects.toThrow(/jsonl:3: invalid JSON/);
    await expect(loadCardIndex(file(row, { ...row, oracle_id: "" }), "standard")).rejects.toThrow(/jsonl:2: .*oracle_id/);
    await expect(loadCardIndex(file(row, { ...row, color_identity: ["Z"] }), "standard")).rejects.toThrow(/jsonl:2: .*color_identity/);
    await expect(loadCardIndex(file(row), "modern")).rejects.toThrow(/no explicit modern/);
    await expect(loadCardIndex(file(row), "constructor")).rejects.toThrow(/Unknown format/);
  });
});

describe("generation CLI contract", () => {
  it("interprets literal card names first and differentiates auto, minimum, exact, and locked quantities", async () => {
    const path = file(row, { ...row, id: "number", oracle_id: "number", name: "1996 World Champion" });
    const index = await loadCardIndex(path, "standard", "arena", date);
    expect(parseSeed("1996 World Champion", index)).toMatchObject({ quantityMode: "auto", quantity: 1 });
    expect(parseSeed("1 First", index)).toMatchObject({ quantityMode: "exact", quantity: 1 });
    expect(parseSeed("2+ First", index)).toMatchObject({ quantityMode: "minimum", quantity: 2 });
    expect(parseSeed("First", index, "seed")).toMatchObject({ quantityLocked: true, quantity: 1 });
    expect(() => parseSeed("2+ First", index, "seed")).toThrow(/Minimum/);
    expect(() => parseSeed("5 First", index)).toThrow(/1 to 4/);
    expect(() => parseSeed("0 First", index)).toThrow(/1 to 4/);
  });

  it("requires passing validation and checks actual exported identities and counts", async () => {
    const index = await loadCardIndex(file(row, basic), "standard", "arena", date);
    const entries: DeckEntry[] = [
      { card: index.resolve("First"), board: "main", quantity: 4 },
      { card: index.resolve("Island"), board: "main", quantity: 56 },
    ];
    const validation = validateDeck(entries, "standard");
    const result = { entries, validation } as GenerateResult;
    const emit = () => exportGeneratedDeck(result, index, "Test");
    expect(emit()).toContain("4 First (SPM) 33");
    result.validation = undefined;
    expect(emit).toThrow(/no passing validation/);
    result.validation = { ...validation, legal: false, violations: [{ rule: "LOCKED_QUANTITY", message: "mismatch" }] };
    expect(emit).toThrow(/LOCKED_QUANTITY/);
    result.validation = validation;
    entries[0].quantity++;
    expect(emit).toThrow(/invalid deck export/);
    entries[0].card = { ...entries[0].card, oracleId: "synthetic" };
    expect(emit).toThrow(/identity/);
  });
});
