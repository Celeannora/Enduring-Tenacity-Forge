import { describe, it, expect } from "vitest";
import {
  FORGE_EDITION_OVERRIDES,
  forgeCardName,
  forgeEditionCode,
  forgeScriptPath,
  forgeScriptSlug,
  toEngineCardRef,
  toEngineDeck,
  xmageSetCode,
} from "../identity";
import { card, faces } from "./fixtures";

// Every path below was checked against Card-Forge/forge@4f2d737 forge-gui/res/cardsfolder.
describe("engine identity crosswalk", () => {
  it("names split cards by their full name and slugs every face", () => {
    const c = card({ name: "Fire // Ice", layout: "split", cardFacesJson: faces("Fire", "Ice") });
    expect(forgeCardName(c)).toBe("Fire // Ice");
    expect(forgeScriptPath(c)).toBe("f/fire_ice.txt");
    const wear = card({ name: "Wear // Tear", layout: "split", cardFacesJson: faces("Wear", "Tear") });
    expect(forgeScriptPath(wear)).toBe("w/wear_tear.txt");
  });

  it("names adventure and transform cards by their front face", () => {
    const giant = card({ name: "Bonecrusher Giant // Stomp", layout: "adventure", cardFacesJson: faces("Bonecrusher Giant", "Stomp") });
    expect(forgeCardName(giant)).toBe("Bonecrusher Giant");
    expect(forgeScriptPath(giant)).toBe("b/bonecrusher_giant_stomp.txt");
    const delver = card({ name: "Delver of Secrets // Insectile Aberration", layout: "transform", cardFacesJson: faces("Delver of Secrets", "Insectile Aberration") });
    expect(forgeCardName(delver)).toBe("Delver of Secrets");
    expect(forgeScriptPath(delver)).toBe("d/delver_of_secrets_insectile_aberration.txt");
  });

  it("falls back to splitting the name when faces are missing or malformed", () => {
    expect(forgeCardName(card({ name: "Fire // Ice", layout: "split", cardFacesJson: "not json" }))).toBe("Fire // Ice");
    expect(forgeCardName(card({ name: "Brazen Borrower // Petty Theft", layout: "adventure" }))).toBe("Brazen Borrower");
  });

  it("slugs apostrophes, punctuation and diacritics like Forge", () => {
    expect(forgeScriptPath(card({ name: "Urza's Saga" }))).toBe("u/urzas_saga.txt");
    expect(forgeScriptSlug("Lim-Dûl the Necromancer")).toBe("lim_dul_the_necromancer");
    expect(forgeScriptSlug("Uro, Titan of Nature's Wrath")).toBe("uro_titan_of_natures_wrath");
    expect(forgeScriptSlug("Urza\u2019s Saga")).toBe("urzas_saga");
    expect(forgeScriptSlug("!!!")).toBe("");
  });

  it("places Alchemy rebalanced cards under rebalanced/", () => {
    const acererak = card({ name: "A-Acererak the Archlich" });
    expect(forgeCardName(acererak)).toBe("A-Acererak the Archlich");
    expect(forgeScriptPath(acererak)).toBe("rebalanced/a-acererak_the_archlich.txt");
    const alrund = card({
      name: "A-Alrund, God of the Cosmos // A-Hakka, Whispering Raven", layout: "modal_dfc",
      cardFacesJson: faces("A-Alrund, God of the Cosmos", "A-Hakka, Whispering Raven"),
    });
    expect(forgeCardName(alrund)).toBe("A-Alrund, God of the Cosmos");
    expect(forgeScriptPath(alrund)).toBe("rebalanced/a-alrund_god_of_the_cosmos_hakka_whispering_raven.txt");
    expect(forgeScriptPath(card({ name: "A Good Day to Die" }))).toBe("a/a_good_day_to_die.txt");
  });

  it("maps Scryfall set codes to Forge editions and XMage sets", () => {
    expect(forgeEditionCode("con")).toBe("CFX");
    expect(forgeEditionCode("M10")).toBe("M10");
    expect(forgeEditionCode("med")).toBe("");
    expect(forgeEditionCode(null)).toBe("");
    expect(xmageSetCode(" con ")).toBe("CON");
    expect(xmageSetCode(undefined)).toBe("");
    for (const [scry, forge] of Object.entries(FORGE_EDITION_OVERRIDES)) {
      expect(scry).toBe(scry.toLowerCase());
      expect(forgeEditionCode(scry)).toBe(forge);
    }
  });

  it("builds a full card ref", () => {
    expect(toEngineCardRef(card({ name: "Lightning Bolt", oracleId: "bolt", setCode: "m10", collectorNumber: " 146 " }))).toEqual({
      oracleId: "bolt", name: "Lightning Bolt", forgeName: "Lightning Bolt", forgeScript: "l/lightning_bolt.txt",
      forgeEdition: "M10", xmageSet: "M10", xmageNumber: "146",
    });
  });

  it("merges printings of one card and drops invalid quantities", () => {
    const a = card({ name: "Lightning Bolt", oracleId: "bolt", id: "p1", setCode: "m10" });
    const b = card({ name: "Lightning Bolt", oracleId: "bolt", id: "p2", setCode: "2xm" });
    const c = card({ name: "Duress", oracleId: "duress" });
    const d = toEngineDeck({
      name: "Burn",
      mainboard: [{ quantity: 2, card: a }, { quantity: 0, card: c }, { quantity: 2, card: b }, { quantity: 1.5, card: c }],
      sideboard: [{ quantity: 3, card: c }],
    });
    expect(d.main).toHaveLength(1);
    expect(d.main[0].quantity).toBe(4);
    expect(d.main[0].card.forgeEdition).toBe("M10");
    expect(d.side).toEqual([{ quantity: 3, card: toEngineCardRef(c) }]);
  });
});

describe("Forge edition map generator", () => {
  it("prefers exact Code matches and reports ambiguity", async () => {
    const { buildForgeEditionMap, parseForgeEditionHeader } = await import("../forgeEditions");
    const files: Record<string, string> = {
      "Conflux.txt": "[metadata]\nCode=CFX\nName=Conflux\nScryfallCode=CON\n[cards]\n1 C Foo @Bar\n",
      "The List.txt": "[metadata]\nCode=PLST\nScryfallCode=PLST\n",
      "Mystery Booster.txt": "[metadata]\nCode=MB1\nScryfallCode=PLST\n",
      "A.txt": "[metadata]\nCode=MPS_GRN\nScryfallCode=MED\n",
      "B.txt": "[metadata]\nCode=MPS_RNA\nScryfallCode=MED\n",
      "Amonkhet.txt": "[metadata]\nCode=AKH\n",
      "Broken.txt": "no metadata here\nCode=XXX\n",
    };
    const headers = Object.entries(files).map(([f, t]) => parseForgeEditionHeader(f, t)).filter((h) => h !== null);
    expect(headers).toHaveLength(6);
    const map = buildForgeEditionMap(headers);
    expect(map.overrides).toEqual({ con: "CFX" });
    expect(map.ambiguous).toEqual({ med: ["MPS_GRN", "MPS_RNA"] });
    expect(map.missingScryfallCode).toEqual(["AKH"]);
  });

  it("matches the committed override table (Card-Forge/forge@4f2d737)", () => {
    expect(Object.keys(FORGE_EDITION_OVERRIDES).sort()).toEqual(["con", "h09", "mps", "nem", "p02", "pdrc", "pvan", "ugin", "v09"]);
    expect(forgeEditionCode("plst")).toBe("PLST");
    expect(forgeEditionCode("prm")).toBe("PRM");
    expect(forgeEditionCode("td0")).toBe("TD0");
  });
});
