/** Deterministic offline composition probes, not a gameplay or promotion test. */
import { deepStrictEqual } from "node:assert";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { parseDecklistText } from "../src/lib/deckParser";
import { deckHash } from "../src/lib/engine/evidence";
import { getGauntletSnapshot } from "../src/lib/engine/gauntletField";
import { toEngineDeck } from "../src/lib/engine/identity";
import { generateDeck } from "../src/lib/generator/generator";
import type { GenerateOptions } from "../src/lib/generator/types";
import { validateGenerationResult } from "../src/lib/generator/validation";
import type { DeckEntry } from "../src/lib/legality";
import { buildMetaProfile } from "../src/lib/meta/metaProfile";
import type { CardRecord, ManaColor } from "../src/lib/types";
import { loadCardIndex, type CardIndex } from "./cardIndex";
import { withGenerationFixture } from "./fixtures/generation";
import { exportGeneratedDeck, parseSeed } from "./generate";

type Probe = {
  id: string;
  archetype: GenerateOptions["archetype"];
  colors: ManaColor[];
  names: string[];
  reference?: string;
};

// Preserve the three original focus requests, including order. A reference is a
// comparison target only; neither it nor the focus cards enter the no-seed request.
const probes: Probe[] = [
  { id: "red", archetype: "Aggro", colors: ["R"], reference: "bo1-mono-red-burn",
    names: ["Emberheart Challenger", "Slickshot Show-Off", "Hired Claw"] },
  { id: "landfall", archetype: "Midrange", colors: ["G"], reference: "mono-green-landfall",
    names: ["Mossborn Hydra", "Earthbender Ascension", "Icetill Explorer"] },
  { id: "dimir", archetype: "Midrange", colors: ["B", "U"], reference: "bo1-dimir-midrange",
    names: ["Kaito, Bane of Nightmares", "Enduring Curiosity", "Floodpits Drowner"] },
  { id: "hope", archetype: "Midrange", colors: ["U", "W"], names: ["Hope Estheim"] },
  { id: "control", archetype: "Control", colors: ["U", "W"], reference: "bo1-azorius-jace",
    names: ["No More Lies", "Day of Judgment"] },
  { id: "tempo", archetype: "Tempo", colors: ["U", "R"], reference: "izzet-spellementals",
    names: ["Eddymurk Crab", "Burst Lightning"] },
  { id: "combo", archetype: "Combo", colors: ["B"], names: ["Enduring Tenacity", "Bloodthirsty Conqueror"] },
  { id: "ramp", archetype: "Ramp", colors: ["G"], reference: "mono-green-landfall",
    names: ["Llanowar Elves", "Mightform Harmonizer"] },
  { id: "prison", archetype: "Prison", colors: ["W"], names: ["Authority of the Consuls", "Pinnacle Starcage"] },
];

const asOf = "2026-12-28";
const platform = "arena";
const format = "standard";

async function checksum(path: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

function isLand(card: CardRecord) {
  return /\bLand\b/.test(card.typeLine.split("//")[0]);
}

function counts(entries: DeckEntry[]) {
  const totals = new Map<string, number>();
  for (const { card, quantity } of entries) {
    totals.set(card.oracleId, (totals.get(card.oracleId) ?? 0) + quantity);
  }
  return totals;
}

function fieldCoverage(index: CardIndex, mode: "bo1" | "bo3") {
  const snapshot = getGauntletSnapshot(mode);
  const missing = new Map<string, number>();
  let totalCopies = 0, missingNonlands = 0, unknownTypeCopies = 0;
  for (const { main } of snapshot.archetypes) {
    for (const { name, qty } of main) {
      totalCopies += qty;
      try { index.resolve(name); }
      catch {
        missing.set(name, (missing.get(name) ?? 0) + qty);
        const card = index.byName.get(name);
        if (!card) unknownTypeCopies += qty;
        else if (!isLand(card)) missingNonlands += qty;
      }
    }
  }
  return {
    sha256: createHash("sha256").update(JSON.stringify(snapshot)).digest("hex"),
    totalCopies, missingCopies: [...missing.values()].reduce((sum, qty) => sum + qty, 0),
    missingNonlands, unknownTypeCopies, missingByName: Object.fromEntries(missing),
  };
}

function overlap(index: CardIndex, reference: string, actual: Map<string, number>) {
  const field = ["bo1", "bo3"] as const;
  const list = field.flatMap(mode => getGauntletSnapshot(mode).archetypes).find(a => a.id === reference);
  if (!list) throw new Error(`Unknown reference: ${reference}`);
  let sharedCopies = 0, sharedNonlands = 0, unresolvedCopies = 0;
  const remaining = new Map(actual);
  for (const { name, qty } of list.main) {
    let card: CardRecord;
    try { card = index.resolve(name); }
    catch { unresolvedCopies += qty; continue; }
    const available = remaining.get(card.oracleId) ?? 0;
    const shared = Math.min(available, qty);
    remaining.set(card.oracleId, available - shared);
    sharedCopies += shared;
    if (!isLand(card)) sharedNonlands += shared;
  }
  return { reference, sharedCopies, sharedNonlands, unresolvedCopies };
}

function runProbe(index: CardIndex, probe: Probe, guided: boolean, common: Partial<GenerateOptions>) {
  const { id, archetype, colors, names, reference } = probe;
  const request = { id, archetype, colors, mode: guided ? "guided" : "no-seed", names: guided ? names : [] };
  try {
    const options: GenerateOptions = {
      ...common, engine: "offline", format, archetype, colors,
      focusEntries: request.names.map(name => parseSeed(name, index)),
    };
    const result = generateDeck(options, index.formatPool);
    const { entries, diagnostics } = result;
    const name = `gen_${id}${guided ? "" : "_unseeded"}`;
    const arena = exportGeneratedDeck(result, index, name);
    const parsed = parseDecklistText(arena);
    if (parsed.unmatched.length || parsed.multipleDecksDetected || parsed.sideboard.length) {
      throw new Error("Export did not parse as a single mainboard");
    }
    const reimport = parsed.mainboard.map(({ board, cardName, quantity }) => ({
      card: index.resolve(cardName), board, quantity,
    }));
    const actual = counts(entries);
    deepStrictEqual(counts(reimport), actual, "Oracle identities or quantities changed on re-import");
    const check = validateGenerationResult(reimport, options);
    if (!check.legal || check.mainCount !== 60 || check.sideCount !== 0) throw new Error(JSON.stringify(check));
    const spells = [...counts(entries.filter(e => !isLand(e.card))).values()];
    if (!spells.length) throw new Error("No spells generated");
    return {
      ...request, ok: true as const, deckHash: deckHash(toEngineDeck({ name, mainboard: reimport, sideboard: [] })), arena,
      mainCount: check.mainCount, nonlands: spells.reduce((sum, qty) => sum + qty, 0),
      singletons: spells.filter(qty => qty === 1).length, playsets: spells.filter(qty => qty === 4).length,
      focusCopies: request.names.map(name => actual.get(index.resolve(name).oracleId) ?? 0),
      comparison: reference ? overlap(index, reference, actual) : undefined,
      optimizerSteps: diagnostics.optimizerSteps, manaBaseCoverage: diagnostics.manaBaseCoverage,
    };
  } catch (error) {
    return { ...request, ok: false as const, error: error instanceof Error ? error.message : String(error) };
  }
}

async function measure(path: string, synthetic: boolean) {
  const [index, cardsSha256] = await Promise.all([loadCardIndex(path, format, platform, asOf), checksum(path)]);
  const optimizationIterations = synthetic ? 4 : 200;
  const metaProfile = buildMetaProfile(getGauntletSnapshot("bo1"), index.profilePool) ?? undefined;
  const cases = probes.flatMap(probe => {
    const task = synthetic ? { ...probe, reference: undefined, names: probe.colors.map(c => `Scout ${c}1`) } : probe;
    return [true, false].map(guided => runProbe(index, task, guided, { optimizationIterations, metaProfile }));
  });
  return {
    schemaVersion: 1, synthetic, format, platform, asOf, cardsSha256, poolSize: index.formatPool.length,
    profilePoolSize: index.profilePool.length,
    optimizationIterations, profileShare: metaProfile?.resolvedShare ?? 0,
    coverage: synthetic ? undefined : { bo1: fieldCoverage(index, "bo1"), bo3: fieldCoverage(index, "bo3") },
    attempted: cases.length, failed: cases.filter(row => !row.ok).length, cases,
  };
}

export function generationBenchmark(cardsPath?: string) {
  return cardsPath === undefined ? withGenerationFixture(path => measure(path, true)) : measure(cardsPath, false);
}

async function main() {
  const { values } = parseArgs({ options: { help: { type: "boolean" }, "cards-jsonl": { type: "string" } } });
  if (values.help) {
    console.log("tsx scripts/benchmark-generation.ts [--cards-jsonl PATH]\nDefaults to synthetic smoke data. Writes JSON to stdout; failed builds exit nonzero.");
    return;
  }
  const report = await generationBenchmark(values["cards-jsonl"]);
  console.log(JSON.stringify(report, null, 2));
  if (report.failed) process.exitCode = 1;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch(error => { console.error(error); process.exitCode = 1; });
}
