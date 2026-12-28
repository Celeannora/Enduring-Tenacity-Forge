/** Synthetic complete-search controls. See docs/promotion-benchmark.md. */
import { pathToFileURL } from "node:url";
import { DEFAULT_AUTOLOOP, runAutoLoop } from "../src/lib/autoloop/autoloop";
import { measurementFromMatchups } from "../src/lib/autoloop/promotion";
import { wilsonInterval } from "../src/lib/engine/stats";
import { mulberry32 } from "../src/lib/handSimulator";

const opponents = 8;
const seeds = { search: 123456, incumbent: 345678, challenger: 567890, position: 765432, audit: 987654 };
const auditGames = 8000;
const opts = { ...DEFAULT_AUTOLOOP, target: 0.95, validationGames: 600 };
const gates = { maxNull: 0.05, minRecovery: 0.80 };
// Historical default keepZ=0.674, without a final challenge. Never used by the gates.
const frozenBaseline = {
  revision: "9e0a010fd026601bd8dd70fd21dafd68c6999e5c", runsPerControl: 1500,
  nullFalseKeeps: 704, positiveRecoveries: 1303, nullGames: 2456400, positiveGames: 3463040,
};

function sample(random: () => number, p: number, games: number) {
  let wins = 0;
  for (let i = 0; i < games; i++) wins += Number(random() < p);
  return wins;
}

function play(random: () => number, p: number, games: number) {
  return measurementFromMatchups(Array.from({ length: opponents }, (_, j) => {
    const wins = sample(random, p, games);
    return { archetypeId: `opponent-${j}`, metaShare: 1 / opponents, wins, losses: games - wins };
  }));
}

type Scenario = "null" | "positive" | "fixedFirst";

/** Only the simulated field knows the planted ID. The loop gets the same candidates in every scenario. */
export function proposals(scenario: Scenario, round: number, count: number, position: () => number) {
  const candidates = Array.from({ length: count }, (_, j) => {
    const id = `swap-${round}:${j}`;
    return { label: id, changes: [{ oracleId: id, name: id, delta: 1 }] };
  });
  const slot = scenario === "fixedFirst" ? 0 : Math.floor(position() * count);
  return { candidates, planted: scenario === "null" ? undefined : candidates[slot].label };
}

async function experiment(scenario: Scenario, runs: number) {
  const cost = { rounds: 0, candidates: 0, stagedSwaps: 0, searchGames: 0, challengeGames: 0, auditGames: runs * auditGames };
  let challenged = 0, selectedGood = 0, promoted = 0, recovered = 0;
  let auditWins = 0, exploratoryRate = 0;
  for (let i = 0; i < runs; i++) {
    const search = mulberry32(seeds.search + i);
    const position = mulberry32(seeds.position + i);
    const gains = new Set<string>();
    let improved = false, staged = 0, challengeArms = 0;
    const result = await runAutoLoop({
      opponentCount: opponents,
      async propose({ round, count }) {
        const { candidates, planted } = proposals(improved ? "null" : scenario, round, count, position);
        if (planted) gains.add(planted);
        return candidates;
      },
      keep(candidate) {
        staged++;
        if (gains.has(candidate.label)) improved = true;
      },
      async measureOriginal(games) {
        if (!staged || challengeArms || games * opponents !== opts.validationGames) {
          throw new Error("Expected one fixed-budget incumbent challenge after search");
        }
        challengeArms++;
        cost.challengeGames += games * opponents;
        return play(mulberry32(seeds.incumbent + i), 0.55, games);
      },
      async measure(changes, games) {
        if (challengeArms) {
          if (challengeArms !== 1 || changes.length || games * opponents !== opts.validationGames) {
            throw new Error("Expected one fixed-budget challenge of the frozen list");
          }
          challengeArms++;
          cost.challengeGames += games * opponents;
          return play(mulberry32(seeds.challenger + i), improved ? 0.65 : 0.55, games);
        }
        cost.searchGames += games * opponents;
        return play(search, improved || changes.some(c => gains.has(c.oracleId)) ? 0.65 : 0.55, games);
      },
    }, opts);
    const status = result.validation?.status;
    const released = status === "promoted";
    const helpful = result.kept.some(c => gains.has(c.label));
    const complete = staged
      ? challengeArms === 2 && (released || status === "rejected")
      : challengeArms === 0 && !status;
    if (!complete || !["stalled", "rounds"].includes(result.reason) || result.exploratoryRate == null ||
        result.kept.length !== (released ? staged : 0) || helpful !== (released && improved)) {
      throw new Error(`${scenario} run ${i}: ${result.error ?? result.reason}, ` +
        `staged=${staged} arms=${challengeArms} status=${status} kept=${result.kept.length}`);
    }
    challenged += Number(staged > 0);
    selectedGood += Number(improved);
    promoted += Number(released);
    recovered += Number(helpful);
    cost.stagedSwaps += staged;
    cost.rounds += result.rounds;
    cost.candidates += result.tested;
    exploratoryRate += result.exploratoryRate;
    // This stream is never exposed to search or the challenge. Failed challenges retain 55%.
    auditWins += sample(mulberry32(seeds.audit + i), helpful ? 0.65 : 0.55, auditGames);
  }
  const fraction = (count: number) => ({ count, rate: count / runs, ci95: wilsonInterval(count, runs) });
  return {
    runs, cost, challenged, selectedGood, meanExploratoryRate: exploratoryRate / runs,
    promotions: fraction(promoted), falsePromotions: fraction(promoted - recovered),
    recoveries: fraction(recovered), releasedAuditRate: auditWins / cost.auditGames,
  };
}

export async function runPromotionBenchmark(smoke = false) {
  const runs = smoke ? 256 : 1500;
  const nullControl = await experiment("null", runs);
  const positiveControl = await experiment("positive", runs);
  // Secondary sensitivity only: historical search always had the gain first in ties.
  const fixedFirst = smoke ? undefined : await experiment("fixedFirst", runs);
  const passed = nullControl.falsePromotions.rate <= gates.maxNull &&
    positiveControl.recoveries.rate >= gates.minRecovery;
  return { mode: smoke ? "smoke" : "full", seeds, opponents, opts, gates, frozenBaseline, nullControl, positiveControl, fixedFirst, passed };
}

async function main(args: string[]) {
  if (args.length === 1 && args[0] === "--help") {
    console.log("tsx scripts/benchmark-promotion.ts [--smoke]\nSynthetic null and +10pt controls; 1500 runs each (256 with --smoke).");
    return;
  }
  if (args.length && (args.length !== 1 || args[0] !== "--smoke")) throw new Error("Expected --smoke, --help or no arguments");
  const report = await runPromotionBenchmark(args.includes("--smoke"));
  console.log(JSON.stringify(report, null, 2));
  if (!report.passed) process.exitCode = 1;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main(process.argv.slice(2)).catch(error => { console.error(error); process.exitCode = 1; });
}
