/**
 * Fit the matchup model to the directional matchup notes bundled with the
 * metagame snapshot and write src/data/meta/matchup-weights.json.
 * Usage: npx tsx scripts/fit-matchups.ts [--cards-jsonl path]
 */
import fs from "node:fs";
import readline from "node:readline";
import { toCardRecord } from "../src/lib/scryfall";
import type { CardRecord, ScryfallCard } from "../src/lib/types";
import { getGauntletSnapshot } from "../src/lib/engine/gauntletField";
import { resolveFieldDecks, type FieldDeckSource } from "../src/lib/meta/fieldDecks";
import { buildFieldProfiles } from "../src/lib/generator/fitness";
import { fitMatchupWeights, type LabelledPair } from "../src/lib/generator/matchupFit";

const i = process.argv.indexOf("--cards-jsonl");
const JSONL = i > 0 ? process.argv[i + 1] : "/home/user/workspace/etf_runtime/downloads/oracle_cards.jsonl";
const cards: CardRecord[] = [];
for await (const line of readline.createInterface({ input: fs.createReadStream(JSONL) })) {
  if (!line.trim()) continue;
  const raw = JSON.parse(line) as ScryfallCard;
  if (raw.legalities?.standard === "legal") cards.push(toCardRecord(raw, new Date(0).toISOString()));
}
const snapshot = getGauntletSnapshot("bo1") as unknown as { archetypes: FieldDeckSource[]; matchupEdges: Array<{ winner: string; loser: string; strength: string }> };
const field = buildFieldProfiles(resolveFieldDecks(snapshot.archetypes, cards), 300);
const prof = new Map(field.map((f) => [f.id, f.profile]));
const pairs: LabelledPair[] = [];
for (const e of snapshot.matchupEdges) {
  const w = prof.get(e.winner), l = prof.get(e.loser);
  if (w && l) pairs.push({ winner: w, loser: l, weight: e.strength === "slight" ? 0.5 : 1 });
}
const fit = fitMatchupWeights(pairs);
console.log(`pairs ${fit.pairs}, lambda ${fit.lambda}, leave-one-out direction accuracy ${(fit.looAccuracy * 100).toFixed(0)}% (coin flip 50%)`);
fit.features.forEach((f, k) => console.log(`  ${f.padEnd(15)} ${fit.weights[k].toFixed(2)}`));
fs.writeFileSync(new URL("../src/data/meta/matchup-weights.json", import.meta.url), JSON.stringify(fit, null, 2) + "\n");
