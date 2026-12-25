/**
 * Score Arena-format deck lists with the deck fitness model: modelled field win
 * rate, goldfish execution metrics, playability issues and per-archetype matchups.
 * Usage: npx tsx scripts/score-deck.ts deck1.txt [deck2.txt ...] [--cards-jsonl path]
 */
import fs from "node:fs";
import readline from "node:readline";
import { toCardRecord } from "../src/lib/scryfall";
import type { CardRecord, ScryfallCard } from "../src/lib/types";
import type { DeckEntry } from "../src/lib/legality";
import { getGauntletSnapshot } from "../src/lib/engine/gauntletField";
import { resolveFieldDecks, type FieldDeckSource } from "../src/lib/meta/fieldDecks";
import { buildFieldProfiles, deckFitness } from "../src/lib/generator/fitness";

const args = process.argv.slice(2);
const ji = args.indexOf("--cards-jsonl");
const JSONL = ji >= 0 ? args[ji + 1] : "/home/user/workspace/etf_runtime/downloads/oracle_cards.jsonl";
const files = args.filter((a, i) => !a.startsWith("--") && (ji < 0 || (i !== ji + 1)));

const byName = new Map<string, CardRecord>();
const cards: CardRecord[] = [];
const rl = readline.createInterface({ input: fs.createReadStream(JSONL) });
for await (const line of rl) {
  if (!line.trim()) continue;
  const raw = JSON.parse(line) as ScryfallCard;
  if (raw.legalities?.standard !== "legal") continue;
  const c = toCardRecord(raw, new Date(0).toISOString());
  cards.push(c);
  byName.set(c.name.toLowerCase(), c);
  const front = c.name.split(" // ")[0].toLowerCase();
  if (!byName.has(front)) byName.set(front, c);
}
const field = buildFieldProfiles(resolveFieldDecks(getGauntletSnapshot("bo1").archetypes as unknown as FieldDeckSource[], cards));
for (const file of files) {
  const entries: DeckEntry[] = [];
  let inSide = false;
  for (const raw of fs.readFileSync(file, "utf8").split("\n")) {
    const line = raw.trim();
    if (/^sideboard$/i.test(line)) inSide = true;
    const m = /^(\d+) (.+?)(?: \([A-Z0-9]+\) \S+)?$/.exec(line);
    if (!m || inSide) continue;
    const card = byName.get(m[2].toLowerCase());
    if (card) entries.push({ card, quantity: Number(m[1]), board: "main" });
  }
  const r = deckFitness(entries, { field, trials: 1000, seed: 3 });
  const g = r.goldfish;
  console.log(`\n${file}`);
  console.log(`  modelled field win rate ${(r.total * 100).toFixed(1)}% (base ${(r.base * 100).toFixed(1)}%)`);
  console.log(`  goldfish: kill T${g.meanKillTurn.toFixed(1)}, screw ${(g.screwRate * 100).toFixed(0)}%, colour screw ${(g.colourScrewRate * 100).toFixed(0)}%, flood ${(g.floodRate * 100).toFixed(0)}%, do-nothing ${(g.doNothingRate * 100).toFixed(0)}%, functional ${(g.functionalRate * 100).toFixed(0)}%` + (g.planByTurn6 !== null ? `, plan by T6 ${(g.planByTurn6 * 100).toFixed(0)}%` : ""));
  console.log(`  playability: ${r.playability.issues.join("; ") || "no issues"}`);
  console.log("  matchups: " + r.matchups.map((m) => `${m.name} ${(m.winRate * 100).toFixed(0)}%`).join(", "));
}
