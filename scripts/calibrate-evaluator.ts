/**
 * scripts/calibrate-evaluator.ts - compare the simulation engine with real ladder results.
 *
 * Run each bundled field archetype through scripts/championship.ts with
 * `--out <dir>/<archetype id>.json`, then:
 *   npx tsx scripts/calibrate-evaluator.ts --dir <dir> [--out src/data/meta/forge-calibration.json]
 *
 * Prints how each archetype's engine win rate compares with its real ladder win
 * rate, the Spearman rank correlation, and writes per-archetype reliability weights
 * that scripts/championship.ts uses for its calibrated win rate.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { calibrate, engineFieldRates, type ArchetypeResult } from "../src/lib/engine/calibration";
import { getGauntletSnapshot } from "../src/lib/engine";

const argv = process.argv.slice(2);
const flag = (name: string, fallback?: string) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : fallback;
};
const dir = flag("--dir");
if (!dir || !existsSync(dir)) throw new Error("--dir <directory of championship JSON files named <archetype id>.json> is required");
const out = flag("--out", "src/data/meta/forge-calibration.json")!;

const snapshot = getGauntletSnapshot("bo1");
const shares: Record<string, number> = {};
const real: Record<string, number> = {};
for (const a of snapshot.archetypes as { id: string; metaShare: number; ladderWinRate?: number }[]) {
  shares[a.id] = a.metaShare;
  if (a.ladderWinRate !== undefined) real[a.id] = a.ladderWinRate;
}

const results: ArchetypeResult[] = [];
for (const file of readdirSync(dir).filter((f) => f.startsWith("bo1-") && f.endsWith(".json"))) {
  const json = JSON.parse(readFileSync(join(dir, file), "utf8")) as { standings: { matchups: { archetypeId: string; wins: number; losses: number }[] }[] };
  results.push({ deckId: file.replace(/\.json$/, ""), matchups: json.standings[0].matchups });
}

const report = calibrate(engineFieldRates(results, shares), real);
console.log("archetype".padEnd(28), "engine".padStart(7), "real".padStart(7), "gap(z)".padStart(8), "reliab".padStart(7));
for (const r of report.rows) {
  console.log(r.archetypeId.padEnd(28), (r.engineWinRate * 100).toFixed(1).padStart(6) + "%", (r.realWinRate * 100).toFixed(1).padStart(6) + "%", r.gap.toFixed(2).padStart(8), r.reliability.toFixed(2).padStart(7));
}
console.log(`Spearman rank correlation, engine vs real ladder: ${report.spearman.toFixed(2)} over ${report.rows.length} archetypes`);
writeFileSync(out, JSON.stringify({ spearman: report.spearman, reliability: Object.fromEntries(report.rows.map((r) => [r.archetypeId, Number(r.reliability.toFixed(3))])), rows: report.rows }, null, 2) + "\n");
console.log(`Wrote ${out}`);
