/**
 * scripts/championship.ts — Universal CLI multi-seed championship benchmark &
 * auto-optimizer for any MTGA / text decklist.
 *
 * Examples:
 *   # Benchmark any deck (auto-selects Arena Bo1 when sideboard is empty, Bo3 when present):
 *   npm run championship -- --deck my-deck.txt
 *
 *   # Head-to-head multi-seed championship between multiple deck variants:
 *   npm run championship -- --deck v1.txt --deck v2.txt --mode bo1 --seeds 4 --games 8
 *
 *   # Auto-optimize any deck against the metagame using Scryfall Oracle JSONL:
 *   npm run championship -- --deck my-deck.txt --optimize --cards-jsonl /path/to/oracle_cards.jsonl --export optimized.txt
 */

import { appendFileSync, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadCardIndex } from "./cardIndex";
import { calibratedWinRate } from "../src/lib/engine/calibration";
import { compareToAnchor } from "../src/lib/engine/sequential";
import { parseDecklistText } from "../src/lib/deckParser";
import { exportArena } from "../src/lib/deckExporter";
import {
  DEFAULT_CHAMPIONSHIP_SEEDS,
  optimizeDeckChampionship,
  runMultiSeedChampionship,
  type ChampionshipStanding,
} from "../src/lib/autoloop/championship";
import {
  fetchEngineSession,
  getGauntletSnapshot,
  resolveGauntletDecks,
  resolveGauntletMode,
  SidecarEngine,
  toEngineDeck,
  type GauntletMode,
} from "../src/lib/engine";
import { MemoryRunStore, withRunCache } from "../src/lib/engine/cachedEngine";
import type { EngineId, SimulationRun } from "../src/lib/engine/types";
import type { CardRecord } from "../src/lib/types";
import { validateDeck, type DeckEntry } from "../src/lib/legality";
import { deckSignature } from "../src/store/testStore";

interface CliArgs {
  inputs: { path: string; role: "deck" | "anchor" }[];
  mode: GauntletMode;
  format: string;
  opponents: number;
  seeds: number[];
  holdoutSeeds?: number[];
  holdoutGames?: number;
  games: number;
  concurrency: number;
  aiProfile: string;
  cachePath: string | null;
  optimize: boolean;
  maxRounds: number;
  candidatesPerRound: number;
  cardsJsonl?: string;
  outJson?: string;
  exportPath?: string;
  engineUrl: string;
  engineOrigin: string;
  engineToken?: string;
}

function positiveInt(option: string, value: string, max = Number.MAX_SAFE_INTEGER): number {
  const n = Number(value);
  if (!/^\d+$/.test(value) || n < 1 || n > max) {
    throw new Error(`${option} requires a positive integer up to ${max}.`);
  }
  return n;
}

function seedList(option: string, value: string): number[] {
  const seeds = value.split(",").map((part) => {
    const seed = Number(part);
    if (!/^\d+$/.test(part.trim()) || seed > 0xffff_ffff) {
      throw new Error(`${option} requires unsigned 32-bit integer seeds.`);
    }
    return seed;
  });
  if (new Set(seeds).size !== seeds.length) throw new Error(`${option} requires distinct seeds.`);
  return seeds;
}

export function parseArgs(argv: string[]): CliArgs {
  const inputs: CliArgs["inputs"] = [];
  let mode: GauntletMode = "auto";
  let format = "standard";
  let opponents = 8;
  let seeds: number[] = [...DEFAULT_CHAMPIONSHIP_SEEDS];
  let seedOption: string | undefined;
  let holdoutSeeds: number[] | undefined;
  let holdoutGames: number | undefined;
  let games = 8;
  let concurrency = 2;
  let aiProfile = "Default";
  let cachePath: string | null = null;
  let optimize = false;
  let maxRounds = 2;
  let candidatesPerRound = 4;
  let cardsJsonl = process.env.ETF_CARDS_JSONL;
  let outJson: string | undefined;
  let exportPath: string | undefined;
  let engineUrl = process.env.ETF_ENGINE_URL ?? "http://127.0.0.1:17280";
  let engineOrigin = process.env.ETF_ENGINE_ORIGIN ?? "http://localhost:5173";
  let engineToken = process.env.ETF_ENGINE_TOKEN;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      const v = argv[++i];
      if (!v?.trim() || v.startsWith("--") || v === "-d" || v === "-m" || v === "-h") {
        throw new Error(`Missing value for ${a}`);
      }
      return v;
    };
    if (a === "--deck" || a === "-d") inputs.push({ path: next(), role: "deck" });
    else if (a === "--anchor") inputs.push({ path: next(), role: "anchor" });
    else if (a === "--mode" || a === "-m") {
      const m = next().toLowerCase();
      if (m !== "auto" && m !== "bo1" && m !== "bo3") throw new Error(`Invalid --mode ${m}`);
      mode = m;
    } else if (a === "--format") format = next().toLowerCase();
    else if (a === "--opponents") opponents = positiveInt(a, next());
    else if (a === "--games") games = positiveInt(a, next(), 1000);
    else if (a === "--concurrency") concurrency = positiveInt(a, next());
    else if (a === "--ai-profile") aiProfile = next();
    else if (a === "--cache") cachePath = next();
    else if (a === "--seeds" || a === "--seed") {
      if (seedOption) throw new Error(`Specify only one seed option: ${seedOption} or ${a}.`);
      seedOption = a;
      const raw = next();
      if (a === "--seed" || raw.includes(",")) {
        seeds = seedList(a, raw);
        if (a === "--seed" && seeds.length !== 1) throw new Error("--seed requires one literal seed.");
      } else {
        const count = positiveInt(a, raw, 10_000);
        seeds = Array.from({ length: count }, (_, idx) => DEFAULT_CHAMPIONSHIP_SEEDS[idx] ?? (20260000 + idx * 9973));
      }
    } else if (a === "--optimize") optimize = true;
    else if (a === "--holdout-seeds") holdoutSeeds = seedList(a, next());
    else if (a === "--holdout-games") holdoutGames = positiveInt(a, next(), 1000);
    else if (a === "--rounds") maxRounds = positiveInt(a, next());
    else if (a === "--candidates") candidatesPerRound = positiveInt(a, next());
    else if (a === "--cards-jsonl") cardsJsonl = next();
    else if (a === "--out") outJson = next();
    else if (a === "--export") exportPath = next();
    else if (a === "--url") engineUrl = next();
    else if (a === "--origin") engineOrigin = next();
    else if (a === "--token") engineToken = next();
    else throw new Error(`Unknown option: ${a}`);
  }

  const decks = inputs.filter((i) => i.role === "deck");
  if (optimize && decks.length !== 1) {
    throw new Error("--optimize requires exactly one --deck candidate; --anchor lists are references only.");
  }
  if (decks.length === 0) throw new Error("Provide at least one --deck candidate.");
  if (optimize && !cardsJsonl) throw new Error("--optimize requires --cards-jsonl <path> or ETF_CARDS_JSONL.");
  if (!optimize && (holdoutSeeds || holdoutGames || exportPath)) {
    throw new Error("--holdout-seeds, --holdout-games and --export require --optimize.");
  }
  return {
    inputs,
    mode,
    format,
    opponents,
    seeds,
    holdoutSeeds,
    holdoutGames,
    games,
    concurrency,
    aiProfile,
    cachePath,
    optimize,
    maxRounds,
    candidatesPerRound,
    cardsJsonl,
    outJson,
    exportPath,
    engineUrl,
    engineOrigin,
    engineToken,
  };
}

function printUsage(): void {
  console.error(
    [
      "Usage: npm run championship -- --deck <file.txt> [options]",
      "",
      "Options:",
      "  --deck, -d <path>       Path to an MTGA/MTGO/text decklist (repeatable for multi-deck comparison)",
      "  --mode, -m <mode>       Metagame field: auto | bo1 | bo3 (default: auto)",
      "  --format <name>         Card legality format (default: standard; fields are Standard)",
      "  --opponents <n>         Top N metagame opponents by share (default: 8)",
      "  --seeds <n|s1,s2,...>   Number of deterministic RNG seeds or comma list (default: 4)",
      "  --seed <uint32>         One literal RNG seed, not a count (instead of --seeds)",
      "  --games <n>             Games per opponent per seed (default: 8)",
      "  --concurrency <n>       Parallel Forge jobs (default: 2)",
      "  --ai-profile <name>     Forge pilot (default: Default)",
      "  --cache <path>          Reuse exact completed simulations from a JSONL file",
      "  --optimize              Optimize exactly one --deck; recheck the finalist against the original",
      "  --rounds <n>            Max optimization rounds with --optimize (default: 2)",
      "  --candidates <n>        Candidates screened per round with --optimize (default: 4)",
      "  --holdout-seeds <list>  Original deck's final challenge seeds, e.g. 42,99 (default: 4 fresh seeds)",
      "  --holdout-games <n>     Challenge games per opponent per seed (default: target 600 games per arm)",
      "  --cards-jsonl <path>    Scryfall Oracle JSONL (required for --optimize unless ETF_CARDS_JSONL is set)",
      "  --export <path>         With --optimize, export the promoted deck or the original if not promoted",
      "  --anchor <path>         Reference only, never optimized; compare after selection (repeatable)",
      "  --out <path>            Write full JSON standings report",
    ].join("\n"),
  );
}

function syntheticCard(name: string, setCode?: string, collectorNumber?: string): CardRecord {
  const basicMap: Record<string, string> = {
    Plains: "Basic Land — Plains",
    Island: "Basic Land — Island",
    Swamp: "Basic Land — Swamp",
    Mountain: "Basic Land — Mountain",
    Forest: "Basic Land — Forest",
  };
  return {
    id: `syn-${name}`,
    oracleId: `oracle-${name.toLowerCase()}`,
    name,
    lang: "en",
    layout: "normal",
    cardFacesJson: null,
    manaCost: "",
    cmc: 0,
    colorsJson: "[]",
    colorIdentityJson: "[]",
    typeLine: basicMap[name] ?? "Card",
    oracleText: "",
    keywordsJson: "[]",
    power: null,
    toughness: null,
    loyalty: null,
    producedManaJson: "[]",
    legalityStandard: "legal",
    legalityFuture: null,
    bannedInStandard: 0,
    legalitiesJson: '{"standard":"legal"}',
    gamesJson: setCode && collectorNumber ? '["arena","paper"]' : undefined,
    arenaId: setCode && collectorNumber ? 1 : null,
    releasedAt: null,
    setCode: (setCode ?? "").toUpperCase(),
    setName: (setCode ?? "").toUpperCase(),
    setType: null,
    collectorNumber: collectorNumber ?? null,
    rarity: "common",
    imageNormal: null,
    priceUsd: null,
    priceUsdFoil: null,
    priceEur: null,
    edhrecRank: null,
    gameChanger: 0,
    flavorText: null,
    artist: null,
    searchText: name.toLowerCase(),
    importedAt: new Date().toISOString(),
  };
}

function parseDeckNameHeader(raw: string, fallbackPath: string): string {
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (/^name\s+/i.test(trimmed)) return trimmed.replace(/^name\s+/i, "").trim();
  }
  return basename(fallbackPath).replace(/\.[^.]+$/, "");
}

// Resolve file aliases too: an --export, --out or --cache must not modify an input list.
function checkPaths(args: CliArgs): void {
  const identity = (path: string) => {
    const stat = statSync(path, { bigint: true, throwIfNoEntry: false });
    return stat ? `${stat.dev}:${stat.ino}` : resolve(path);
  };
  const paths = new Set<string>();
  for (const { path } of args.inputs) {
    const id = identity(path);
    if (paths.has(id)) throw new Error(`Duplicate deck input: ${path}. Use distinct --deck and --anchor files.`);
    paths.add(id);
  }
  if (args.cardsJsonl) paths.add(identity(args.cardsJsonl));
  for (const path of [args.cachePath, args.outJson, args.exportPath]) {
    if (!path) continue;
    const id = identity(path);
    if (paths.has(id)) throw new Error(`Output path conflicts with another input or output: ${path}`);
    paths.add(id);
  }
}

async function createEngine(args: CliArgs) {
  const originFetch: typeof fetch = (input, init) => {
    const headers = new Headers(init?.headers);
    if (!headers.has("Origin")) headers.set("Origin", args.engineOrigin);
    return fetch(input, { ...init, headers });
  };

  let token = args.engineToken;
  let engineId: EngineId = "forge";
  if (!token) {
    const session = await fetchEngineSession(args.engineUrl, { fetch: originFetch });
    if (session.state !== "ready") {
      throw new Error(`Forge bridge is not ready (${session.state}): ${session.message}`);
    }
    token = session.token;
    engineId = session.engine;
  }
  const rawEngine = new SidecarEngine(engineId, { baseUrl: args.engineUrl, token }, { fetch: originFetch });
  // Optional persistent result cache: unchanged (deck, opponent, seed, AI profile, engine version) runs are never replayed.
  const store = new MemoryRunStore();
  if (args.cachePath && existsSync(args.cachePath)) {
    for (const line of readFileSync(args.cachePath, "utf8").split("\n")) {
      if (!line.trim()) continue;
      try { const [k, v] = JSON.parse(line) as [string, SimulationRun]; store.set(k, v); } catch { /* skip a torn line */ }
    }
  }
  const persisting = {
    get: (k: string) => store.get(k),
    set: (k: string, v: SimulationRun) => { store.set(k, v); if (args.cachePath) appendFileSync(args.cachePath, JSON.stringify([k, v]) + "\n"); },
  };
  return args.cachePath ? withRunCache(rawEngine, persisting) : rawEngine;
}

export async function runChampionshipCli(argv: string[]): Promise<void> {
  if (argv.includes("--help") || argv.includes("-h")) return printUsage();
  const args = parseArgs(argv);
  checkPaths(args);
  const index = await loadCardIndex(args.cardsJsonl, args.format);
  const { byName, formatPool } = index;
  if (args.optimize && formatPool.length === 0) {
    throw new Error(`--cards-jsonl contains no legal ${args.format} candidates for --optimize.`);
  }
  const lookup = async (names: string[]): Promise<CardRecord[]> =>
    names.map((n) => byName.get(n) ?? byName.get(n.split(" // ")[0]) ?? syntheticCard(n));

  const parsedEntrants = args.inputs.map(({ path: p, role }, idx) => {
    const raw = readFileSync(p, "utf8");
    const parsed = parseDecklistText(raw);
    if (parsed.mainboard.length === 0) throw new Error(`No mainboard cards parsed in ${p}`);
    if (parsed.unmatched.length) throw new Error(`Unrecognized deck line in ${p}: ${parsed.unmatched[0]}`);
    if (parsed.multipleDecksDetected) throw new Error(`Expected one deck per file in ${p}.`);
    const name = parseDeckNameHeader(raw, p);
    const resolveBoard = (rows: typeof parsed.mainboard, board: "main" | "side"): DeckEntry[] =>
      rows.map((r) => {
        const found = args.optimize && role === "deck" ? index.resolve(r.cardName)
          : byName.get(r.cardName) ?? byName.get(r.cardName.split(" // ")[0]);
        const card = found ?? syntheticCard(r.cardName, r.setCode, r.collectorNumber);
        return { quantity: r.quantity, card, board };
      });
    const main = resolveBoard(parsed.mainboard, "main");
    const side = resolveBoard(parsed.sideboard, "side");
    return { id: `deck-${idx + 1}`, role, name, main, side };
  });

  const target = parsedEntrants.find((e) => e.role === "deck")!;
  const requireLegal = (main: DeckEntry[]) => {
    const { violations } = validateDeck([...main, ...target.side], index.format);
    if (violations.length) throw new Error(`${target.name}: ${violations.map((v) => v.message).join(" ")}`);
  };
  if (args.optimize) requireLegal(target.main);
  const resolvedMode = resolveGauntletMode(args.mode, target.side.length > 0);
  const snapshot = getGauntletSnapshot(resolvedMode);
  const archetypes = [...snapshot.archetypes]
    .sort((a, b) => b.metaShare - a.metaShare)
    .slice(0, Math.min(args.opponents, snapshot.archetypes.length));
  const oppDecks = await resolveGauntletDecks(archetypes, lookup);
  const opponents = archetypes.map((a) => ({
    archetype: a,
    deck: oppDecks.get(a.id)!,
    cards: a.main.map((c) => byName.get(c.name)).filter((x): x is CardRecord => Boolean(x)),
  }));

  const engine = await createEngine(args);
  const entrants = parsedEntrants.map(({ id, name, main, side }) => ({
    id, name, deck: toEngineDeck({ name, mainboard: main, sideboard: side }),
  }));
  const anchorIds = new Set(parsedEntrants.filter((e) => e.role === "anchor").map((e) => e.id));
  const manifest = {
    fieldUpdatedAt: snapshot.updatedAt,
    format: args.format,
    aiProfile: args.aiProfile,
    gamesPerOpponentPerSeed: args.games,
    inputs: parsedEntrants.map(({ id, role, name, main, side }) => ({
      id, role, name, main: deckSignature(main), side: deckSignature(side),
    })),
  };
  console.error(
    `Field: ${resolvedMode === "bo1" ? "MTG Arena Standard Bo1" : "Traditional Standard Bo3"} (${opponents.length} archetypes, ${args.seeds.length} seeds x ${args.games} games/matchup)`,
  );

  if (args.optimize) {
    console.error(`Optimization target: ${target.name} (${target.id}).`);
    const result = await optimizeDeckChampionship({
      engine,
      deckName: target.name,
      main: target.main,
      side: target.side,
      format: args.format,
      cardPool: formatPool,
      opponents,
      maxRounds: args.maxRounds,
      candidatesPerRound: args.candidatesPerRound,
      confirmSeeds: args.seeds,
      holdoutSeeds: args.holdoutSeeds,
      holdoutGamesPerOpponentPerSeed: args.holdoutGames,
      gamesPerOpponentPerSeed: args.games,
      concurrency: args.concurrency,
      aiProfile: args.aiProfile,
      onProgress: (msg) => console.error(msg),
    });

    requireLegal(result.championMain);
    // Anchors never affect search or promotion. Match the selected arm's actual
    // seed plan, including rollback, without re-running the final challenge.
    const references = anchorIds.size === 0 ? [] : await runMultiSeedChampionship(
      engine,
      entrants.filter((e) => anchorIds.has(e.id)),
      opponents,
      {
        seeds: result.championStanding.seedRecords.map((record) => record.seed),
        gamesPerOpponentPerSeed: result.holdout ? result.seedPlan.holdoutGamesPerOpponentPerSeed : args.games,
        concurrency: args.concurrency,
        aiProfile: args.aiProfile,
      },
    );
    const exported = exportArena({
      name: target.name,
      mainboard: result.championMain.map((e) => ({ quantity: e.quantity, card: e.card })),
      sideboard: target.side.map((e) => ({ quantity: e.quantity, card: e.card })),
    });
    if (args.exportPath) writeFileSync(args.exportPath, `${exported}\n`, "utf8");
    if (args.outJson) writeFileSync(args.outJson, JSON.stringify({
      ...result, mode: resolvedMode, manifest, target: { id: target.id, name: target.name }, references,
    }, null, 2), "utf8");

    const summary = (s: ChampionshipStanding) =>
      `${s.wins}-${s.losses} (${s.weightedWinRate === null ? "n/a" : (s.weightedWinRate * 100).toFixed(1) + "%"} meta-weighted)`;
    console.log(`Exploratory: ${result.testedCandidates} tested, ${result.provisionalPromotions.length} provisional changes.`);
    console.log(result.holdout
      ? `Fresh holdout: ${result.holdout.status} (${result.holdout.reason})`
      : "Fresh holdout: not run (no challenger).");
    if (result.holdout) {
      const { base, variant } = result.holdout;
      console.log(`Holdout original: ${base.wins}-${base.losses}; challenger: ${variant.wins}-${variant.losses}.`);
    }
    console.log(`Baseline: ${summary(result.initialStanding)}`);
    console.log(`Champion: ${summary(result.championStanding)}; ${result.promotions.length} retained changes.`);
    printReferenceVerdicts([result.championStanding], references);
    console.log("");
    console.log(exported);
    return;
  }

  const standings = await runMultiSeedChampionship(
    engine,
    entrants,
    opponents,
    {
      seeds: args.seeds,
      gamesPerOpponentPerSeed: args.games,
      concurrency: args.concurrency,
      aiProfile: args.aiProfile,
      onSeedComplete: (ev) => {
        console.error(
          `  [${ev.entrantName}] seed ${ev.seedIndex + 1}/${ev.totalSeeds} (${ev.seed}): ${ev.wins}-${ev.losses}`,
        );
      },
    },
  );

  if (args.outJson) writeFileSync(args.outJson, JSON.stringify({ mode: resolvedMode, manifest, standings }, null, 2), "utf8");

  // Opponent reliability weights from scripts/calibrate-evaluator.ts, when available.
  let calibration: Record<string, number> | null = null;
  try {
    const raw = JSON.parse(readFileSync(new URL("../src/data/meta/forge-calibration.json", import.meta.url), "utf8")) as { reliability?: Record<string, number> };
    calibration = raw.reliability ?? null;
  } catch { /* no calibration file yet */ }
  console.log("\n=== MULTI-SEED CHAMPIONSHIP STANDINGS ===");
  for (let i = 0; i < standings.length; i++) {
    const s = standings[i];
    const rawPct = s.rawWinRate !== null ? `${(s.rawWinRate * 100).toFixed(1)}%` : "n/a";
    const wPct = s.weightedWinRate !== null ? `${(s.weightedWinRate * 100).toFixed(1)}%` : "n/a";
    const ci = s.ci95 ? `[${(s.ci95[0] * 100).toFixed(1)}%-${(s.ci95[1] * 100).toFixed(1)}%]` : "";
    const cal = calibration && s.weightedWinRate !== null ? calibratedWinRate(s.matchups, calibration) : null;
    const calTxt = cal !== null ? ` | Calibrated ${(cal * 100).toFixed(1)}%` : "";
    console.log(`#${i + 1} ${s.name}: ${s.wins}-${s.losses} | Weighted ${wPct}${calTxt} | Raw ${rawPct} ${ci}`);
    for (const m of s.matchups) {
      const mPct = m.winRate !== null ? `${(m.winRate * 100).toFixed(1)}%` : "withheld";
      console.log(`   vs ${m.name.padEnd(24)} (${(m.metaShare * 100).toFixed(1)}%): ${m.wins}-${m.losses} (${mPct})`);
    }
  }

  printReferenceVerdicts(standings.filter((s) => !anchorIds.has(s.id)), standings.filter((s) => anchorIds.has(s.id)));
}

function printReferenceVerdicts(candidates: ChampionshipStanding[], anchors: ChampionshipStanding[]) {
  if (!anchors.length) return;
  if (anchors.some((a) => a.weightedWinRate === null)) {
    console.log("Reference verdict: inconclusive (incomplete reference field).");
    return;
  }
  const best = anchors.reduce((a, b) => ((b.rawWinRate ?? 0) > (a.rawWinRate ?? 0) ? b : a));
  console.log(`\n=== REFERENCE VERDICTS (exploratory raw rates; best reference: ${best.name}, ${best.wins}-${best.losses}) ===`);
  for (const s of candidates) {
    if (s.weightedWinRate === null) {
      console.log(`${s.name}: inconclusive (incomplete candidate field).`);
      continue;
    }
    const cmp = compareToAnchor({ wins: s.wins, games: s.wins + s.losses }, { wins: best.wins, games: best.wins + best.losses });
    const pts = (x: number) => `${x >= 0 ? "+" : ""}${(x * 100).toFixed(1)}`;
    console.log(`${s.name}: ${pts(cmp.diff)} pts vs reference [${pts(cmp.ci95[0])}, ${pts(cmp.ci95[1])}] -> ${cmp.verdict}`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runChampionshipCli(process.argv.slice(2)).catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
