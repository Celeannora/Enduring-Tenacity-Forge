/**
 * Validate the deck fitness model against observed ladder win rates.
 * Scores every bundled field deck (leaving itself out of its own field) and
 * reports the Spearman rank correlation of the model, and of each component on
 * its own, against the real win rates. Positive controls for the generator:
 * if proven decks score badly, the model is wrong.
 *
 * Usage: npx tsx scripts/validate-fitness.ts [--cards-jsonl path] [--mode bo1|bo3]
 */
import fs from "node:fs";
import readline from "node:readline";
import { toCardRecord } from "../src/lib/scryfall";
import type { CardRecord, ScryfallCard } from "../src/lib/types";
import { getGauntletSnapshot } from "../src/lib/engine/gauntletField";
import { resolveFieldDecks, type FieldDeckSource } from "../src/lib/meta/fieldDecks";
import { buildFieldProfiles, deckFitness } from "../src/lib/generator/fitness";
import { spearman } from "../src/lib/engine/calibration";
import { pairing } from "../src/lib/generator/matchupModel";

const arg = (k: string, d: string) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const JSONL = arg("--cards-jsonl", "/home/user/workspace/etf_runtime/downloads/oracle_cards.jsonl");
const mode = arg("--mode", "bo1") as "bo1" | "bo3";

const cards: CardRecord[] = [];
const rl = readline.createInterface({ input: fs.createReadStream(JSONL) });
for await (const line of rl) {
  if (!line.trim()) continue;
  const raw = JSON.parse(line) as ScryfallCard;
  if (raw.legalities?.standard === "legal") cards.push(toCardRecord(raw, new Date(0).toISOString()));
}
const snapshot = getGauntletSnapshot(mode);
const decks = resolveFieldDecks(snapshot.archetypes as unknown as FieldDeckSource[], cards).filter((d) => d.ladderWinRate !== undefined);
const field = buildFieldProfiles(decks);
const rows = decks.map((d) => {
  const r = deckFitness(d.entries, { field, excludeId: d.id, trials: 400, seed: 11 });
  return { name: d.name, ladder: d.ladderWinRate as number, total: r.total, base: r.base, spread: r.total - r.base, issues: r.playability.issues.length, kill: r.goldfish.meanKillTurn };
});
console.log("deck".padEnd(26), "ladder  model   base   spread issues kill");
for (const r of rows.sort((a, b) => b.ladder - a.ladder)) console.log(r.name.padEnd(26), (r.ladder * 100).toFixed(1).padStart(5), (r.total * 100).toFixed(1).padStart(7), (r.base * 100).toFixed(1).padStart(6), (r.spread * 100).toFixed(1).padStart(7), String(r.issues).padStart(6), r.kill.toFixed(1).padStart(5));
const ladder = rows.map((r) => r.ladder);
const rho = (xs: number[]) => spearman(xs, ladder).toFixed(2);
console.log(`\nSpearman vs ladder over ${rows.length} decks: model ${rho(rows.map((r) => r.total))} | base only ${rho(rows.map((r) => r.base))} | matchup spread only ${rho(rows.map((r) => r.spread))} | fewer issues ${rho(rows.map((r) => -r.issues))} | faster kill ${rho(rows.map((r) => -r.kill))}`);

// Sensitivity: does fitness fall when a proven deck is deliberately broken?
import type { DeckEntry } from "../src/lib/legality";
const isLand = (e: DeckEntry) => e.card.typeLine.includes("Land");
const clone = (es: DeckEntry[]) => es.map((e) => ({ ...e }));
function shift(es: DeckEntry[], lands: number): DeckEntry[] {
  const out = clone(es);
  let remaining = Math.abs(lands);
  const pool = out.filter((e) => (lands < 0 ? isLand(e) : !isLand(e) && e.quantity > 0)).sort((a, b) => (lands < 0 ? 0 : a.card.cmc - b.card.cmc) || b.quantity - a.quantity);
  while (remaining > 0 && pool.length) {
    const e = pool.find((x) => x.quantity > 0 && (lands > 0 || !x.card.typeLine.includes("Basic") || true));
    if (!e) break;
    e.quantity -= 1; remaining -= 1;
  }
  const target = lands < 0
    ? out.filter((e) => !isLand(e)).sort((a, b) => b.card.cmc - a.card.cmc)[0]
    : out.filter((e) => isLand(e) && e.card.typeLine.includes("Basic")).sort((a, b) => b.quantity - a.quantity)[0];
  if (target) target.quantity += Math.abs(lands);
  return out.filter((e) => e.quantity > 0);
}
const defects: Array<[string, (es: DeckEntry[]) => DeckEntry[]]> = [
  ["5 fewer lands", (es) => shift(es, -5)],
  ["5 extra lands", (es) => shift(es, 5)],
];
for (const [label, fn] of defects) {
  let drops = 0;
  for (const d of decks) {
    const a = deckFitness(d.entries, { field, excludeId: d.id, trials: 400, seed: 11 }).total;
    const b = deckFitness(fn(d.entries), { field, excludeId: d.id, trials: 400, seed: 11 }).total;
    if (b < a) drops++;
  }
  console.log(`Sensitivity "${label}": fitness fell in ${drops}/${decks.length} proven decks`);
}

// Pairwise check: does the matchup model agree with the report's directional matchup notes?
{
  const edges = ((snapshot as unknown as { matchupEdges?: Array<{ winner: string; loser: string; strength: string }> }).matchupEdges) ?? [];
  const prof = new Map(field.map((f) => [f.id, f.profile]));
  let agree = 0, total = 0;
  const wrong: string[] = [];
  for (const e of edges) {
    const a = prof.get(e.winner), b = prof.get(e.loser);
    if (!a || !b) continue;
    total++;
    if (pairing(a, b) > 0) agree++; else wrong.push(`${e.winner.replace("bo1-", "")} > ${e.loser.replace("bo1-", "")}`);
  }
  console.log(`Matchup direction agreement with report notes: ${agree}/${total}` + (wrong.length ? `; disagreements: ${wrong.join(", ")}` : ""));
}
