/**
 * regress.ts - universality regression for the deck builder.
 *
 * Picks seed cards by oracle-text predicates (never by name), builds a deck for
 * each case offline, and checks invariants that must hold for any seed:
 * legal 60/100-card mainboard, copy limits, deterministic output, invariance to
 * pool order, land count inside the size-aware band, and the interaction
 * floors. It prints the early-game surrogate metrics so changes can be compared
 * without running a game engine.
 *
 *   npx tsx scripts/regress.ts [--cards-jsonl <path>] [--only <caseId>] [--json <out>]
 */
import { playabilityReport } from "../src/lib/generator/playability";
import fs from "node:fs";
import readline from "node:readline";
import type { CardRecord, ScryfallCard } from "../src/lib/types";
import type { DeckEntry } from "../src/lib/legality";
import type { GenerateOptions } from "../src/lib/generator/types";
import { toCardRecord } from "../src/lib/scryfall";
import { generateDeck } from "../src/lib/generator/generator";
import { validateGenerationResult } from "../src/lib/generator/validation";
import { buildMetaProfile } from "../src/lib/meta/metaProfile";
import { getGauntletSnapshot } from "../src/lib/engine/gauntletField";
import { countInteraction, interactionValue } from "../src/lib/generator/interaction";
import { surrogateMetrics } from "../src/lib/generator/surrogate";

const arg = (flag: string, fallback?: string) => { const i = process.argv.indexOf(flag); return i >= 0 ? process.argv[i + 1] : fallback; };
const JSONL = arg("--cards-jsonl", "/home/user/workspace/etf_runtime/downloads/oracle_cards.jsonl")!;
const ONLY = arg("--only");
const JSON_OUT = arg("--json");

interface Case {
  id: string;
  format: "standard" | "commander";
  archetype: string;
  describe: string;
  /** Picks the seed(s) from the format pool by rules text and type line only. */
  pick: (pool: CardRecord[]) => CardRecord[];
}

const text = (c: CardRecord) => (c.oracleText ?? "").toLowerCase();
const colors = (c: CardRecord) => JSON.parse(c.colorsJson || "[]") as string[];
const identity = (c: CardRecord) => JSON.parse(c.colorIdentityJson || "[]") as string[];
const best = (cards: CardRecord[]) => [...cards].sort((a, b) => (b.priceUsd ?? 0) - (a.priceUsd ?? 0) || a.oracleId.localeCompare(b.oracleId))[0];
const mono = (c: CardRecord, color: string) => colors(c).length === 1 && colors(c)[0] === color;

const CASES: Case[] = [
  { id: "mono-red-aggro", format: "standard", archetype: "Aggro", describe: "one-mana haste creature", pick: (p) => [best(p.filter((c) => mono(c, "R") && c.cmc === 1 && c.typeLine.includes("Creature") && text(c).includes("haste")))] },
  { id: "mono-green-ramp", format: "standard", archetype: "Ramp", describe: "green creature mana value 6+", pick: (p) => [best(p.filter((c) => mono(c, "G") && c.cmc >= 6 && c.typeLine.includes("Creature")))] },
  { id: "dragon-tribal", format: "standard", archetype: "Midrange", describe: "Dragon with flying, mana value 4-6", pick: (p) => [best(p.filter((c) => c.typeLine.includes("Dragon") && c.cmc >= 4 && c.cmc <= 6 && text(c).includes("flying")))] },
  { id: "wu-control", format: "standard", archetype: "Control", describe: "counterspell plus a creature wrath", pick: (p) => [best(p.filter((c) => mono(c, "U") && /counter target spell/.test(text(c)) && c.cmc <= 3)), best(p.filter((c) => mono(c, "W") && /destroy all creatures/.test(text(c))))] },
  { id: "spells-matter", format: "standard", archetype: "Tempo", describe: "payoff for casting instants and sorceries", pick: (p) => [best(p.filter((c) => c.typeLine.includes("Creature") && /whenever you cast an instant or sorcery/.test(text(c)) && colors(c).length <= 2 && colors(c).length > 0))] },
  { id: "sacrifice-engine", format: "standard", archetype: "Midrange", describe: "black sacrifice outlet", pick: (p) => [best(p.filter((c) => mono(c, "B") && /sacrifice (?:another|a) creature:/.test(text(c)) && !c.typeLine.includes("Land")))] },
  { id: "go-wide-tokens", format: "standard", archetype: "Aggro", describe: "white token maker with anthem", pick: (p) => [best(p.filter((c) => mono(c, "W") && /create (?:two|three|x|a) [^.]*1\/1/.test(text(c)) && c.cmc <= 4))] },
  { id: "commander-legend", format: "commander", archetype: "Midrange", describe: "legendary creature, two colours, mana value 4", pick: (p) => [best(p.filter((c) => c.typeLine.startsWith("Legendary Creature") && c.cmc === 4 && identity(c).length === 2))] },
];

async function load(): Promise<{ standard: CardRecord[]; profile: CardRecord[]; commander: CardRecord[] }> {
  const standard: CardRecord[] = [], profile: CardRecord[] = [], commander: CardRecord[] = [];
  const rl = readline.createInterface({ input: fs.createReadStream(JSONL) });
  const at = new Date(0).toISOString();
  for await (const line of rl) {
    if (!line.trim()) continue;
    const raw = JSON.parse(line) as ScryfallCard;
    if (raw.legalities?.standard === "legal") profile.push(toCardRecord(raw, at));
    if (raw.legalities?.standard === "legal" && raw.arena_id && (!raw.games || raw.games.includes("arena"))) standard.push(toCardRecord(raw, at));
    if (raw.legalities?.commander === "legal" && !raw.set_type?.match(/funny|token|memorabilia/)) commander.push(toCardRecord(raw, at));
  }
  return { standard, profile, commander };
}

function signature(entries: DeckEntry[]): string {
  return entries.filter((e) => e.board === "main").map((e) => `${e.card.oracleId}x${e.quantity}`).sort().join("|");
}

const { standard, profile, commander } = await load();
const metaProfile = buildMetaProfile(getGauntletSnapshot("bo1"), profile) ?? undefined;
const rows: Record<string, unknown>[] = [];
let failures = 0;

for (const c of CASES.filter((x) => !ONLY || x.id === ONLY)) {
  const pool = c.format === "commander" ? commander : standard;
  const seeds = c.pick(pool).filter(Boolean);
  const started = Date.now();
  if (seeds.length === 0) { console.log(`${c.id}: SKIP no card matches (${c.describe})`); continue; }
  const cols = [...new Set(seeds.flatMap((s) => (c.format === "commander" ? identity(s) : colors(s))))];
  const options: GenerateOptions = {
    engine: "offline", format: c.format, archetype: c.archetype, colors: cols,
    focusEntries: seeds.map((card) => ({ card, quantity: c.format === "commander" ? 1 : 4, board: "main" as const })),
    ...(c.format === "standard" && metaProfile ? { metaProfile } : {}),
  };
  const run = (cards: CardRecord[], o: GenerateOptions) => generateDeck(o, cards);
  const a = run(pool, options);
  const b = run(pool, options);
  // Order invariance: the same pool in reverse order must give the same deck, so
  // ties are broken by stable ids, never by input order. (Card names are not
  // scrambled: competitive-power and combo data are legitimately joined by name.)
  const d = run([...pool].reverse(), options);

  const main = a.entries.filter((e) => e.board === "main");
  const size = main.reduce((s, e) => s + e.quantity, 0);
  const lands = main.filter((e) => e.card.typeLine.includes("Land")).reduce((s, e) => s + e.quantity, 0);
  const valid = validateGenerationResult(a.entries, options);
  const inter = countInteraction(a.entries);
  const sur = a.diagnostics.surrogate ?? surrogateMetrics(a.entries);
  const play = playabilityReport(a.entries, { archetype: options.archetype, deckSize: size, isAnswer: (card) => interactionValue(card) > 0, locked: new Set(seeds.map((x) => x.oracleId)) });
  const target = c.format === "commander" ? 100 : 60;
  const landBand: [number, number] = c.format === "commander" ? [30, 42] : [20, 26];
  const checks: Record<string, boolean> = {
    legal: valid.legal,
    size: size === target,
    landsInBand: lands >= landBand[0] && lands <= landBand[1],
    deterministic: signature(a.entries) === signature(b.entries),
    orderInvariant: signature(a.entries) === signature(d.entries),
    seedsKept: seeds.every((s) => main.some((e) => e.card.oracleId === s.oracleId)),
    ...(c.format === "commander" ? {} : {
      narrowAnswersCapped: play.narrowAnswerCopies <= 4,
      noFodderChaff: play.chaffShare <= 0.1,
      noOrphanOneOfs: play.orphanOneOfs === 0,
    }),
  };
  if (!checks.orderInvariant) {
    const count = (list: DeckEntry[]) => new Map(list.filter((e) => e.board === "main").map((e) => [e.card.oracleId, e.quantity]));
    const x = count(a.entries), y = count(d.entries);
    const byId = new Map(pool.map((card) => [card.oracleId, card.name]));
    const diff = [...new Set([...x.keys(), ...y.keys()])].filter((id) => x.get(id) !== y.get(id)).map((id) => `${byId.get(id)}: ${x.get(id) ?? 0} vs ${y.get(id) ?? 0}`);
    console.log(`  order-variance: ${diff.join("; ")}`);
  }
  const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([k]) => k);
  if (failed.length) failures++;
  rows.push({ id: c.id, seeds: seeds.map((s) => s.name), size, lands, interaction: inter, surrogate: sur, checks, violations: valid.violations.map((v) => v.message) });
  console.log(`${failed.length ? "FAIL" : "ok  "} ${c.id.padEnd(17)} seeds=${seeds.map((s) => s.name).join(" + ")} size=${size} lands=${lands} interaction=${inter.total}/${inter.cheap}/${inter.instant}/${inter.sweeper} T2play=${(sur.playByTurn2 * 100).toFixed(0)}% mana=${(sur.manaEfficiency * 100).toFixed(0)}% stumble=${(sur.stumbleRate * 100).toFixed(0)}% ans4=${(sur.answerByTurn4 * 100).toFixed(0)}% ${failed.length ? "failed=" + failed.join(",") : ""} (${((Date.now() - started) / 1000).toFixed(0)}s)`);
}
if (JSON_OUT) fs.writeFileSync(JSON_OUT, JSON.stringify(rows, null, 2));
console.log(failures === 0 ? "All regression cases passed." : `${failures} case(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
