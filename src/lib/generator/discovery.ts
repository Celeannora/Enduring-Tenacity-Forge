import { MACRO_LABELS } from "../archetypeVocab";
import { getGauntletSnapshot } from "../engine/gauntletField";
import { resolveFieldDecks } from "../meta/fieldDecks";
import { buildMetaProfile } from "../meta/metaProfile";
import { assignRoles } from "../roles";
import type { CardRecord, ManaColor } from "../types";
import { buildFieldProfiles, deckFitness } from "./fitness";
import { MAX_FITNESS_EVALUATIONS } from "./fitnessSearch";
import type { FieldProfile } from "./matchupModel";
import { buildPool } from "./pool";
import type { DiscoveryCandidate, GenerateMultiResult, GenerateOptions, GenerateResult } from "./types";
import { generationInputViolations, generationMainboardSize, validateGenerationResult } from "./validation";

const COLORS: ManaColor[] = ["W", "U", "B", "R", "G"];
const TRIALS = 128;
type Hypothesis = Pick<DiscoveryCandidate, "archetype" | "colors">;
type Construct = (options: GenerateOptions, cards: CardRecord[], seed: number, field: FieldProfile[]) => GenerateResult;

/** The bundled field contains Standard lists only. */
export function generationGauntlet(options: GenerateOptions) {
  if ((options.format ?? "standard") !== "standard" || options.playEnvironment === "casual") return null;
  return getGauntletSnapshot(options.playEnvironment === "bo3" ? "bo3" : "bo1");
}

function bounded(value: number, name: string, min: number, max: number): number {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error(`${name} must be an integer in ${min}..${max}`);
  return value;
}

function identity(card: CardRecord): ManaColor[] {
  const colors: unknown = JSON.parse(card.colorIdentityJson);
  if (!Array.isArray(colors) || !colors.every(c => COLORS.includes(c))) {
    throw new Error(`Invalid color identity for ${card.name}`);
  }
  return colors;
}

/** Interleave singletons with the adjacent and diagonal pairs of a five-color
 * ring. Rotate strategies on each pass so even a small budget sees both axes. */
export function discoveryPlan(options: GenerateOptions, available = COLORS): Hypothesis[] {
  const config = options.discovery ?? {};
  const limit = bounded(config.maxCandidates ?? 15, "maxCandidates", 1, 105);
  const strategies = config.fixedArchetype ? [options.archetype] : MACRO_LABELS;
  const required = new Set([...(options.focusEntries ?? []), ...(options.seedEntries ?? [])]
    .flatMap(e => identity(e.card)));
  const palettes: ManaColor[][] = [];
  if (config.fixedColors ?? options.colors.length > 0) {
    if ([...required].some(c => !options.colors.includes(c))) {
      throw new Error("Seed or focus card falls outside fixed discovery colors");
    }
    palettes.push([...options.colors]);
  } else if (required.size >= 2) {
    palettes.push(COLORS.filter(c => required.has(c)));
  } else {
    const ring = COLORS.flatMap((c, i) => [
      [c], [COLORS[(i + 1) % 5], COLORS[(i + 2) % 5]], [COLORS[(i + 2) % 5], COLORS[(i + 4) % 5]],
    ]);
    for (const colors of ring) {
      if (colors.every(c => available.includes(c)) && [...required].every(c => colors.includes(c))) {
        palettes.push(COLORS.filter(c => colors.includes(c)));
      }
    }
    if (!palettes.length) palettes.push([...required]);
  }
  return strategies.flatMap((_, round) => palettes.map((colors, i) => ({
    colors, archetype: strategies[(i + round) % strategies.length],
  }))).slice(0, limit);
}

/** Reuse power ordering, identities and role tags for every strategy. Keep
 * specialists and locked-package support, not just the top generic spells. */
function makeScreenPool(pool: CardRecord[], options: GenerateOptions) {
  const priority = new Set([...(options.seedEntries ?? []), ...(options.focusEntries ?? []),
    ...(options.preferEntries ?? [])].map(e => e.card.oracleId));
  const linked = (options.comboSynergyContext?.verifiedCombos ?? [])
    .filter(combo => combo.cardOracleIds.some(id => priority.has(id))).slice(0, 6);
  for (const combo of linked) for (const id of combo.cardOracleIds) priority.add(id);
  const rows = pool.map(card => ({ card, colors: identity(card), roles: assignRoles(card) }));
  const cache = new Map<string, CardRecord[]>();
  return (colors: ManaColor[]) => {
    const key = colors.join("");
    const hit = cache.get(key);
    if (hit) return hit;
    const counts = new Map<string, number>();
    const result: CardRecord[] = [];
    for (const row of rows) {
      if (row.colors.some(c => !colors.includes(c))) continue;
      const land = row.card.typeLine.includes("Land");
      const category = land ? "lands" : "spells";
      const take = (counts.get(category) ?? 0) < (land ? 24 : 48)
        || row.roles.some(r => (counts.get(r) ?? 0) < 5)
        || priority.has(row.card.oracleId) || /^Basic Land\b/.test(row.card.typeLine);
      if (!take) continue;
      result.push(row.card);
      for (const k of [category, ...row.roles]) counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    cache.set(key, result);
    return result;
  };
}

function signature(result: GenerateResult) {
  const counts = new Map<string, number>();
  for (const { board, card, quantity } of result.entries) {
    const key = board + ":" + card.oracleId;
    counts.set(key, (counts.get(key) ?? 0) + quantity);
  }
  return JSON.stringify([...counts].sort());
}

/** Discovery is one search, even for a request for multiple variants. No
 * wall-clock branching occurs unless the caller explicitly sets a deadline. */
export function discoverDecks(
  options: GenerateOptions, cards: CardRecord[], construct: Construct, now = () => performance.now(),
): GenerateMultiResult {
  const config = options.discovery ?? {};
  const seed = bounded(config.seed ?? 0xc0ffee, "discovery seed", 0, 0xffffffff);
  const strategyScoring = options.strategyScoring === true;
  const limit = config.maxCandidates ?? 15;
  const deadline = config.maxMs == null ? undefined : now() + bounded(config.maxMs, "maxMs", 1, 600_000);
  const requested = bounded(options.variants ?? 1, "variants", 1, 3);
  bounded(options.optimizationIterations ?? 200, "optimizationIterations", 0, 10_000);
  bounded(options.fitnessSearch?.iterations ?? 250, "fitness iterations", 0, MAX_FITNESS_EVALUATIONS);
  const errors = generationInputViolations(options);
  if (errors.length) throw new Error(errors.map(e => e.message).join("; "));
  const sorted = [...cards].sort((a, b) => a.oracleId.localeCompare(b.oracleId) || a.id.localeCompare(b.id));
  const pool = buildPool(sorted, { ...options, colors: COLORS });
  const spells = pool.filter(c => !c.typeLine.includes("Land"));
  if (!spells.length) throw new Error("Discovery requires legal nonland cards in the supplied pool");
  const available = [...new Set(spells.flatMap(identity))];
  const plan = discoveryPlan(options, available);
  const screenPool = makeScreenPool(pool, options);
  const gauntlet = generationGauntlet(options);
  const field = gauntlet ? buildFieldProfiles(resolveFieldDecks(gauntlet.archetypes, sorted), 150, strategyScoring) : [];
  const metaProfile = options.metaProfile ?? (gauntlet ? buildMetaProfile(gauntlet, sorted) ?? undefined : undefined);
  const locked = new Set([...(options.seedEntries ?? []), ...(options.focusEntries ?? [])].map(e => e.card.oracleId));
  const candidates: DiscoveryCandidate[] = [];
  const results = new Map<DiscoveryCandidate, GenerateResult>();
  let timedOut = false;
  let refinements = 0;
  const expired = () => (timedOut ||= deadline !== undefined && now() >= deadline);

  function attempt(row: DiscoveryCandidate, refine: boolean) {
    const { colors, archetype } = row;
    const request: GenerateOptions = {
      ...options, discovery: undefined, variants: 1, colors, archetype, metaProfile,
      optimizationIterations: refine ? options.optimizationIterations : 0,
      fitnessSearch: refine ? options.fitnessSearch : undefined,
    };
    if (refine) refinements++;
    try {
      const shortlist = screenPool(colors);
      if (!shortlist.some(c => !c.typeLine.includes("Land"))) throw new Error("No eligible nonlands for these colors");
      if (options.comboSynergyContext) {
        const eligible = new Set((refine ? pool.filter(c => identity(c).every(k => colors.includes(k))) : shortlist)
          .map(c => c.oracleId));
        request.comboSynergyContext = {
          ...options.comboSynergyContext,
          verifiedCombos: options.comboSynergyContext.verifiedCombos.filter(combo => combo.cardOracleIds.every(id => eligible.has(id))),
        };
      }
      const result = construct(request, refine ? sorted : shortlist, seed, field);
      row.packageSteps += result.diagnostics.fitnessSearch?.packageAttempts ?? 0;
      if (result.diagnostics.fitnessSearch) row.search = result.diagnostics.fitnessSearch;
      // Validate the actual list against the original request, not an expanded
      // color set or counts inferred by an intermediate generation step.
      const checked = validateGenerationResult(result.entries, request);
      if (!result.validation?.legal || result.validation.violations.length || !checked.legal) {
        throw new Error([...new Set([...checked.violations, ...(result.validation?.violations ?? [])].map(v => v.message))].join("; ")
          || "Missing validation report");
      }
      if (options.totalBudgetUsd != null) {
        const knownCost = result.entries.reduce((sum, e) => sum + (e.card.priceUsd ?? 0) * e.quantity, 0);
        if (knownCost > options.totalBudgetUsd + 1e-6) throw new Error("Known card costs exceed the requested total budget");
      }
      const score = deckFitness(result.entries, {
        field, archetype, seed, trials: TRIALS, locked, strategyScoring,
        deckSize: generationMainboardSize(request), plan: result.scoringOptions?.comboPlan,
      }).total;
      if (!Number.isFinite(score)) throw new Error("Non-finite discovery fitness");
      if (refine) row.refinedFitness = score;
      else row.screenFitness = score;
      if (row.fitness !== undefined && row.fitness > score) return;
      row.fitness = score;
      row.legal = true;
      row.refined = refine;
      results.set(row, result);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      if (row.legal) row.refinementError = reason;
      else row.error = reason;
    }
  }

  // Avoid an optimizer run for each hypothesis. Only the requested number
  // of best screens earns a full-pool refinement; never replace a stronger
  // legal screen with a lower-scoring or invalid refinement.
  for (const hypothesis of plan) {
    if (expired()) break;
    const row = { ...hypothesis, legal: false, chosen: false, packageSteps: 0 };
    candidates.push(row);
    attempt(row, plan.length === 1);
  }
  const ranked = () => candidates.filter(c => c.legal).sort((a, b) => b.fitness! - a.fitness!);
  if (plan.length > 1) {
    for (const row of ranked().slice(0, requested)) {
      if (expired()) break;
      attempt(row, true);
    }
  }
  const finalists = ranked();
  if (!finalists.length) {
    const failures = [...new Set(candidates.map(c => c.error))].slice(0, 3).join("; ");
    throw new Error(`No legal discovery candidate in ${candidates.length} attempts${timedOut ? " (time limit reached)" : ""}: ${failures}`);
  }
  const variants: GenerateResult[] = [];
  const seen = new Set<string>();
  for (const winner of finalists) {
    const result = results.get(winner)!;
    const key = signature(result);
    if (seen.has(key)) continue;
    seen.add(key);
    result.diagnostics.discovery = {
      attempted: candidates.length, legal: finalists.length, maxCandidates: limit, timedOut,
      refinements, seed, trials: TRIALS, fieldSize: field.length, strategyScoring,
      candidates: candidates.map(row => ({ ...row, chosen: row === winner })),
    };
    result.diagnostics.reasoning.push(
      `Discovery: ${finalists.length}/${candidates.length} legal, ${refinements} refinements${timedOut ? ", time limit reached" : ""}; ` +
      `${winner.archetype} ${winner.colors.join("") || "C"} model score ${winner.fitness!.toFixed(4)} on ${TRIALS} shared shuffles (seed ${seed}, ${field.length ? field.length + " field lists" : "execution only"}). Not measured wins.`,
    );
    variants.push(result);
    if (variants.length >= requested) break;
  }
  return { variants, bestIndex: 0 };
}
