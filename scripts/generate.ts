/** Headless combo-aware deck generation. Run with --help for usage. */
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { MACRO_LABELS, type MacroLabel } from "../src/lib/archetypeVocab";
import { forDeckExport, printingSupport, type CardPlatform } from "../src/lib/cardPrinting";
import { FORMAT_RULES, type ConstructedFormat } from "../src/lib/formats";
import { maxCopiesForCard, validateDeck } from "../src/lib/legality";
import type { ManaColor } from "../src/lib/types";
import type { FocusEntry, GenerateOptions, GenerateResult } from "../src/lib/generator/types";
import { generateDeck, generateDeckExploringColors } from "../src/lib/generator/generator";
import { MAX_FITNESS_EVALUATIONS } from "../src/lib/generator/fitnessSearch";
import { buildMetaProfile } from "../src/lib/meta/metaProfile";
import { getGauntletSnapshot } from "../src/lib/engine/gauntletField";
import { exportArena } from "../src/lib/deckExporter";
import { buildComboSynergyContext } from "../src/lib/combos/comboContext";
import { loadCardIndex, parseFormat, type CardIndex } from "./cardIndex";

const HELP = [
  "Usage: npm run generate -- --cards-jsonl cards.jsonl --seed \"Enduring Tenacity\"",
  "  --cards-jsonl <path>     Scryfall JSON Lines (or set ETF_CARDS_JSONL).",
  "  --printings-jsonl <path> Additional printings and aliases by Oracle ID.",
  "  --as-of YYYY-MM-DD       Printing cutoff (UTC today); legality comes from the file.",
  "  --seed <name>            Repeatable. Bare name = auto; '2 Name' exact; '2+ Name' minimum.",
  "  --seed-mode focus|seed   Focus (default) or locked seed (one if no count).",
  "  --archetype <name>       " + MACRO_LABELS.join(", ") + " (default Midrange).",
  "  --colors <letters>       WUBRG subset or C for colorless; defaults to seed identities.",
  "  --format <id>            Non-commander constructed (default standard); legal rows only.",
  "  --platform arena|any     Arena for Standard/Alchemy/Explorer/Historic/Timeless;",
  "                           any otherwise. Any emits names, not an Arena compatibility claim.",
  "  --no-combos              Skip combo discovery.",
  "  --online | --offline     Allow Spellbook queries or use offline discovery (default).",
  "  --explore-colors         Try one-color extensions; default keeps colors fixed.",
  "  --discover               Explore strategies and mono/pair palettes. Explicit colors",
  "                           and archetype stay fixed. Supplied seeds and counts stay binding.",
  "  --max-candidates <n>     Discovery hypotheses (1..105, default 15).",
  "  --discovery-seed <n>     Reproducible uint32 seed (default 12648430).",
  "  --max-ms <n>             Optional soft discovery deadline between builds (1..600000).",
  `  --fitness [n]            Standard only: model-based swaps (default 250, max ${MAX_FITNESS_EVALUATIONS}).`,
  "  --upgrade-removal        Apply the cheaper removal swaps each build reports.",
  "  --fitness-mode <mode>    With --fitness: single (default) or package.",
  "  --no-quantity-synergy    Disable quantity-aware synergy for comparisons.",
  "  --strategy-scoring       Opt into the experimental evaluator for --discover or --fitness.",
  "  --name <deck name>       Title for the output.",
  "  --out <path>             Write a validated decklist instead of stdout.",
].join("\n");

interface Args {
  seeds: string[];
  seedMode: "focus" | "seed";
  archetype: MacroLabel;
  fixedArchetype?: boolean;
  colors?: ManaColor[];
  format: ConstructedFormat;
  platform?: CardPlatform;
  cardsJsonl?: string;
  printingsJsonl?: string;
  asOf?: string;
  combos: boolean;
  online: boolean;
  exploreColors: boolean;
  discover?: boolean;
  maxCandidates?: number;
  maxMs?: number;
  discoverySeed?: number;
  fitnessMode?: "single" | "package";
  upgradeRemoval?: boolean;
  quantitySynergy?: boolean;
  strategyScoring?: boolean;
  fitness: number;
  name: string;
  out?: string;
}

function parseArgs(argv: string[]): Args {
  const args: Args = {
    seeds: [], seedMode: "focus", archetype: "Midrange", format: "standard",
    cardsJsonl: process.env.ETF_CARDS_JSONL, combos: true, online: false,
    exploreColors: false, fitness: 0, name: "Generated Deck",
  };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const next = () => {
      const value = argv[++i];
      if (!value?.trim() || value.startsWith("--")) throw new Error(flag + " requires a value");
      return value;
    };
    const integer = (min: number, max: number) => {
      const raw = next();
      const value = Number(raw);
      if (!/^\d+$/.test(raw) || value < min || value > max) throw new Error(`${flag} requires an integer in ${min}..${max}`);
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
      case "--archetype": {
        const value = next();
        const label = MACRO_LABELS.find(a => a.toLowerCase() === value.toLowerCase());
        if (!label) throw new Error("Unknown archetype: " + value);
        args.archetype = label;
        args.fixedArchetype = true;
        break;
      }
      case "--colors": {
        const letters = next().toUpperCase();
        if (!/^(?:[WUBRG]+|C)$/.test(letters)) throw new Error("Use WUBRG letters or C for --colors");
        args.colors = letters === "C" ? [] : [...new Set(letters)] as ManaColor[];
        break;
      }
      case "--format": args.format = parseFormat(next()); break;
      case "--platform": {
        const platform = next();
        if (platform !== "arena" && platform !== "any") throw new Error("--platform must be arena or any");
        args.platform = platform;
        break;
      }
      case "--cards-jsonl": args.cardsJsonl = next(); break;
      case "--printings-jsonl": args.printingsJsonl = next(); break;
      case "--as-of": args.asOf = next(); break;
      case "--no-combos": args.combos = false; break;
      case "--online": args.online = true; break;
      case "--offline": args.online = false; break;
      case "--explore-colors": args.exploreColors = true; break;
      case "--discover": args.discover = true; break;
      case "--max-candidates": args.maxCandidates = integer(1, 105); break;
      case "--max-ms": args.maxMs = integer(1, 600_000); break;
      case "--discovery-seed": args.discoverySeed = integer(0, 0xffffffff); break;
      case "--no-quantity-synergy": args.quantitySynergy = false; break;
      case "--strategy-scoring": args.strategyScoring = true; break;
      case "--upgrade-removal": args.upgradeRemoval = true; break;
      case "--fitness-mode": {
        const mode = next();
        if (mode !== "single" && mode !== "package") throw new Error("--fitness-mode must be single or package");
        args.fitnessMode = mode;
        break;
      }
      case "--fitness": args.fitness = /^\d+$/.test(argv[i + 1] ?? "") ? Number(argv[++i]) : 250; break;
      case "--name": args.name = next(); break;
      case "--out": args.out = next(); break;
      default: throw new Error("Unknown flag: " + flag);
    }
  }
  if (FORMAT_RULES[args.format].usesCommander) throw new Error("Commander formats require commander validation, not supported by this CLI");
  if (!Number.isSafeInteger(args.fitness) || args.fitness > MAX_FITNESS_EVALUATIONS) {
    throw new Error(`Invalid --fitness iteration count (maximum ${MAX_FITNESS_EVALUATIONS})`);
  }
  if (args.discover && args.exploreColors) throw new Error("Choose --discover or --explore-colors, not both");
  if (!args.discover && (args.maxCandidates != null || args.maxMs != null || args.discoverySeed != null)) {
    throw new Error("--max-candidates, --max-ms and --discovery-seed require --discover");
  }
  if (args.fitnessMode && !args.fitness) throw new Error("--fitness-mode requires --fitness");
  if (args.strategyScoring && !args.discover && !args.fitness) throw new Error("--strategy-scoring requires --discover or --fitness");
  if (args.fitness > 0 && args.format !== "standard") throw new Error("--fitness requires the Standard field");
  if (!args.cardsJsonl) throw new Error("Supply --cards-jsonl or set ETF_CARDS_JSONL");
  return args;
}

export function parseSeed(input: string, index: CardIndex, mode: Args["seedMode"] = "focus"): FocusEntry {
  const text = input.trim();
  // Some actual card names start with a number. Resolve them before splitting.
  const prefix = index.hasName(text) ? null : /^(\d+)(\+|x)?\s+(.+)$/i.exec(text);
  const card = index.resolve(prefix?.[3] ?? text);
  const quantity = prefix ? Number(prefix[1]) : 1;
  const maximum = Math.min(maxCopiesForCard(card, index.format), FORMAT_RULES[index.format].defaultMainboardSize);
  if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > maximum) {
    throw new Error(card.name + ": requested copies must be an integer from 1 to " + maximum);
  }
  const minimum = prefix?.[2] === "+";
  if (mode === "seed" && minimum) throw new Error("Minimum counts require --seed-mode focus");
  return {
    board: "main", card, quantity,
    quantityMode: minimum ? "minimum" : prefix || mode === "seed" ? "exact" : "auto",
    quantityLocked: mode === "seed",
  };
}

/** Both the generator report and the exact rows going to disk must be valid. */
export function exportGeneratedDeck(result: GenerateResult, index: CardIndex, name: string): string {
  if (/[\r\n]/.test(name)) throw new Error("Deck name must be a single line");
  if (!result.validation?.legal || result.validation.violations.length) {
    const errors = result.validation?.violations.map(v => v.rule + ": " + v.message).join("; ");
    throw new Error("Refusing invalid deck export: " + (errors || "no passing validation report"));
  }
  const nameOnly = new Set<string>();
  const entries = result.entries.map(entry => {
    const card = index.resolve(entry.card.name);
    if (card.oracleId !== entry.card.oracleId) throw new Error("Unresolved card identity: " + entry.card.name);
    if (index.platform === "arena" && printingSupport(card, index.asOf) === "name-only") nameOnly.add(card.name);
    return { ...entry, card: forDeckExport(card, index.platform, index.asOf) };
  });
  const checked = validateDeck(entries, index.format);
  if (!checked.legal || checked.mainCount !== FORMAT_RULES[index.format].defaultMainboardSize ||
      checked.mainCount !== result.validation.mainCount || checked.sideCount !== result.validation.sideCount) {
    throw new Error("Refusing invalid deck export: " + (checked.violations.map(v => v.message).join("; ") || "unexpected deck size"));
  }
  if (nameOnly.size) console.error("Warning: Arena printing unverified; exporting names only: " + [...nameOnly].join(", "));
  return exportArena({
    name, mainboard: entries.filter(e => e.board === "main"), sideboard: entries.filter(e => e.board === "side"),
  });
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(HELP);
    return;
  }
  const args = parseArgs(argv);
  const platform = args.platform ?? (["standard", "alchemy", "explorer", "historic", "timeless"].includes(args.format) ? "arena" : "any");
  const index = await loadCardIndex(args.cardsJsonl, args.format, platform, args.asOf, args.printingsJsonl);
  const { formatPool: pool, profilePool } = index;
  const seeds = args.seeds.map(text => parseSeed(text, index, args.seedMode));
  if (!pool.length) throw new Error("No eligible " + args.format + " cards for platform " + platform);
  if (new Set(seeds.map(e => e.card.oracleId)).size < seeds.length) {
    throw new Error("Specify each seed once; use 'N Name' for an explicit quantity");
  }
  const colors = args.colors ?? [...new Set(seeds.flatMap(e => JSON.parse(e.card.colorIdentityJson) as ManaColor[]))];
  const options: GenerateOptions = {
    engine: "offline", format: args.format, archetype: args.archetype, colors,
    quantitySynergy: args.quantitySynergy,
    strategyScoring: args.strategyScoring === true,
    discovery: args.discover ? {
      maxCandidates: args.maxCandidates, maxMs: args.maxMs, seed: args.discoverySeed,
      fixedArchetype: args.fixedArchetype, fixedColors: args.colors !== undefined,
    } : undefined,
    ...(args.seedMode === "focus" ? { focusEntries: seeds } : { seedEntries: seeds }),
  };

  if (args.format === "standard") {
    options.metaProfile = buildMetaProfile(getGauntletSnapshot("bo1"), profilePool) ?? undefined;
    if (args.upgradeRemoval) options.upgradeRemoval = true;
    if (args.fitness > 0) options.fitnessSearch = { iterations: args.fitness, mode: args.fitnessMode };
    console.error(options.metaProfile ? "Field profile: built from the bundled Bo1 gauntlet" : "Field profile: unavailable");
  }

  console.error(`Pool: ${pool.length} ${platform} ${args.format} cards as of ${index.asOf}; seeds: ${seeds.map((s) => s.card.name).join(", ") || "none"}`);
  if (platform === "any") console.error("Printing platform unrestricted; output does not imply Arena support.");
  if (args.discover || args.fitness) console.error(`Evaluator: ${args.strategyScoring ? "experimental strategy scoring" : "baseline"}`);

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
    for (const e of explored.explored) console.error(`Explored ${e.colors.join("") || "C"}: ${e.legal ? `${e.issues} playability issue(s), score ${e.deckScore.toFixed(0)}` : "invalid"}${e.chosen ? " (chosen)" : ""}`);
  } else {
    result = generateDeck(options, pool);
  }
  const discovery = result.diagnostics.discovery;
  if (discovery) {
    for (const row of discovery.candidates) {
      const score = row.legal ? `model ${row.fitness?.toFixed(4)}` : `rejected: ${row.error}`;
      console.error(`Candidate ${row.archetype} ${row.colors.join("") || "C"}: ${score}, ${row.packageSteps} package attempts` +
        (row.search ? `, ${row.search.mode} ${row.search.evaluated}/${row.search.budget} evaluated, ${row.search.accepted} kept in refinement` : "") +
        (row.refinedFitness !== undefined ? `, refinement ${row.refined ? "selected" : "declined"}` : "") +
        (row.refinementError ? `, refinement rejected: ${row.refinementError}` : "") + (row.chosen ? " (chosen)" : ""));
    }
  }
  const decklist = exportGeneratedDeck(result, index, args.name);
  const total = result.validation?.mainCount;
  const comboReasoning = result.diagnostics.reasoning.filter((line) => /combo|playability|interaction|discovery|fitness|removal|mana base/i.test(line));
  for (const line of comboReasoning) console.error(`Reasoning: ${line}`);
  console.error(`Deck: ${total} cards, deck score ${result.diagnostics.deckScore.toFixed(0)}`);

  if (args.out) {
    fs.writeFileSync(args.out, `${decklist}\n`);
    console.error(`Wrote ${args.out}`);
  } else {
    console.log(decklist);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
