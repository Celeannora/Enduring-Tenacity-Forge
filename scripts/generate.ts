/**
 * generate.ts — CLI deck generation with combo-aware scoring.
 *
 * This is the headless equivalent of pressing Generate in the app: it resolves
 * verified Commander Spellbook packages for the generator's own candidate pool,
 * feeds them into combo scoring, then runs the synchronous generator.
 *
 * Usage (from the repository root):
 *   npx tsx scripts/generate.ts --seed "Enduring Tenacity" --seed "Bloodthirsty Conqueror"
 *   npx tsx scripts/generate.ts --seed "Ygra, Eater of All" --archetype Combo --colors B
 *   npx tsx scripts/generate.ts --seed "Enduring Tenacity" --no-combos --out deck.txt
 *
 * Flags:
 *   --seed <name>        Repeatable. A card the deck must include.
 *   --seed-mode <mode>   "focus" pins seeds as focus entries (default), "seed"
 *                        locks them as seed entries.
 *   --archetype <name>   Generator archetype, default Midrange.
 *   --colors <letters>   Color identity, default derived from the seeds.
 *   --format <id>        Constructed format, default standard.
 *   --cards-jsonl <path> Scryfall Oracle bulk file.
 *   --no-combos          Skip combo discovery entirely (empty combo context).
 *   --online             Also query Commander Spellbook. Off by default: combo
 *                        discovery is offline using local Oracle text.
 *   --explore-colors     Also build every single-color extension and keep the most playable.
 *   --fitness [n]        Run n (default 250) fitness-search swaps that raise the modelled field win rate.
 *   --name <deck name>   Deck name for the Arena export header.
 *   --out <path>         Write the decklist here instead of stdout.
 */

import fs from "node:fs";
import readline from "node:readline";
import type { CardRecord, ScryfallCard } from "../src/lib/types";
import type { DeckEntry } from "../src/lib/legality";
import type { ConstructedFormat } from "../src/lib/formats";
import type { GenerateOptions } from "../src/lib/generator/types";
import { toCardRecord } from "../src/lib/scryfall";
import { generateDeck, generateDeckExploringColors } from "../src/lib/generator/generator";
import { buildMetaProfile } from "../src/lib/meta/metaProfile";
import { getGauntletSnapshot } from "../src/lib/engine/gauntletField";
import { exportArena } from "../src/lib/deckExporter";
import { buildComboSynergyContext } from "../src/lib/combos/comboContext";

const DEFAULT_CARDS_JSONL = "/home/user/workspace/etf_runtime/downloads/oracle_cards.jsonl";

interface Args {
  seeds: string[];
  seedMode: "focus" | "seed";
  archetype: string;
  colors?: string;
  format: ConstructedFormat;
  cardsJsonl: string;
  combos: boolean;
  online: boolean;
  exploreColors: boolean;
  fitness: number;
  name: string;
  out?: string;
}

function parseArgs(argv: string[]): Args {
  const args: Args = {
    seeds: [],
    seedMode: "focus",
    archetype: "Midrange",
    format: "standard",
    cardsJsonl: DEFAULT_CARDS_JSONL,
    combos: true,
    online: false,
    exploreColors: false,
    fitness: 0,
    name: "Generated Deck",
  };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const next = () => {
      const value = argv[++i];
      if (value === undefined) throw new Error(`${flag} requires a value`);
      return value;
    };
    switch (flag) {
      case "--seed": args.seeds.push(next()); break;
      case "--seed-mode": {
        const mode = next();
        if (mode !== "focus" && mode !== "seed") throw new Error("--seed-mode must be focus or seed");
        args.seedMode = mode;
        break;
      }
      case "--archetype": args.archetype = next(); break;
      case "--colors": args.colors = next().toUpperCase(); break;
      case "--format": args.format = next() as ConstructedFormat; break;
      case "--cards-jsonl": args.cardsJsonl = next(); break;
      case "--no-combos": args.combos = false; break;
      case "--online": args.online = true; break;
      case "--explore-colors": args.exploreColors = true; break;
      case "--fitness": args.fitness = /^\d+$/.test(argv[i + 1] ?? "") ? Number(argv[++i]) : 250; break;
      case "--name": args.name = next(); break;
      case "--offline": break; // default; accepted for backwards compatibility
      case "--out": args.out = next(); break;
      default: throw new Error(`Unknown flag: ${flag}`);
    }
  }
  return args;
}

async function loadPool(
  path: string,
  wanted: Set<string>,
  format: ConstructedFormat = "standard",
): Promise<{ pool: CardRecord[]; profilePool: CardRecord[]; byName: Map<string, CardRecord> }> {
  const pool: CardRecord[] = [];
  const profilePool: CardRecord[] = [];
  const byName = new Map<string, CardRecord>();
  const rl = readline.createInterface({ input: fs.createReadStream(path) });
  const importedAt = new Date(0).toISOString();
  for await (const rawLine of rl) {
    const line = rawLine.trim().replace(/,$/, "");
    if (!line || line === "[" || line === "]") continue;
    const raw = JSON.parse(line) as ScryfallCard;
    if (raw.legalities?.[format] !== "legal") continue;
    const record = toCardRecord(raw, importedAt);
    profilePool.push(record);
    // Universes Beyond sets whose paper codes differ from the Arena import codes.
    if (["spm", "msh", "trk", "trc", "mdd"].includes(String(raw.set).toLowerCase())) continue;
    if (raw.games && raw.games.length > 0 && !raw.games.includes("arena") && !raw.games.includes("paper")) continue;
    pool.push(record);
    const name = record.name.toLocaleLowerCase();
    if (wanted.has(name)) byName.set(name, record);
    if (name.includes(" // ")) {
      const front = name.split(" // ")[0]!.trim();
      if (wanted.has(front)) byName.set(front, record);
    }
  }
  return { pool, profilePool, byName };
}

function deckCounts(entries: DeckEntry[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const entry of entries) {
    if (entry.board !== "main") continue;
    counts.set(entry.card.name, (counts.get(entry.card.name) ?? 0) + entry.quantity);
  }
  return counts;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const wanted = new Set(args.seeds.map((name) => name.toLocaleLowerCase()));
  const { pool, profilePool, byName } = await loadPool(args.cardsJsonl, wanted, args.format);

  const seeds: DeckEntry[] = [];
  for (const name of args.seeds) {
    const card = byName.get(name.toLocaleLowerCase());
    if (!card) {
      console.error(`Seed not found in the Arena Standard pool: ${name}`);
      process.exitCode = 1;
      return;
    }
    seeds.push({ card, quantity: 1, board: "main" });
  }

  const colors = args.colors
    ? [...args.colors]
    : [...new Set(seeds.flatMap((entry) => JSON.parse(entry.card.colorsJson ?? "[]") as string[]))];
  const options: GenerateOptions = {
    engine: "offline",
    format: args.format,
    archetype: args.archetype,
    colors: colors.length > 0 ? colors : ["C"],
    ...(args.seedMode === "focus"
      ? { focusEntries: seeds }
      : { seedEntries: seeds }),
  };

  if (args.format === "standard") {
    options.metaProfile = buildMetaProfile(getGauntletSnapshot("bo1"), profilePool) ?? undefined;
    if (args.fitness > 0) options.fitnessSearch = { iterations: args.fitness };
    console.error(options.metaProfile ? "Field profile: built from the bundled Bo1 gauntlet" : "Field profile: unavailable");
  }

  console.error(`Pool: ${pool.length} Arena ${args.format} cards; seeds: ${seeds.map((s) => s.card.name).join(", ") || "none"}`);

  if (args.combos) {
    const context = await buildComboSynergyContext(options, pool, {
      format: args.format,
      allowNetwork: args.online,
    });
    console.error(
      `Combo pre-pass: ${context.candidateCount} candidate card(s) scanned, ` +
        `${context.verifiedCombos.length} package(s) for scoring, status ${context.report?.status ?? "skipped"}`,
    );
    for (const warning of context.report?.warnings ?? []) console.error(`Warning: ${warning}`);
    for (const combo of context.report?.combos.slice(0, 5) ?? []) {
      console.error(`  ${combo.cardCount}-card ${combo.confidence}: ${combo.pieces.map((p) => p.name).join(" + ")}`);
    }
    options.comboSynergyContext = { chains: [], verifiedCombos: context.verifiedCombos };
  } else {
    console.error("Combo pre-pass: skipped (--no-combos)");
  }

  let result;
  if (args.exploreColors) {
    const explored = generateDeckExploringColors(options, pool);
    result = explored.result;
    for (const e of explored.explored) console.error(`Explored ${e.colors.join("")}: ${e.issues} playability issue(s), score ${e.deckScore.toFixed(0)}${e.chosen ? " (chosen)" : ""}`);
  } else {
    result = generateDeck(options, pool);
  }
  const mainEntries = result.entries.filter((entry) => entry.board === "main");
  const counts = deckCounts(mainEntries);
  const total = [...counts.values()].reduce((sum, quantity) => sum + quantity, 0);
  const comboReasoning = result.diagnostics.reasoning.filter((line) => /combo|playability|interaction/i.test(line));
  for (const line of comboReasoning) console.error(`Reasoning: ${line}`);
  console.error(`Deck: ${total} cards, deck score ${result.diagnostics.deckScore.toFixed(0)}`);

  const decklist = exportArena({ name: args.name, mainboard: mainEntries.map((e) => ({ quantity: e.quantity, card: e.card })), sideboard: [] });
  if (args.out) {
    fs.writeFileSync(args.out, `${decklist}\n`);
    console.error(`Wrote ${args.out}`);
  } else {
    console.log(decklist);
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
