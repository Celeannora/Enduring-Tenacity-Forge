import { describe, it, expect } from "vitest";
import { exportForgeDck, exportXMageDck, parseForgeDck, parseXMageDck } from "../dck";
import { toEngineCardRef } from "../identity";
import type { EngineDeck } from "../types";
import { card, faces } from "./fixtures";

const bolt = toEngineCardRef(card({ name: "Lightning Bolt", oracleId: "bolt", setCode: "m10", collectorNumber: "146" }));
const fireIce = toEngineCardRef(card({ name: "Fire // Ice", layout: "split", cardFacesJson: faces("Fire", "Ice"), oracleId: "fi", setCode: "med", collectorNumber: "" }));
const duress = toEngineCardRef(card({ name: "Duress", oracleId: "duress", setCode: "m19", collectorNumber: "94" }));

const sample: EngineDeck = {
  name: "Izzet Test",
  main: [{ quantity: 4, card: bolt }, { quantity: 2, card: fireIce }],
  side: [{ quantity: 2, card: duress }],
};

// Line regex copied from XMage DckDeckImporter.
const XMAGE_IMPORTER = /(SB:)?\s*(\d*)\s*\[([^\]:]+):([^\]:]+)\]\s*(.*)\s*$/;

describe("Forge .dck", () => {
  it("writes the DeckSerializer layout", () => {
    expect(exportForgeDck(sample)).toBe(
      "[metadata]\nName=Izzet Test\n[Main]\n4 Lightning Bolt|M10\n2 Fire // Ice\n[Sideboard]\n2 Duress|M19\n",
    );
  });

  it("omits an empty sideboard and round-trips", () => {
    const text = exportForgeDck({ ...sample, side: [] });
    expect(text).not.toContain("[Sideboard]");
    expect(parseForgeDck(exportForgeDck(sample))).toEqual({
      name: "Izzet Test",
      cards: [
        { quantity: 4, name: "Lightning Bolt", set: "M10", number: "", sideboard: false },
        { quantity: 2, name: "Fire // Ice", set: "", number: "", sideboard: false },
        { quantity: 2, name: "Duress", set: "M19", number: "", sideboard: true },
      ],
    });
  });

  it("sanitizes names that would break the line format", () => {
    const evil: EngineDeck = {
      name: "Bad\n[Main]\n99 Black Lotus",
      main: [{ quantity: 1, card: { ...bolt, forgeName: "Bolt|XXX\n1 Black Lotus", forgeEdition: "M 1|0" } }],
      side: [],
    };
    const text = exportForgeDck(evil);
    const parsed = parseForgeDck(text);
    expect(text.split("\n").filter((l) => l.startsWith("[")).length).toBe(2);
    expect(parsed.cards).toEqual([{ quantity: 1, name: "BoltXXX 1 Black Lotus", set: "M10", number: "", sideboard: false }]);
  });
});

describe("XMage .dck", () => {
  it("writes NAME, [SET:NUM] lines and SB: lines, with an [UNK:0] fallback", () => {
    const text = exportXMageDck(sample);
    expect(text).toBe("NAME:Izzet Test\n4 [M10:146] Lightning Bolt\n2 [UNK:0] Fire // Ice\nSB: 2 [M19:94] Duress\n");
    for (const line of text.trim().split("\n").slice(1)) expect(XMAGE_IMPORTER.test(line)).toBe(true);
  });

  it("round-trips", () => {
    expect(parseXMageDck(exportXMageDck(sample))).toEqual({
      name: "Izzet Test",
      cards: [
        { quantity: 4, name: "Lightning Bolt", set: "M10", number: "146", sideboard: false },
        { quantity: 2, name: "Fire // Ice", set: "UNK", number: "0", sideboard: false },
        { quantity: 2, name: "Duress", set: "M19", number: "94", sideboard: true },
      ],
    });
  });

  it("strips brackets and newlines from names and printing fields", () => {
    const text = exportXMageDck({
      name: "x\nSB: 4 [M10:1] Bolt",
      main: [{ quantity: 1, card: { ...bolt, forgeName: "A]b[c\nSB: 9", xmageSet: "M:1]0", xmageNumber: "1:4]6" } }],
      side: [],
    });
    const lines = text.trim().split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[1]).toBe("1 [M10:146] Abc SB: 9");
  });

  it("parses a missing quantity as 1 and ignores comments", () => {
    expect(parseXMageDck("# hi\n[M10:146] Lightning Bolt\n").cards).toEqual([
      { quantity: 1, name: "Lightning Bolt", set: "M10", number: "146", sideboard: false },
    ]);
  });
});
