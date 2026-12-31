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

import { createReadStream, appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import * as readline from "node:readline";
import { calibratedWinRate } from "../src/lib/engine/calibration";
import { compareToAnchor } from "../src/lib/engine/sequential";
import { parseDecklistText } from "../src/lib/deckParser";
import { exportArena } from "../src/lib/deckExporter";
import {
  DEFAULT_CHAMPIONSHIP_SEEDS,
  optimizeDeckChampionship,
  runMultiSeedChampionship,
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
import type { SimulationRun } from "../src/lib/engine/types";
import type { CardRecord } from "../src/lib/types";
import type { DeckEntry } from "../src/lib/legality";

interface CliArgs {
  deckPaths: string[];
  /** Proven reference lists; every other deck is reported relative to the best of these. */
  anchorPaths: string[];
  mode: GauntletMode;
  format: string;
  opponents: number;
  seeds: number[];
  games: number;
  concurrency: number;
  aiProfile: string;
  cachePath: string | null;
  optimize: boolean;
  /** Card names the optimizer must never cut (the deck's seeds). */
  protect: string[];
  maxRounds: number;
  candidatesPerRound: number;
  cardsJsonl?: string;
  outJson?: string;
  exportPath?: string;
  engineUrl: string;
  engineOrigin: string;
  engineToken?: string;
}

function parseArgs(argv: string[]): CliArgs {
  const deckPaths: string[] = [];
  const anchorPaths: string[] = [];
  let mode: GauntletMode = "auto";
  let format = "standard";
  let opponents = 8;
  let seeds: number[] = [...DEFAULT_CHAMPIONSHIP_SEEDS];
  let games = 8;
  let concurrency = 2;
  let aiProfile = "Default";
  let cachePath: string | null = null;
  let optimize = false;
  const protect: string[] = [];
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
      if (!v) throw new Error(`Missing value for ${a}`);
      return v;
    };
    if (a === "--deck" || a === "-d") deckPaths.push(next());
    else if (a === "--anchor") {
      const p = next();
      anchorPaths.push(p);
      deckPaths.push(p);
    }
    else if (a === "--mode" || a === "-m") {
      const m = next().toLowerCase();
      if (m !== "auto" && m !== "bo1" && m !== "bo3") throw new Error(`Invalid --mode ${m}`);
      mode = m;
    } else if (a === "--format") format = next().toLowerCase();
    else if (a === "--opponents") opponents = Math.max(1, Number(next()));
    else if (a === "--games") games = Math.max(1, Number(next()));
    else if (a === "--concurrency") concurrency = Math.max(1, Number(next()));
    else if (a === "--ai-profile") aiProfile = next();
    else if (a === "--cache") cachePath = next();
    else if (a === "--seeds") {
      const raw = next();
      if (raw.includes(",")) {
        seeds = raw.split(",").map((x) => Number(x.trim())).filter((n) => Number.isFinite(n));
      } else {
        const count = Math.max(1, Number(raw));
        seeds = Array.from({ length: count }, (_, idx) => DEFAULT_CHAMPIONSHIP_SEEDS[idx] ?? (20260000 + idx * 9973));
      }
    } else if (a === "--optimize") optimize = true;
    else if (a === "--protect") protect.push(next().toLowerCase());
    else if (a === "--rounds") maxRounds = Math.max(1, Number(next()));
    else if (a === "--candidates") candidatesPerRound = Math.max(1, Number(next()));
    else if (a === "--cards-jsonl") cardsJsonl = next();
    else if (a === "--out") outJson = next();
    else if (a === "--export") exportPath = next();
    else if (a === "--url") engineUrl = next();
    else if (a === "--origin") engineOrigin = next();
    else if (a === "--token") engineToken = next();
    else if (a === "--help" || a === "-h") {
      printUsage();
      process.exit(0);
    }
  }

  if (deckPaths.length === 0) {
    printUsage();
    process.exit(2);
  }
  return {
    deckPaths,
    anchorPaths,
    mode,
    format,
    opponents,
    seeds,
    games,
    concurrency,
    aiProfile,
    cachePath,
    optimize,
    protect,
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
      "  --opponents <n>         Top N metagame opponents by share (default: 8)",
      "  --seeds <n|s1,s2,...>   Number of deterministic RNG seeds or comma list (default: 4)",
      "  --games <n>             Games per opponent per seed (default: 8)",
      "  --concurrency <n>       Parallel Forge jobs (default: 2)",
      "  --optimize              Run multi-round coupled-package + counter championship optimizer",
      "  --protect <card name>   Never cut this card with --optimize (repeatable; use for the deck's seeds)",
      "  --rounds <n>            Max optimization rounds with --optimize (default: 2)",
      "  --candidates <n>        Candidates screened per round with --optimize (default: 4)",
      "  --cards-jsonl <path>    Scryfall Oracle JSONL path (recommended for --optimize / Arena set codes)",
      "  --export <path>         Write winning decklist in verified MTG Arena format",
      "  --anchor <path>         Proven reference list of the same archetype; decks are judged by their gap to it",
      "  --out <path>            Write full JSON standings report",
    ].join("\n"),
  );
}

interface RawScryfallCard {
  layout?: string;
  id: string;
  oracle_id?: string;
  name: string;
  mana_cost?: string;
  cmc?: number;
  type_line?: string;
  oracle_text?: string;
  colors?: string[];
  color_identity?: string[];
  keywords?: string[];
  legalities?: Record<string, string>;
  rarity?: string;
  set?: string;
  collector_number?: string;
  arena_id?: number;
  games?: string[];
  released_at?: string;
  card_faces?: Array<{ name?: string; mana_cost?: string; type_line?: string; oracle_text?: string; colors?: string[] }>;
}

function rawToCardRecord(raw: RawScryfallCard): CardRecord {
  const f0 = raw.card_faces?.[0];
  const oracleText =
    raw.oracle_text ??
    (raw.card_faces ? raw.card_faces.map((f) => f.oracle_text ?? "").filter(Boolean).join("\n//\n") : "");
  const legalities = raw.legalities ?? { standard: "legal" };
  return {
    id: raw.id,
    oracleId: raw.oracle_id ?? `synthetic:${raw.name.toLowerCase()}`,
    name: raw.name,
    lang: "en",
    layout: raw.card_faces && raw.card_faces.length > 1 ? "modal_dfc" : "normal",
    cardFacesJson: raw.card_faces ? JSON.stringify(raw.card_faces) : null,
    manaCost: raw.mana_cost ?? f0?.mana_cost ?? "",
    cmc: raw.cmc ?? 0,
    colorsJson: JSON.stringify(raw.colors ?? f0?.colors ?? []),
    colorIdentityJson: JSON.stringify(raw.color_identity ?? []),
    typeLine: raw.type_line ?? f0?.type_line ?? "Card",
    oracleText,
    keywordsJson: JSON.stringify(raw.keywords ?? []),
    power: null,
    toughness: null,
    loyalty: null,
    producedManaJson: "[]",
    legalityStandard: legalities.standard ?? null,
    legalityFuture: legalities.future ?? null,
    bannedInStandard: legalities.standard === "banned" ? 1 : 0,
    legalitiesJson: JSON.stringify(legalities),
    gamesJson: raw.games ? JSON.stringify(raw.games) : undefined,
    arenaId: typeof raw.arena_id === "number" ? raw.arena_id : null,
    releasedAt: raw.released_at ?? null,
    setCode: (raw.set ?? "").toUpperCase(),
    setName: (raw.set ?? "").toUpperCase(),
    setType: null,
    collectorNumber: raw.collector_number ?? null,
    rarity: raw.rarity ?? "rare",
    imageNormal: null,
    priceUsd: null,
    priceUsdFoil: null,
    priceEur: null,
    edhrecRank: null,
    gameChanger: 0,
    flavorText: null,
    artist: null,
    searchText: raw.name.toLowerCase(),
    importedAt: new Date().toISOString(),
  };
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

async function loadCardIndex(
  jsonlPath: string | undefined,
  format: string,
): Promise<{ byName: Map<string, CardRecord>; formatPool: CardRecord[] }> {
  const byName = new Map<string, CardRecord>();
  const formatPool: CardRecord[] = [];
  if (!jsonlPath || !existsSync(jsonlPath)) return { byName, formatPool };

  const todayIso = new Date().toISOString().slice(0, 10);
  const rl = readline.createInterface({ input: createReadStream(jsonlPath), crlfDelay: Infinity });
  for await (const line of rl) {
    // Accept JSONL and Scryfall's bulk array file (one card per line, trailing commas).
    const row = line.trim().replace(/,$/, "");
    if (!row || row === "[" || row === "]") continue;
    let raw: RawScryfallCard;
    try {
      raw = JSON.parse(row) as RawScryfallCard;
    } catch {
      continue;
    }
    if (!raw?.name) continue;
    // Bulk files also hold art cards, tokens and emblems that share real card names.
    if (/^(?:art_series|token|double_faced_token|emblem|vanguard|scheme|planar)$/.test(raw.layout ?? "")) continue;
    const rec = rawToCardRecord(raw);
    const prev = byName.get(rec.name);
    // Prefer active MTG Arena released printings with numeric collector numbers
    const recGood =
      rec.arenaId !== null &&
      rec.collectorNumber &&
      /^\d+$/.test(rec.collectorNumber) &&
      (!rec.releasedAt || rec.releasedAt <= todayIso);
    if (!prev || recGood) {
      byName.set(rec.name, rec);
      const front = rec.name.split(" // ")[0];
      // A front-face alias never replaces a card that really has that name.
      const held = byName.get(front);
      if (front !== rec.name && (!held || held.name !== front)) byName.set(front, rec);
    }
  }
  const seenOracle = new Set<string>();
  for (const rec of byName.values()) {
    if (seenOracle.has(rec.oracleId)) continue;
    const leg = rec.legalitiesJson ? (JSON.parse(rec.legalitiesJson) as Record<string, string>) : {};
    if (leg[format] === "legal") {
      seenOracle.add(rec.oracleId);
      formatPool.push(rec);
    }
  }
  return { byName, formatPool };
}

function parseDeckNameHeader(raw: string, fallbackPath: string): string {
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (/^name\s+/i.test(trimmed)) return trimmed.replace(/^name\s+/i, "").trim();
  }
  return basename(fallbackPath).replace(/\.[^.]+$/, "");
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const originFetch: typeof fetch = (input, init) => {
    const headers = new Headers(init?.headers);
    if (!headers.has("Origin")) headers.set("Origin", args.engineOrigin);
    return fetch(input, { ...init, headers });
  };

  let token = args.engineToken;
  let engineId: "forge" = "forge";
  if (!token) {
    const session = await fetchEngineSession(args.engineUrl, originFetch);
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
  const engine = args.cachePath ? withRunCache(rawEngine, persisting) : rawEngine;

  const { byName, formatPool } = await loadCardIndex(args.cardsJsonl, args.format);
  const lookup = async (names: string[]): Promise<CardRecord[]> =>
    names.map((n) => byName.get(n) ?? byName.get(n.split(" // ")[0]) ?? syntheticCard(n));

  const parsedEntrants = args.deckPaths.map((p, idx) => {
    const raw = readFileSync(p, "utf8");
    const parsed = parseDecklistText(raw);
    if (parsed.mainboard.length === 0) throw new Error(`No mainboard cards parsed in ${p}`);
    const name = parseDeckNameHeader(raw, p);
    const resolveBoard = (rows: typeof parsed.mainboard, board: "main" | "side"): DeckEntry[] =>
      rows.map((r) => {
        const found = byName.get(r.cardName) ?? byName.get(r.cardName.split(" // ")[0]);
        const card = found ?? syntheticCard(r.cardName, r.setCode, r.collectorNumber);
        return { quantity: r.quantity, card, board };
      });
    const main = resolveBoard(parsed.mainboard, "main");
    const side = resolveBoard(parsed.sideboard, "side");
    return { id: `deck-${idx + 1}`, name, main, side };
  });

  const sideCount = parsedEntrants[0].side.reduce((n, e) => n + e.quantity, 0);
  const resolvedMode = resolveGauntletMode(args.mode, sideCount > 0);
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

  console.error(
    `Field: ${resolvedMode === "bo1" ? "MTG Arena Standard Bo1" : "Traditional Standard Bo3"} (${opponents.length} archetypes, ${args.seeds.length} seeds x ${args.games} games/matchup)`,
  );

  if (args.optimize) {
    if (formatPool.length === 0) {
      throw new Error("--optimize requires --cards-jsonl <oracle_cards.jsonl> so candidate discovery has full Oracle rules text.");
    }
    const target = parsedEntrants[0];
    const protectedEntries = args.protect.map((name) => {
      const hit = target.main.find((e) => e.card.name.toLowerCase() === name);
      if (!hit) throw new Error(`--protect "${name}" is not in the mainboard.`);
      return hit.card.oracleId;
    });
    const result = await optimizeDeckChampionship({
      engine,
      deckName: target.name,
      main: target.main,
      side: target.side,
      format: args.format,
      cardPool: formatPool,
      protect: new Set(protectedEntries),
      opponents,
      maxRounds: args.maxRounds,
      candidatesPerRound: args.candidatesPerRound,
      confirmSeeds: args.seeds,
      gamesPerOpponentPerSeed: args.games,
      concurrency: args.concurrency,
      aiProfile: args.aiProfile,
      onProgress: (msg) => console.error(msg),
    });

    const exported = exportArena({
      name: target.name,
      mainboard: result.championMain.map((e) => ({ quantity: e.quantity, card: e.card })),
      sideboard: target.side.map((e) => ({ quantity: e.quantity, card: e.card })),
    });
    if (args.exportPath) writeFileSync(args.exportPath, `${exported}\n`, "utf8");
    if (args.outJson) writeFileSync(args.outJson, JSON.stringify(result, null, 2), "utf8");

    const bWr = ((result.initialStanding.weightedWinRate ?? 0) * 100).toFixed(1);
    const cWr = ((result.championStanding.weightedWinRate ?? 0) * 100).toFixed(1);
    console.log(`Baseline: ${result.initialStanding.wins}-${result.initialStanding.losses} (${bWr}% meta-weighted)`);
    console.log(`Champion: ${result.championStanding.wins}-${result.championStanding.losses} (${cWr}% meta-weighted, ${result.promotions.length} promotions)`);
    if (result.verification) {
      const { original, champion, lift, held } = result.verification;
      console.log(`Held-out check: original ${original.wins}-${original.losses}, optimized ${champion.wins}-${champion.losses} (${(lift.diff * 100).toFixed(1)} pts, z ${lift.z.toFixed(2)})${held ? "" : "; original kept"}`);
    }
    console.log("");
    console.log(exported);
    return;
  }

  const standings = await runMultiSeedChampionship(
    engine,
    parsedEntrants.map((e) => ({
      id: e.id,
      name: e.name,
      deck: toEngineDeck({
        name: e.name,
        mainboard: e.main.map((x) => ({ quantity: x.quantity, card: x.card })),
        sideboard: e.side.map((x) => ({ quantity: x.quantity, card: x.card })),
      }),
    })),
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

  if (args.outJson) writeFileSync(args.outJson, JSON.stringify({ mode: resolvedMode, standings }, null, 2), "utf8");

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
    const cal = calibration ? calibratedWinRate(s.matchups, calibration) : null;
    const calTxt = cal !== null ? ` | Calibrated ${(cal * 100).toFixed(1)}%` : "";
    console.log(`#${i + 1} ${s.name}: ${s.wins}-${s.losses} | Weighted ${wPct}${calTxt} | Raw ${rawPct} ${ci}`);
    for (const m of s.matchups) {
      const mPct = m.winRate !== null ? `${(m.winRate * 100).toFixed(1)}%` : "withheld";
      console.log(`   vs ${m.name.padEnd(24)} (${(m.metaShare * 100).toFixed(1)}%): ${m.wins}-${m.losses} (${mPct})`);
    }
  }

  // Reference-anchored verdicts: the engine's absolute win rate carries its pilot bias,
  // so each deck is judged by its gap to the best proven list that played the same games.
  const anchorIds = new Set(args.deckPaths.map((p, idx) => (args.anchorPaths.includes(p) ? `deck-${idx + 1}` : "")).filter(Boolean));
  const anchors = standings.filter((s) => anchorIds.has(s.id));
  if (anchors.length > 0) {
    const best = anchors.reduce((a, b) => ((b.rawWinRate ?? 0) > (a.rawWinRate ?? 0) ? b : a));
    console.log(`\n=== REFERENCE VERDICTS (best reference: ${best.name}, ${best.wins}-${best.losses}) ===`);
    for (const s of standings) {
      if (anchorIds.has(s.id)) continue;
      const cmp = compareToAnchor({ wins: s.wins, games: s.wins + s.losses }, { wins: best.wins, games: best.wins + best.losses });
      const pts = (x: number) => `${x >= 0 ? "+" : ""}${(x * 100).toFixed(1)}`;
      console.log(`${s.name}: ${pts(cmp.diff)} pts vs reference [${pts(cmp.ci95[0])}, ${pts(cmp.ci95[1])}] -> ${cmp.verdict}`);
    }
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
