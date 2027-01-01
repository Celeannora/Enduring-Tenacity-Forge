import { isCardFlow, isConditional, isManaSink, isNarrowAnswer, playabilityReport, standaloneValue, STANDALONE_FLOOR } from "./playability";
import type { CardRecord, ManaColor } from "../types";
import type { DeckEntry } from "../legality";
import { BASIC_LAND_NAMES, maxCopiesForCard } from "../legality";
import { isSingletonFormat } from "../powerScore";
import { validateGenerationResult, generationMainboardSize } from "./validation";
import { isComboPackagePresent } from './comboRequirements';
import { getFormatRules } from "../formats";
import { assignRoles, isThreat, type CardRole } from "../roles";
import {
  recommendDualLands,
  recommendLandCount,
  recommendColorSources,
  classifyColorRoles,
  type ColorRoleTarget,
} from "../manaBase";
import { blendRoleTargets, type RoleTarget } from "./roleTargets";
import { normalizeCompositionTargets, fitInitialCurve, compositionWarnings } from "./compositionTargets";
import { buildPool } from "./pool";
import { buildScoreBreakdown, cardScore, cardScoreDetail, deckScore, targetAvgCmcFor } from "./weights";
import { surrogateMetrics } from "./surrogate";
import { countInteraction, hasSelfDrain, interactionTarget, interactionValue, isCheapInteraction, isEarlySweeper, isInstantInteraction } from "./interaction";
import { buildMetaProfile } from "../meta/metaProfile";
import { fitnessSearch } from "./fitnessSearch";
import { buildFieldProfiles } from "./fitness";
import { resolveFieldDecks, type FieldDeckSource } from "../meta/fieldDecks";
import { getGauntletSnapshot } from "../engine/gauntletField";
import { compileComboGroups, planAssemblyProbability, producesEvent, type ComboPlan } from "./comboPlan";
import { optimize, makeRng } from "./optimizer";
import { generateSideboard } from "./sideboard";
import { generateColorPieReasons } from "./colorWeights";
import {
  buildSynergyProfile,
  generateTribalReasons,
  generateCardReasons,
  inferPrimaryAxes,
  inferPrimaryAxesDetailed,
  keywordFocusToAxes,
  type MechanicAxis,
} from "./synergyModel";
import { buildSeedSynergyGraph, buildDeckSynergyGraph } from "../analysis/synergyGraph";
import { detectComboChains, detectComboChainsForCards } from "../analysis/comboChainDetector";
import type {
  GenerateOptions,
  GenerateResult,
  GenerateMultiResult,
  GenerationDiagnostic,
} from "./types";
import { assertOfflineStageOrder, enforceRuleOfNine } from "./pipeline";
import { validateSynergyPairs } from "./synergyConstraints";
import { computeMythicViability } from "../mythicViability";
import { computeTempoScore, computeCardAdvantageScore } from "../scoreEngine";
import { BUNDLED_STANDARD_SNAPSHOT } from "../meta/snapshot";
import { getActiveScenarios } from "../simulation/scenarioLibrary";
import {
  classifySeedRoles,
  inferResourceSpec,
  inferSeedAnthemSynergy,
  checkFeasibility,
  tallyRoleCounts,
  SEED_ROLE_TARGETS,
  type SeedPackage,
} from "./seedSynergy";

type RoleSlot = "threats" | "removal" | "boardWipes" | "counterspells" | "cardDraw" | "ramp";

const ROLE_ORDER: RoleSlot[] = [
  "threats",
  "removal",
  "boardWipes",
  "counterspells",
  "cardDraw",
  "ramp",
];

const BASIC_BY_COLOR: Record<ManaColor, string> = {
  W: "Plains",
  U: "Island",
  B: "Swamp",
  R: "Mountain",
  G: "Forest",
};

/** Absolute minimum lands a deck must have, regardless of any other calculation.
 *  A deck with fewer lands than this is structurally broken and will be
 *  auto-corrected. */
const ABSOLUTE_MINIMUM_LANDS = 10;

/** Synthetic basic land CardRecord entries used as a hard fallback when the
 *  real Scryfall database is missing basic lands (e.g. a filtered import).
 *  These are minimal but sufficient for the generator to always produce a
 *  functioning mana base. */
function syntheticBasicLand(name: string, colors: ManaColor[]): CardRecord {
  const id = `synthetic-basic-${name.toLowerCase()}`;
  return {
    id,
    oracleId: id,
    name,
    lang: "en",
    layout: "normal",
    cardFacesJson: null,
    manaCost: "",
    cmc: 0,
    colorsJson: JSON.stringify(colors),
    colorIdentityJson: JSON.stringify(colors),
    typeLine: `Basic Land${colors.length === 0 ? "" : ` — ${colors.join("/")}`}`,
    oracleText: colors.length === 0
      ? "{T}: Add {C}."
      : `{T}: Add {${colors.join("}, {")}}.`,
    keywordsJson: "[]",
    power: null,
    toughness: null,
    loyalty: null,
    producedManaJson: JSON.stringify(colors),
    legalityStandard: "legal",
    legalityFuture: "legal",
    bannedInStandard: 0,
    // Synthetic basics are used only when the card database is incomplete;
    // represent their constructed legality explicitly so the final validator
    // does not mistake an empty legalities object for an illegal card.
    legalitiesJson: JSON.stringify({
      standard: "legal",
      alchemy: "legal",
      explorer: "legal",
      pioneer: "legal",
      modern: "legal",
      historic: "legal",
      timeless: "legal",
      legacy: "legal",
      vintage: "legal",
      commander: "legal",
      brawl: "legal",
      historicbrawl: "legal",
      pauper: "legal",
    }),
    setCode: "M20",
    setName: "Core Set 2020",
    setType: null,
    collectorNumber: null,
    rarity: "common",
    imageNormal: null,
    priceUsd: 0,
    priceUsdFoil: null,
    priceEur: null,
    edhrecRank: 99999,
    gameChanger: 0,
    flavorText: null,
    artist: null,
    searchText: name.toLowerCase(),
    importedAt: new Date(0).toISOString(),
  };
}

const SYNTHETIC_BASICS: CardRecord[] = [
  syntheticBasicLand("Plains", ["W"]),
  syntheticBasicLand("Island", ["U"]),
  syntheticBasicLand("Swamp", ["B"]),
  syntheticBasicLand("Mountain", ["R"]),
  syntheticBasicLand("Forest", ["G"]),
  syntheticBasicLand("Wastes", []),
];

/** Resolve a basic land by name from the database, falling back to a synthetic
 *  entry when the database doesn't contain it. This guarantees the generator
 *  can always produce a mana base. */
function resolveBasicLand(allCards: CardRecord[], name: string): CardRecord {
  // Prefer cheapest real print (avoids premium foils / masterpieces)
  const real = allCards
    .filter((c) => c.name === name && c.typeLine.includes("Basic"))
    .sort((a, b) => (a.priceUsd ?? 0) - (b.priceUsd ?? 0));
  if (real.length > 0) return real[0];
  // Fallback to synthetic — this ensures zero-land decks are impossible
  const synth = SYNTHETIC_BASICS.find((c) => c.name === name);
  if (synth) {
    console.warn(
      `[generator] Database missing basic land "${name}" — using synthetic fallback. ` +
      `Re-import the full Scryfall dump to restore real card data.`
    );
    return synth;
  }
  // Ultimate fallback — should never happen with SYNTHETIC_BASICS defined above
  return SYNTHETIC_BASICS[0];
}

assertOfflineStageOrder([
  "pool-builder",
  "role-fill",
  "mana-base",
  "optimizer",
  "sideboard",
  "result-assembly",
]);

/** Top-level entrypoint. Builds 1–3 variants and returns them sorted best-first. */
export function generateDecks(
  options: GenerateOptions,
  allCards: CardRecord[]
): GenerateMultiResult {
  const scenarioOptions = withActiveScenarios(options);
  const variantCount = Math.max(1, Math.min(3, options.variants ?? 1));
  const variants: GenerateResult[] = [];
  for (let i = 0; i < variantCount; i++) {
    variants.push(generateOne(scenarioOptions, allCards, 0xc0ffee + i * 7919));
  }
  variants.sort((a, b) => b.diagnostics.deckScore - a.diagnostics.deckScore);
  return { variants, bestIndex: 0 };
}

/** Single-variant entrypoint (kept for backwards compatibility / tests). */
export function generateDeck(
  options: GenerateOptions,
  allCards: CardRecord[]
): GenerateResult {
  return generateOne(withActiveScenarios(options), allCards, 0xc0ffee);
}

/** Supply the shared meta-derived scenario set once, unless a caller opted in explicitly. */
function withActiveScenarios(options: GenerateOptions): GenerateOptions {
  return options.activeScenarios === undefined
    ? { ...options, activeScenarios: getActiveScenarios(BUNDLED_STANDARD_SNAPSHOT) }
    : options;
}

/**
 * Derive a seed-synergy scoring context purely from the seed cards a caller
 * supplied via options.seedEntries — no deck-specific data, names, or color
 * assumptions ever appear here. This is what lets classifySeedRoles(),
 * scoreCandidate(), and checkFeasibility() (seedSynergy.ts) run for ANY seed,
 * not just the Hope Estheim / Space-Time Anomaly example: the seed package,
 * inferred payoff resource, and inferred anthem synergy are all computed
 * fresh from whatever cards are in `seedEntries` and their own Oracle text.
 *
 * Returns undefined when there is no seed (seedEntries empty) so downstream
 * scoring falls back to today's seed-unaware behaviour unchanged.
 */
function deriveSeedSynergyContext(
  seedEntries: DeckEntry[]
): GenerateOptions["seedSynergyContext"] {
  if (seedEntries.length === 0) return undefined;

  const seedPackage: SeedPackage = seedEntries.map((e) => ({
    name: e.card.name,
    quantity: e.quantity,
  }));
  const seedCards = seedEntries.map((e) => e.card);

  // A seed card's actual role decides whether it is a payoff for resource
  // inference. Resource references are also accepted directly so an otherwise
  // untagged scaling payoff remains discoverable without labeling Enablers as
  // Payoffs by seed-package membership.
  const seedPayoffCards = seedCards.filter((card) =>
    classifySeedRoles(card, seedPackage).includes("Payoff") || inferResourceSpec([card]) !== null
  );
  const resourceSpec = inferResourceSpec(seedPayoffCards);
  const anthemSpec = inferSeedAnthemSynergy(seedCards);

  return {
    seedPackage,
    resourceSpec,
    anthemSpec,
    roleTargets: SEED_ROLE_TARGETS,
  };
}

function generateOne(
  options: GenerateOptions,
  allCards: CardRecord[],
  seed: number
): GenerateResult {
  // Canonical pool order: ties between equal scores are resolved by stable ids, so the
  // same pool in any input order builds the same deck.
  allCards = [...allCards].sort((a, b) => a.oracleId.localeCompare(b.oracleId) || a.id.localeCompare(b.id));
  const reasoning: string[] = [];
  const composition = normalizeCompositionTargets(options);
  if (composition) options = { ...options, ...composition };
  const cardReasons: Record<string, string[]> = {};
  const rng = makeRng(seed);
  const targetMainboardSize = normalizedMainboardSize(options);
  const formatRules = getFormatRules(options.format);
  const target = {
    ...scaleRoleTarget(
      blendRoleTargets(options.archetype, options.secondaryArchetypes),
      targetMainboardSize
    ),
    ...options.roleTargetOverrides,
  };
  if (options.landCountTarget !== undefined) target.lands = options.landCountTarget;
  if (options.roleTargetOverrides && Object.keys(options.roleTargetOverrides).length > 0) {
    reasoning.push(
      `Role target overrides applied: ${Object.entries(options.roleTargetOverrides)
        .map(([k, v]) => `${k}=${v}`)
        .join(", ")}`
    );
  }

  // Selected colors are a hard constraint by default. Seed cards outside the
  // requested identity are excluded instead of silently widening the deck.
  const effectiveColors = options.allowSeedColorExpansion
    ? mergeSeedColors(options.colors, options.seedEntries ?? [])
    : options.colors;
  const rawSeedEntries = (options.seedEntries ?? []).filter((e) => e.board === "main");
  const rawFocusEntries = (options.focusEntries ?? []).filter((e) => e.board === "main");
  const rawPreferEntries = (options.preferEntries ?? []).filter((e) => e.board === "main");
  const legalSeedEntries = rawSeedEntries.filter((e) => isWithinColorIdentity(e.card, effectiveColors));
  const excludedSeedEntries = rawSeedEntries.filter((e) => !isWithinColorIdentity(e.card, effectiveColors));
  const seedIds = new Set(legalSeedEntries.map((e) => e.card.oracleId));
  const legalFocusEntries = rawFocusEntries
    .filter((e) => !seedIds.has(e.card.oracleId))
    .filter((e) => isWithinColorIdentity(e.card, effectiveColors));
  const excludedFocusEntries = rawFocusEntries.filter((e) => !isWithinColorIdentity(e.card, effectiveColors));
  const legalPreferEntries = rawPreferEntries
    .filter((e) => !seedIds.has(e.card.oracleId))
    .filter((e) => isWithinColorIdentity(e.card, effectiveColors));
  const excludedPreferEntries = rawPreferEntries.filter((e) => !isWithinColorIdentity(e.card, effectiveColors));
  let seedEntries = legalSeedEntries.filter((e) => !e.card.typeLine.includes("Land"));
  const seedLands = legalSeedEntries.filter((e) => e.card.typeLine.includes("Land"));
  // Optional fuzz: drop up to N lowest-scoring seed nonland copies and demote
  // them to preferEntries so the optimizer can swap them for better picks
  // while still being strongly biased to keep them.
  const fuzzSwaps = Math.max(0, Math.floor(options.seedFuzzSwaps ?? 0));
  const fuzzedPreferEntries: DeckEntry[] = [];
  if (fuzzSwaps > 0 && seedEntries.length > 0) {
    const tentativeAvgInit = 3.0;
    const scored = seedEntries
      .map((e) => ({ entry: e, score: cardScore(e.card, [], { ...options, colors: effectiveColors }, tentativeAvgInit) }))
      .sort((a, b) => a.score - b.score);
    let remainingToDrop = fuzzSwaps;
    const nextSeed: DeckEntry[] = seedEntries.map((e) => ({ ...e }));
    const seedByOracle = new Map(nextSeed.map((e) => [e.card.oracleId, e]));
    for (const { entry } of scored) {
      if (remainingToDrop <= 0) break;
      const live = seedByOracle.get(entry.card.oracleId);
      if (!live) continue;
      const drop = Math.min(live.quantity, remainingToDrop);
      live.quantity -= drop;
      remainingToDrop -= drop;
      fuzzedPreferEntries.push({ card: entry.card, quantity: drop, board: "main" });
    }
    seedEntries = nextSeed.filter((e) => e.quantity > 0);
    reasoning.push(
      `Seed fuzz: demoted ${fuzzSwaps - remainingToDrop} of ${fuzzSwaps} requested seed copies to soft-preferred (optimizer may swap them)`
    );
  }

  // Seed policy resolved early (before the overflow guard below) so both the
  // land-reserve budget and the copy-consolidation pass can respect it.
  // "locked-core" (default) keeps every seed at exactly the quantity it was
  // imported with; only "strong-preference" may add copies. See the fuller
  // note near Phase 3c further down for the complete contract.
  const resolvedSeedPolicy = options.seedPolicy ?? (seedEntries.length > 0 ? "locked-core" : undefined);

  // Early, seed-only estimate of the deck's land requirement (avg-CMC based,
  // same formula the final mana base uses). Used purely to size how much of
  // the mainboard the overflow guard is allowed to let locked seeds consume —
  // reserving only ABSOLUTE_MINIMUM_LANDS (10) here let a large seed pool
  // lock in enough nonland copies to starve the *real* land budget (which is
  // usually 18-25, not 10), producing legal-but-unplayable decks with as few
  // as 10 lands even though nothing downstream was technically broken.
  const earlyLandEstimate = options.landCountTarget ?? (seedEntries.length > 0 ? recommendLandCount(seedEntries, targetMainboardSize).recommended : 0);
  const seedLandReserve = options.landCountTarget === undefined ? Math.max(ABSOLUTE_MINIMUM_LANDS, earlyLandEstimate) : earlyLandEstimate;

  // ── Seed overflow guard (synergy-aware) ──────────────────────────────────
  // When the user seeds a large imported deck into a smaller target size,
  // the total locked seed quantities can exceed the entire nonland budget
  // (targetMainboardSize − land reserve). Seeds are immune to both
  // the mana-base-reserve shedding step and trimMainboardToSize, so an
  // unchecked overflow produces a deck that ignores the deck size setting
  // (e.g. 163 seeds → 163-card result when size is set to 61) or, just as
  // bad, a deck that hits the size target but starves its own mana base.
  //
  // Fix: score every seed entry with cardScore() against the current archetype
  // and options, then shed excess copies starting from the LOWEST-scoring
  // cards first. This preserves high-synergy / high-power cards at their
  // original quantities as long as possible. Each entry's quantity floors at
  // 1 so no card disappears entirely from the seed pool.
  {
    const maxNonlandSeeds = Math.max(1, targetMainboardSize - seedLandReserve);
    const totalSeedQty = seedEntries.reduce((s, e) => s + e.quantity, 0);
    if (totalSeedQty > maxNonlandSeeds) {
      const before = totalSeedQty;
      // Score each entry. deckAxes is not computed yet so we pass [] here
      // (same approach the fuzz-swap block above uses). cardScore still
      // captures role-fit, power, and keyword alignment vs the archetype.
      const tentativeAvg = 3.0;
      const scoredAll = seedEntries
        .map((e) => ({
          entry: e,
          score: cardScore(e.card, [], { ...options, colors: effectiveColors }, tentativeAvg),
        }))
        .sort((a, b) => a.score - b.score); // ascending: lowest score first

      // Quantity-locked seeds (per-card "lock quantity" toggle) are shed LAST:
      // flexible-quantity seeds absorb the cut first, and only if that alone
      // can't free enough room do we start trimming a quantity-locked entry's
      // count too. Within each tier, lowest-scoring cards still go first.
      const flexible = scoredAll.filter((s) => !s.entry.quantityLocked);
      const quantityLockedTier = scoredAll.filter((s) => s.entry.quantityLocked);

      // Clone so we can mutate quantities without touching the original array.
      const working = seedEntries.map((e) => ({ ...e }));
      const byOracle = new Map(working.map((e) => [e.card.oracleId, e]));
      let remaining = totalSeedQty - maxNonlandSeeds;

      // Hard build-around protection: exhaust BOTH passes (trim to 1, then
      // remove entirely) across flexible seeds BEFORE ever touching a
      // quantity-locked entry. A quantity-locked card only loses copies if
      // locked entries alone exceed maxNonlandSeeds.
      for (const tier of [flexible, quantityLockedTier]) {
        for (const { entry } of tier) {
          if (remaining <= 0) break;
          const live = byOracle.get(entry.card.oracleId);
          if (!live || live.quantity <= 1) continue;
          const shed = Math.min(live.quantity - 1, remaining);
          live.quantity -= shed;
          remaining -= shed;
        }
        if (remaining > 0) {
          for (const { entry } of tier) {
            if (remaining <= 0) break;
            const live = byOracle.get(entry.card.oracleId);
            if (!live || live.quantity <= 0) continue;
            remaining -= live.quantity;
            live.quantity = 0;
          }
        }
        if (remaining <= 0) break;
      }

      seedEntries = working.filter((e) => e.quantity > 0);
      const after = seedEntries.reduce((s, e) => s + e.quantity, 0);
      reasoning.push(
        `Seed overflow (synergy-aware): trimmed ${before} seed cop${before === 1 ? "y" : "ies"} down to ${after} ` +
        `to fit within ${targetMainboardSize}-card target (nonland budget: ${maxNonlandSeeds}); ` +
        `lowest-scoring copies shed first, flexible-quantity seeds before quantity-locked ones, to protect high-value and pinned cards`
      );
    }

    // ── Copy consolidation pass ────────────────────────────────────────────
    // After trimming, a large unique-card seed pool often collapses to mostly
    // 1-of copies. A deck full of singletons is hypergeometrically inconsistent
    // (only ~11% chance of seeing a 1-of in your opening hand). This pass
    // promotes high-scoring survivors toward their natural copy count (up to
    // maxCopiesForCard) by redistributing copies from the lowest-scoring cards.
    //  - Budget is the same maxNonlandSeeds computed above; never re-expands.
    //  - Top-quartile cards target up to maxCopies (4 for most).
    //  - Second-quartile cards target up to 2 copies.
    //  - Bottom-half cards stay at 1 copy (or are removed to fund promotions).
    //  - Only fires when more than half the surviving entries are 1-ofs.
    //  - Gated on "strong-preference": under "locked-core" (the default, seed
    //    top-up checkbox off) every seed must stay at EXACTLY its imported
    //    quantity, so this pass must not run — it used to fire unconditionally
    //    on singleton ratio alone, silently promoting/demoting locked seed
    //    quantities regardless of policy (e.g. a 1-of import jumping to a 4-of).
    {
      const maxNonlandSeeds = Math.max(1, targetMainboardSize - seedLandReserve);
      const singletons = seedEntries.filter((e) => e.quantity === 1).length;
      const shouldConsolidate = singletons > seedEntries.length / 2;
      if (shouldConsolidate && seedEntries.length > 0 && resolvedSeedPolicy === "strong-preference") {
        const tentativeAvg = 3.0;
        const scored2 = seedEntries
          .map((e) => ({
            entry: e,
            score: cardScore(e.card, [], { ...options, colors: effectiveColors }, tentativeAvg),
          }))
          .sort((a, b) => b.score - a.score); // DESCENDING: best first for promotion

        // Determine target copy counts by quartile.
        const n = scored2.length;
        const targetQty = (rank: number): number => {
          const pct = rank / n;
          if (pct < 0.25) return Math.min(maxCopiesForCard(scored2[rank].entry.card, options.format), 4);
          if (pct < 0.50) return 2;
          return 1;
        };

        const consolidated = seedEntries.map((e) => ({ ...e }));
        const byOracle2 = new Map(consolidated.map((e) => [e.card.oracleId, e]));
        // Under "strong-preference" every seed's IMPORTED quantity is a hard
        // floor -- this pass may only ever promote a seed upward, never fund
        // that promotion by draining another seed below what it came in
        // with. (Regression: donors used to be drained down to a flat floor
        // of 1 regardless of their original quantity, silently demoting a
        // manually-bumped or multi-copy seed import to a 1-of even though
        // the UI promises "seeds never lose copies either way".)
        const originalQtyByOracle = new Map(seedEntries.map((e) => [e.card.oracleId, e.quantity]));
        const floorOf = (oracleId: string): number => originalQtyByOracle.get(oracleId) ?? 1;

        // First pass: promote top entries, cutting from the bottom to fund it.
        // Quantity-locked seeds are excluded on BOTH sides: never promoted
        // (their count is pinned, not a floor to build up from) and never
        // used as a donor (their count is pinned, not a source to drain).
        // Non-locked seeds MAY donate, but only the slack above their own
        // original imported quantity -- never below it.
        for (let rank = 0; rank < scored2.length; rank++) {
          const { entry } = scored2[rank];
          const live = byOracle2.get(entry.card.oracleId);
          if (!live || live.quantityLocked) continue;
          const want = targetQty(rank);
          if (live.quantity >= want) continue; // already at or above target
          const need = want - live.quantity;
          // Fund by shedding from lowest-scoring cards (iterate from tail).
          let funded = 0;
          for (let j = scored2.length - 1; j > rank && funded < need; j--) {
            const donor = byOracle2.get(scored2[j].entry.card.oracleId);
            if (!donor || donor.quantityLocked) continue;
            const donorFloor = floorOf(donor.card.oracleId);
            if (donor.quantity <= donorFloor) continue;
            const give = Math.min(donor.quantity - donorFloor, need - funded);
            donor.quantity -= give;
            funded += give;
          }
          live.quantity += funded;
        }

        // Enforce budget ceiling (rounding may have drifted slightly). Worst
        // flexible entries are cut first, but never below their own original
        // imported quantity -- a quantity-locked entry only gives ground if
        // flexible entries alone can't close the gap, and even then never
        // below its own floor. Promotions above are funding-neutral by
        // construction, so this is a safety net, not the primary mechanism.
        let consolidatedTotal = consolidated.reduce((s, e) => s + e.quantity, 0);
        if (consolidatedTotal > maxNonlandSeeds) {
          for (const lockedTier of [false, true]) {
            for (let j = scored2.length - 1; j >= 0; j--) {
              if (consolidatedTotal <= maxNonlandSeeds) break;
              const donor = byOracle2.get(scored2[j].entry.card.oracleId);
              if (!donor || Boolean(donor.quantityLocked) !== lockedTier) continue;
              const donorFloor = floorOf(donor.card.oracleId);
              if (donor.quantity <= donorFloor) continue;
              const cut = Math.min(donor.quantity - donorFloor, consolidatedTotal - maxNonlandSeeds);
              donor.quantity -= cut;
              consolidatedTotal -= cut;
            }
            if (consolidatedTotal <= maxNonlandSeeds) break;
          }
        }

        const consolidated2 = consolidated.filter((e) => e.quantity > 0);
        const afterConsolidate = consolidated2.reduce((s, e) => s + e.quantity, 0);
        const newSingletons = consolidated2.filter((e) => e.quantity === 1).length;
        // Always apply; afterConsolidate may be <= beforeConsolidate due to budget
        // enforcement above — it should never exceed it.
        seedEntries = consolidated2;
        if (newSingletons < singletons) {
          reasoning.push(
            `Seed consolidation: ${singletons} singleton${singletons === 1 ? "" : "s"} → ${newSingletons} after promoting top-scored cards; ` +
            `${consolidated2.length} unique cards, ${afterConsolidate} total copies`
          );
        }
      }
    }
  }

  const seededCards = seedEntries.map((e) => e.card);
  const focusSourceEntries = legalFocusEntries.filter((e) => !e.card.typeLine.includes("Land"));

  reasoning.push(`Engine: offline (heuristic + simulated annealing)`);
  reasoning.push(`Format: ${formatRules.label}${options.playEnvironment ? ` (${options.playEnvironment.toUpperCase()})` : ""}`);
  reasoning.push(`Deck size target: ${targetMainboardSize} mainboard cards`);
  reasoning.push(`Archetype: ${options.archetype}`);
  if (options.secondaryArchetypes?.length) {
    reasoning.push(`Secondary archetypes: ${options.secondaryArchetypes.join(", ")}`);
  }
  reasoning.push(`Colors: ${effectiveColors.join("") || "(colorless)"}`);
  if (excludedSeedEntries.length > 0) {
    reasoning.push(`Excluded ${excludedSeedEntries.length} seed card(s) outside selected color identity`);
  }
  if (excludedFocusEntries.length > 0) {
    reasoning.push(`Excluded ${excludedFocusEntries.length} focus card(s) outside selected color identity`);
  }
  if (excludedPreferEntries.length > 0) {
    reasoning.push(`Excluded ${excludedPreferEntries.length} preferred card(s) outside selected color identity`);
  }
  if (legalPreferEntries.length > 0) {
    reasoning.push(`Preferred cards: ${legalPreferEntries.length} unique card(s) given a +10 score bonus (not locked)`);
  }
  if (seedEntries.length > 0) {
    reasoning.push(`Locked seed cards: ${seedEntries.length} unique (${seedEntries.reduce((s, e) => s + e.quantity, 0)} copies)`);
  }
  if (focusSourceEntries.length > 0) {
    reasoning.push(`Focus cards: ${focusSourceEntries.length} unique build-around card(s); quantities will be tuned instead of copied exactly`);
  }
  if (options.totalBudgetUsd != null) reasoning.push(`Total budget cap: $${options.totalBudgetUsd}`);
  if (options.maxCardPriceUsd != null) reasoning.push(`Max card price: $${options.maxCardPriceUsd}`);
  if (options.speed) reasoning.push(`Speed override: ${options.speed}`);
  if (options.spellRatio) reasoning.push(`Spell ratio: ${options.spellRatio}`);
  if (options.keywordFocus?.length) reasoning.push(`Keyword focus: ${options.keywordFocus.join(", ")}`);
  if (options.tribalSupport?.tribe) {
    reasoning.push(`Tribal support: ${options.tribalSupport.tribe} (${options.tribalSupport.mode})`);
  }

  const seedProfiles = seedEntries.map((e) => buildSynergyProfile(e.card));
  const focusProfiles = focusSourceEntries.map((e) => buildSynergyProfile(e.card));

  // Build the seed synergy graph (cached) to extract graph-confirmed axes.
  // These are pairwise source→payoff relationships proven between actual seed cards —
  // stronger axis evidence than inferPrimaryAxes (per-card tag coverage only).
  // The graph is also reused by aiGenerator when building the LLM prompt, so the
  // cache hit rate is high during AI generation flows.
  const seedCardsForGraph = (seedEntries.length > 0 ? seedEntries : focusSourceEntries).map((e) => e.card);
  const seedGraph = seedCardsForGraph.length >= 2 ? buildSeedSynergyGraph(seedCardsForGraph) : null;

  // Seed policy (resolved earlier, right after fuzz/overflow handling —
  // see `resolvedSeedPolicy` above): "locked-core" (default) keeps every seed
  // at exactly the quantity it was imported with -- Phase 1-3 above never add
  // or remove copies of a seed. "strong-preference" instead treats that
  // imported quantity as a FLOOR: Phase 3c below may promote seeds toward
  // their recommended copy count once the rest of the deck is assembled.
  // Seeds are never touched below their floor under either policy, so this
  // is purely additive relative to "locked-core". "inspiration" is reserved
  // for a future fully-unlocked mode and currently behaves like
  // "locked-core" (not yet implemented).
  if (resolvedSeedPolicy) reasoning.push(`Seed policy: ${resolvedSeedPolicy}`);

  // ── Graph-confirmed axes: require ≥2 DISTINCT seed cards per axis ─────────
  // Previously this used edgeCount >= 1, which allowed a single pair of cards
  // to promote an axis to the top of the scoring priority list via multiple edge
  // types (source-to-payoff + shared-axis = 2 edges but only 2 cards).  That
  // caused one-off fringe cards to dominate deck identity in sequential builds.
  // Now we use axisSeedCardCounts (distinct card count) as the gate: an axis
  // is only "graph-confirmed" when it is explicitly present in the profiles of
  // at least 2 distinct seed cards.
  const graphConfirmedAxes: MechanicAxis[] = seedGraph?.connectedAxes
    .filter((a) => (seedGraph.axisSeedCardCounts[a.axis] ?? 0) >= 2)
    .map((a) => a.axis)
    .slice(0, 3) ?? [];

  // Log any axes that were present in the graph but suppressed due to single-card support.
  const suppressedByCardCount: MechanicAxis[] = seedGraph?.connectedAxes
    .filter((a) => (seedGraph.axisSeedCardCounts[a.axis] ?? 0) < 2)
    .map((a) => a.axis) ?? [];
  if (suppressedByCardCount.length > 0) {
    reasoning.push(
      `Seed axis filter: [${suppressedByCardCount.join(", ")}] had single-card support only — not promoted to primary axes (prevents one-off overfit)`
    );
  }

  const deckAxes = deriveDeckAxes(options, [...seedProfiles, ...focusProfiles], graphConfirmedAxes);
  if (deckAxes.length > 0) reasoning.push(`Mechanical axes: ${deckAxes.join(", ")}`);
  if (seedGraph && graphConfirmedAxes.length > 0) {
    reasoning.push(
      `Seed graph: ${graphConfirmedAxes.length} multi-card confirmed axis/axes (${graphConfirmedAxes.join(", ")}) from ${seedGraph.edges.length} synergy link(s) at density ${Math.round(seedGraph.density * 100)}%`
    );
  } else if (seedGraph && seedGraph.edges.length > 0) {
    reasoning.push(
      `Seed graph: ${seedGraph.edges.length} synergy link(s) at density ${Math.round(seedGraph.density * 100)}% — all axes single-card support only, using role/archetype axes instead`
    );
  }
  if (options.metaTargets?.length) {
    reasoning.push(`Meta targets recorded: ${options.metaTargets.join(", ")} (field features come from the bundled gauntlet profile)`);
  }
  // Field profile: aggression, protection and toughness of the bundled Standard
  // Bo1 gauntlet, derived from card data. Drives interaction scoring and floors.
  let metaProfile = options.metaProfile;
  if (!metaProfile && (options.format === "standard" || options.format === undefined)) {
    metaProfile = buildMetaProfile(options.fieldSnapshot ?? getGauntletSnapshot("bo1"), allCards) ?? undefined;
  }
  if (metaProfile && metaProfile.resolvedShare >= 0.5) {
    reasoning.push(
      `Field profile: pressure ${(metaProfile.pressure * 100).toFixed(0)}%, protected creatures ${(metaProfile.protectedShare * 100).toFixed(0)}%, toughness<=2 creatures ${(metaProfile.lowToughnessShare * 100).toFixed(0)}% (${(metaProfile.resolvedShare * 100).toFixed(0)}% of meta share resolved)`
    );
  }

  // ── Phase 1: greedy baseline by role slot, accounting for seed/focus entries ──
  const tentativeAvg = approxAvgCmcForArchetype(target);
  let targetAvgCmc = targetAvgCmcFor({ ...options, colors: effectiveColors }, tentativeAvg);
  const focusEntries = buildFocusEntries(focusSourceEntries, options, target, targetAvgCmc, reasoning);
  const focusedCards = focusEntries.map((e) => e.card);

  // Seed-synergy context: derived fresh from THIS call's seedEntries (or
  // build-around focusEntries when they express a concrete resource/anthem spec),
  // so role classification / resource cadence / feasibility checks are never
  // tied to any particular deck — see deriveSeedSynergyContext() above.
  const rawFocusSynergyContext =
    seedEntries.length === 0 && focusEntries.length > 0
      ? deriveSeedSynergyContext(focusEntries)
      : undefined;
  const seedSynergyContext =
    seedEntries.length > 0
      ? deriveSeedSynergyContext(seedEntries)
      : rawFocusSynergyContext && (rawFocusSynergyContext.resourceSpec || rawFocusSynergyContext.anthemSpec)
        ? rawFocusSynergyContext
        : undefined;
  if (seedSynergyContext) {
    reasoning.push(
      `Seed synergy: classifying candidates against ${seedSynergyContext.seedPackage.length} seed card(s)` +
        (seedSynergyContext.resourceSpec ? `; inferred payoff resource "${seedSynergyContext.resourceSpec.name}"` : "") +
        (seedSynergyContext.anthemSpec ? `; inferred anthem synergy for ${seedSynergyContext.anthemSpec.subtype}s` : "")
    );
  }

  let effectiveOptions: GenerateOptions = {
    ...options,
    colors: effectiveColors,
    focusEntries,
    preferEntries: [...legalPreferEntries, ...fuzzedPreferEntries],
    synergyAxes: deckAxes,
    seedSynergyContext,
    metaProfile,
  };

  // Build pool, exclude seed-locked and focus-pinned oracleIds.
  // NOTE: seedLands are also locked so that downstream size-trimming never
  // deletes user/seed lands when the deck overflows (which would silently
  // collapse the mana base on repeated regenerations).
  const lockedIds = new Set([...seedEntries, ...focusEntries, ...seedLands].map((e) => e.card.oracleId));
  const pool = buildPool(allCards, effectiveOptions).filter(
    (c) => !c.typeLine.includes("Land") && !lockedIds.has(c.oracleId)
  );
  reasoning.push(`Filtered pool: ${pool.length} non-land candidates`);

  // Multi-hop analysis is a one-time pre-pass over the candidate pool, never
  // a graph traversal inside cardScore()/the optimizer hot loop. Verified
  // Spellbook results are likewise plain data supplied by the async UI layer.
  const candidateChainCards = [...new Map(
    [...pool, ...seedEntries.map((entry) => entry.card), ...focusEntries.map((entry) => entry.card)]
      .map((card) => [card.oracleId, card]),
  ).values()];
  const candidateChains = detectComboChainsForCards(candidateChainCards);
  const verifiedCombosForContext = options.comboSynergyContext?.verifiedCombos ?? [];
  effectiveOptions = {
    ...effectiveOptions,
    comboSynergyContext: {
      chains: candidateChains,
      verifiedCombos: verifiedCombosForContext,
    },
  };
  if (candidateChains.length > 0 || verifiedCombosForContext.length > 0) {
    const curatedCombos = verifiedCombosForContext.filter((combo) => combo.source === "Commander Spellbook").length;
    const localCombos = verifiedCombosForContext.length - curatedCombos;
    reasoning.push(
      `Combo pre-pass: ${candidateChains.length} heuristic chain(s)/loop(s), ` +
      `${localCombos} locally detected package(s), ${curatedCombos} curated package(s) available for scoring`,
    );
  }

  const entries: DeckEntry[] = [...cloneEntries(seedEntries), ...cloneEntries(focusEntries)];
  const pieStrength = options.colorPieStrength ?? 1.0;
  for (const e of seedEntries) {
    cardReasons[e.card.oracleId] = [`Seed: locked from the current deck`, ...generateTribalReasons(e.card, options.tribalSupport), ...generateColorPieReasons(e.card, pieStrength), ...generateCardReasons(
      buildSynergyProfile(e.card),
      deckAxes,
      seedProfiles,
      "seed"
    )];
  }
  for (const e of focusEntries) {
    cardReasons[e.card.oracleId] = [`Focus: build-around card tuned to ${e.quantity} cop${e.quantity === 1 ? "y" : "ies"}`, ...generateTribalReasons(e.card, options.tribalSupport), ...generateColorPieReasons(e.card, pieStrength), ...generateCardReasons(
      buildSynergyProfile(e.card),
      deckAxes,
      seedProfiles,
      "focus"
    )];
  }
  const used = new Set<string>(entries.map((e) => e.card.oracleId));
  const seedRoleCounts = countSeedRoles(seedEntries);

  // A deck built around a pinned card should contain the detected combo that
  // card belongs to. Relying on a scoring bonus alone did not achieve this:
  // role-slot competition outranked the bonus, so the package was never
  // completed. Completing it here is deterministic and explainable, and it
  // runs before role targets are budgeted so the extra slots are accounted for.
  const comboPlanResult = buildAnchoredComboPlan(entries, pool, used, effectiveOptions, targetAvgCmc, reasoning);
  if (comboPlanResult.plan) {
    effectiveOptions = { ...effectiveOptions, comboPlan: comboPlanResult.plan };
    // A combo plan fixes its own expensive pieces; the filler must stay cheap so
    // the deck keeps a healthy land-to-spell ratio and early plays.
    if (options.speed === undefined && targetAvgCmc > 2.9) {
      reasoning.push(`Combo plan: lowering filler target mana value from ${targetAvgCmc.toFixed(2)} to 2.90`);
      targetAvgCmc = 2.9;
    }
  }
  const anchoredComboAdded = [
    ...comboPlanResult.locked,
    ...completeAnchoredComboPackages(entries, pool, used, effectiveOptions, targetAvgCmc, reasoning),
  ];
  if (anchoredComboAdded.length > 0) {
    // Treat completed package pieces like locked cards for later budget steps:
    // the mana-base reserve sheds the highest-CMC unlocked nonland first, which
    // otherwise deletes exactly the expensive combo payoff it just added.
    for (const oracleId of anchoredComboAdded) lockedIds.add(oracleId);
    reasoning.push(`Combo completion added ${anchoredComboAdded.length} card(s) before role filling`);
  }

  // If the sum of role targets plus already-locked nonland copies (seed +
  // focus) can't fit alongside the archetype's land target, Phase 1 would
  // overfill and the later mana-base-reserve step has to shed the overflow
  // back out -- concentrated on whichever role skews highest CMC (often
  // whichever role a roleTargetOverrides bump just raised). Instead, scale
  // down the roles NOT explicitly overridden by the caller so the total
  // fits before filling, preserving the caller's explicit ask exactly and
  // spreading the reduction proportionally across the rest. Generic across
  // every archetype/role/override combination -- driven only by `target`
  // and live locked-entry counts.
  const NONLAND_ROLE_SLOTS: RoleSlot[] = ["threats", "removal", "boardWipes", "counterspells", "cardDraw", "ramp"];
  const lockedNonlandCount = entries.reduce((s, e) => s + e.quantity, 0);
  const availableNonlandSlots = Math.max(0, targetMainboardSize - target.lands - lockedNonlandCount);
  const netRoleNeed = (slot: RoleSlot) => Math.max(0, (target[slot] ?? 0) - (seedRoleCounts[slot] ?? 0));
  const requestedNonlandTotal = NONLAND_ROLE_SLOTS.reduce((s, slot) => s + netRoleNeed(slot), 0);
  if (requestedNonlandTotal > availableNonlandSlots && requestedNonlandTotal > 0) {
    const overriddenSlots = new Set(Object.keys(options.roleTargetOverrides ?? {}) as RoleSlot[]);
    const fixedTotal = NONLAND_ROLE_SLOTS.filter((s) => overriddenSlots.has(s)).reduce(
      (s, slot) => s + netRoleNeed(slot),
      0
    );
    const flexibleSlots = NONLAND_ROLE_SLOTS.filter((s) => !overriddenSlots.has(s));
    const flexibleTotal = flexibleSlots.reduce((s, slot) => s + netRoleNeed(slot), 0);
    const flexibleBudget = Math.max(0, availableNonlandSlots - fixedTotal);
    if (flexibleTotal > 0 && flexibleBudget < flexibleTotal) {
      const ratio = flexibleBudget / flexibleTotal;
      for (const slot of flexibleSlots) {
        const seedSatisfied = seedRoleCounts[slot] ?? 0;
        target[slot] = seedSatisfied + Math.round(netRoleNeed(slot) * ratio);
      }
      reasoning.push(
        `Role targets scaled down (×${ratio.toFixed(2)}) on non-overridden roles to fit ${availableNonlandSlots} available nonland slots (requested ${requestedNonlandTotal}).`
      );
    }
  }

  let totalRoleNeed = 0;
  let totalRolePlaced = 0;
  for (const role of ROLE_ORDER) {
    const need = Math.max(0, (target[role] ?? 0) - (seedRoleCounts[role] ?? 0));
    if (need <= 0) {
      reasoning.push(`${role}: already satisfied by seed (need 0)`);
      continue;
    }
    const picks = fillRole(role, pool, used, entries, need, target, effectiveOptions, targetAvgCmc, options.spellRatio, deckAxes);
    const placed = picks.reduce((s, e) => s + e.quantity, 0);
    entries.push(...picks);
    for (const p of picks) used.add(p.card.oracleId);
    const deckProfiles = entries
      .filter((e) => !e.card.typeLine.includes("Land"))
      .map((e) => buildSynergyProfile(e.card));
    for (const p of picks) {
      cardReasons[p.card.oracleId] = generateCardReasons(
        buildSynergyProfile(p.card),
        deckAxes,
        deckProfiles,
        role
      );
      cardReasons[p.card.oracleId] = [
        ...generateTribalReasons(p.card, options.tribalSupport),
        ...generateColorPieReasons(p.card, pieStrength),
        ...cardReasons[p.card.oracleId],
      ];
    }
    reasoning.push(`${role}: placed ${placed} / ${need}`);
    totalRoleNeed += need;
    totalRolePlaced += placed;
  }

  // A role can undershoot its target not because the deck ran out of slots,
  // but because the chosen colors simply don't have enough matching cards
  // (the classic case: Control's counterspells target expects ~10 hard
  // counters, but a non-blue deck like Mardu has essentially none). Left
  // alone, that shortfall silently turns into extra land padding later
  // (Phase 2 pads any unfilled mainboard slot with basics), producing a
  // land-flooded, spell-starved deck. Instead, backfill the gap with the
  // best remaining nonland cards from the pool regardless of which specific
  // role they satisfy, so the deck still reaches its intended spell count.
  const roleShortfall = totalRoleNeed - totalRolePlaced;
  if (roleShortfall > 0) {
    const fallbackCandidates = pool
      .filter((c) => !used.has(c.oracleId) && !c.typeLine.includes("Land"))
      .map((card) => ({
        card,
        score: cardScore(
          card,
          entries,
          { ...effectiveOptions, keywordFocus: mergeAxesIntoKeywordFocus(options.keywordFocus, deckAxes) },
          targetAvgCmc
        ),
      }))
      .filter(({ score }) => Number.isFinite(score))
      .sort((a, b) => b.score - a.score);

    let backfilled = 0;
    for (const { card } of fallbackCandidates) {
      if (backfilled >= roleShortfall) break;
      const qty = recommendedCopyCount(card, "removal", roleShortfall - backfilled, options.format);
      entries.push({ card, quantity: qty, board: "main" });
      used.add(card.oracleId);
      backfilled += qty;
    }
    if (backfilled > 0) {
      reasoning.push(
        `Shortfall backfill: role targets undershot by ${roleShortfall} card(s), likely unavailable in this color identity (e.g. counterspells outside blue) — added ${backfilled} best-available nonland card(s) instead of letting it become extra land padding.`
      );
    }
  }

  // Role targets are a GUIDE for what to fill, not a hard ceiling — when seed
  // cards already satisfy several roles (need=0) and the remaining roles have
  // few or no legal candidates in this color identity (e.g. Control wants 10
  // counterspells but the deck is mono-black/white), the sum of real role
  // needs can land far below the nonland budget reserved earlier at
  // `availableNonlandSlots`. Without this pass, that reserved-but-unused
  // budget doesn't return to lands cleanly -- Phase 2 computes its OWN sane
  // land count from `recommendLandCount` (18-27), so the gap between the two
  // budgets survives Phase 2 and gets dumped wholesale into basic lands by
  // the final "pad to target size" step, producing a legal but land-flooded,
  // spell-starved deck (e.g. 35 lands / 25 spells in a 60-card deck). Spend
  // the rest of the reserved nonland budget on best-available candidates now,
  // before any land math happens, so that budget actually becomes playable
  // spells instead of silently reverting to land padding.
  const nonlandCopiesSoFar = entries.reduce((s, e) => s + e.quantity, 0);
  const unusedNonlandBudget = availableNonlandSlots - (nonlandCopiesSoFar - lockedNonlandCount);
  if (unusedNonlandBudget > 0) {
    const budgetCandidates = pool
      .filter((c) => !used.has(c.oracleId) && !c.typeLine.includes("Land"))
      .map((card) => ({
        card,
        score: cardScore(
          card,
          entries,
          { ...effectiveOptions, keywordFocus: mergeAxesIntoKeywordFocus(options.keywordFocus, deckAxes) },
          targetAvgCmc
        ),
      }))
      .filter(({ score }) => Number.isFinite(score))
      .sort((a, b) => b.score - a.score);

    let budgetFilled = 0;
    for (const { card } of budgetCandidates) {
      if (budgetFilled >= unusedNonlandBudget) break;
      const qty = recommendedCopyCount(card, "removal", unusedNonlandBudget - budgetFilled, options.format);
      entries.push({ card, quantity: qty, board: "main" });
      used.add(card.oracleId);
      budgetFilled += qty;
    }
    if (budgetFilled > 0) {
      reasoning.push(
        `Nonland-budget backfill: role needs (after seed) undershot the reserved ${availableNonlandSlots}-slot nonland budget by ${unusedNonlandBudget} — added ${budgetFilled} more best-available nonland card(s) so the budget becomes spells, not land padding.`
      );
    }
  }

  // ── Phase 2: mana base ──
  // Seed lands count toward the total; add dual/nonbasic fixing first, then basics.
  const seedLandTotal = seedLands.reduce((s, e) => s + e.quantity, 0);
  // Constructed 60-card decks stay inside the stable 23-25 land band unless the
  // caller asked for a specific count; a higher formula result is capped, not shipped.
  const landBudget = options.landCountTarget === undefined
    ? Math.min(recommendLandCount(entries, targetMainboardSize).recommended, isSingletonFormat(options.format) ? 99 : 25)
    : Math.max(seedLandTotal, options.landCountTarget);
  const idealGeneratedLands = Math.max(0, landBudget - seedLandTotal);

  // Guarantee the mana base has room. Without this guard, if locked/seed nonlands already
  // occupy more slots than (targetMainboardSize - landBudget), trimMainboardToSize is forced
  // to cut the freshly-added lands (the only unlocked cards), producing decks with as few
  // as 7 lands. Fix: shed the highest-CMC *unlocked* nonlands first; then cap generated
  // lands to whatever slots actually remain after locked cards are accounted for.
  const idealNonlandSlots = targetMainboardSize - landBudget - (options.landCountTarget === undefined ? seedLandTotal : 0);
  const currentNonlandTotal = entries.reduce((s, e) => s + e.quantity, 0);
  if (currentNonlandTotal > idealNonlandSlots) {
    const toShed = currentNonlandTotal - idealNonlandSlots;
    // Roles that are still AT or BELOW their target after Phase 1 are scarce
    // -- shedding from them would undo the very fill the caller asked for
    // (via archetype target or roleTargetOverrides). Roles placed well past
    // their target have slack and should absorb the cull first. Without
    // this, the CMC-first cull below disproportionately guts whichever
    // role happens to skew high-CMC (board wipes, top-end threats, etc.)
    // regardless of how scarce that role's target actually is -- true for
    // any archetype/role, not just this deck's board wipes.
    const currentRoleCounts: Partial<Record<RoleSlot, number>> = {};
    for (const slot of ROLE_ORDER) {
      currentRoleCounts[slot] = entries
        .filter((e) => matchesRole(slot, assignRoles(e.card)))
        .reduce((s, e) => s + e.quantity, 0);
    }
    // "Scarcity" = how far under (or at) target each role sits. A card's
    // scarcity score is the MAX scarcity across all roles it fulfills (a
    // card protected by any one scarce role stays protected).
    const scarcityScore = (card: CardRecord): number => {
      const roles = assignRoles(card);
      let maxScarcity = -Infinity;
      for (const slot of ROLE_ORDER) {
        if (!matchesRole(slot, roles)) continue;
        const tgt = target[slot] ?? 0;
        if (tgt <= 0) continue;
        const current = currentRoleCounts[slot] ?? 0;
        const scarcity = tgt - current; // >0 means still under target (protect)
        if (scarcity > maxScarcity) maxScarcity = scarcity;
      }
      return maxScarcity === -Infinity ? -1 : maxScarcity; // no positive-target role -> treat as slack (shed first)
    };
    const shedable = entries
      .filter((e) => !lockedIds.has(e.card.oracleId))
      .sort((a, b) => {
        const aScarcity = scarcityScore(a.card);
        const bScarcity = scarcityScore(b.card);
        if (aScarcity !== bScarcity) return aScarcity - bScarcity; // most negative (slack) shed first
        return b.card.cmc - a.card.cmc;
      });
    let remaining = toShed;
    for (const e of shedable) {
      if (remaining <= 0) break;
      const cut = Math.min(e.quantity, remaining);
      e.quantity -= cut;
      remaining -= cut;
    }
    for (let i = entries.length - 1; i >= 0; i--) if (entries[i].quantity <= 0) entries.splice(i, 1);
    const actualShed = toShed - remaining;
    if (actualShed > 0) {
      reasoning.push(
        `Mana-base reserve: shed ${actualShed} unlocked nonland cop${actualShed === 1 ? "y" : "ies"} (highest CMC first) to guarantee ${landBudget} land slot${landBudget === 1 ? "" : "s"}`
      );
    }
  }

  // Cap generated lands to the actual open slots. If locked nonlands claim all remaining
  // space, we generate only what fits and warn — forcing the user to reduce seed count.
  const placedNonlandCopies = entries.reduce((s, e) => s + e.quantity, 0);
  const availableLandSlots = Math.max(0, targetMainboardSize - placedNonlandCopies - seedLandTotal);
  const remainingLands = Math.min(idealGeneratedLands, availableLandSlots);
  if (remainingLands < idealGeneratedLands) {
    const lockedNonlandCopies = entries
      .filter((e) => lockedIds.has(e.card.oracleId))
      .reduce((s, e) => s + e.quantity, 0);
    reasoning.push(
      `Land-budget constraint: ${lockedNonlandCopies} locked nonland cop${lockedNonlandCopies === 1 ? "y" : "ies"} leave only ${availableLandSlots} slot${availableLandSlots === 1 ? "" : "s"} for lands ` +
      `(target ${landBudget}, generating ${seedLandTotal + remainingLands}). ` +
      `Reduce seed card count to reach the recommended mana base.`
    );
  }
  reasoning.push(
    `Mana base: ${landBudget} target lands (${seedLandTotal} from seed, ${remainingLands} generated lands to add)`
  );
  entries.push(...seedLands);

  // ── Classify colors into main / secondary / splash and compute per-color
  //    source targets BEFORE selecting any lands.  This is the fix for the
  //    "one green splash card → 10 Forests" class of bug: instead of treating
  //    every color in effectiveColors as symmetric, we now assign role-aware
  //    target source counts and honour hard caps for splash colors.
  const nonlandEntriesForClassify = entries.filter((e) => !e.card.typeLine.includes("Land"));
  const colorSourceRecs = recommendColorSources(nonlandEntriesForClassify, landBudget);
  const colorTargets = classifyColorRoles(colorSourceRecs, nonlandEntriesForClassify, targetMainboardSize);
  if (colorTargets.length > 0) {
    const rolesSummary = colorTargets
      .map((t) => `${t.color}=${t.role}(target ${t.targetSources}src)`)
      .join(", ");
    reasoning.push(`Mana-base roles: ${rolesSummary}`);
  }

  const generatedLands = pickManaBaseLands(allCards, colorTargets, effectiveColors, remainingLands, seedLands, effectiveOptions.format);
  entries.push(...generatedLands);
  const generatedDualCount = generatedLands
    .filter((e) => !BASIC_LAND_NAMES.has(e.card.name))
    .reduce((s, e) => s + e.quantity, 0);
  const generatedBasicCount = generatedLands
    .filter((e) => BASIC_LAND_NAMES.has(e.card.name))
    .reduce((s, e) => s + e.quantity, 0);
  if (generatedDualCount > 0 || generatedBasicCount > 0) {
    reasoning.push(
      `Mana base: included ${generatedDualCount} dual/nonbasic fixing land${generatedDualCount === 1 ? "" : "s"} and ${generatedBasicCount} basic land${generatedBasicCount === 1 ? "" : "s"}`
    );
  }

  // Pad to target size with extra basics if anything fell short.
  // Choose the main/secondary-color basic with the greatest remaining source
  // deficit so padding goes where it is most needed rather than always
  // landing on whatever basic came first in generatedLands.
  let total = entries.reduce((s, e) => s + e.quantity, 0);
  if (total < targetMainboardSize) {
    const padDeficit = targetMainboardSize - total;
    // Re-compute current source counts across all lands chosen so far.
    const padSources: Record<string, number> = {};
    for (const t of colorTargets) padSources[t.color] = 0;
    for (const e of entries) {
      if (!e.card.typeLine.includes("Land")) continue;
      try {
        const ci = JSON.parse(e.card.colorIdentityJson) as ManaColor[];
        for (const c of ci) {
          if (c in padSources) padSources[c] = (padSources[c] ?? 0) + e.quantity;
        }
      } catch { /* ignore */ }
    }
    // Pick the color entry with the largest remaining deficit that is NOT a
    // splash (splashes keep their maxBasics cap).
    const basicLandEntries = entries.filter((e) => e.board === "main" && BASIC_LAND_NAMES.has(e.card.name));
    const bestPadEntry = basicLandEntries.filter((e) => {
      try {
        const ci = JSON.parse(e.card.colorIdentityJson) as ManaColor[];
        if (ci.length !== 1) return false;
        const t = colorTargets.find((x) => x.color === ci[0]);
        return !t || t.role !== "splash";
      } catch { return false; }
    }).sort((a, b) => {
      const getDeficit = (entry: DeckEntry) => {
        try {
          const ci = JSON.parse(entry.card.colorIdentityJson) as ManaColor[];
          if (ci.length !== 1) return -Infinity;
          const t = colorTargets.find((x) => x.color === ci[0]);
          return (t?.targetSources ?? 0) - (padSources[ci[0]] ?? 0);
        } catch { return -Infinity; }
      };
      return getDeficit(b) - getDeficit(a);
    })[0] ?? basicLandEntries[0];

    if (bestPadEntry) {
      bestPadEntry.quantity += padDeficit;
      reasoning.push(`Padded ${padDeficit} extra basic ${bestPadEntry.card.name}(s) to reach ${targetMainboardSize}`);
      total = entries.reduce((s, e) => s + e.quantity, 0);
    } else if (total < targetMainboardSize) {
      reasoning.push(`Could not pad (no basic lands found in DB) — short ${targetMainboardSize - total} cards`);
    }
  }
  if (total > targetMainboardSize) {
    const before = total;
    trimMainboardToSize(entries, targetMainboardSize, lockedIds);
    total = entries.reduce((s, e) => s + e.quantity, 0);
    if (total < before) reasoning.push(`Trimmed ${before - total} generated card${before - total === 1 ? "" : "s"} to respect ${targetMainboardSize}-card maximum`);
  }

  if (options.curveTargets) {
    fitInitialCurve(entries, pool, effectiveOptions, lockedIds, card => cardScore(card, entries, effectiveOptions, targetAvgCmc));
    reasoning.push('Applied approved soft composition curve targets to initial fill; legality and locked inputs take precedence.');
  }
  const baselineScore = deckScore(entries, effectiveOptions, targetAvgCmc);
  const baselineMainLandCount = countMainLands(entries);
  reasoning.push(
    `Baseline deck score: ${baselineScore.total.toFixed(1)} (cards ${baselineScore.cardScoreSum.toFixed(0)}, curve dev ${baselineScore.curveDeviation.toFixed(2)}, mana coverage ${(baselineScore.manaBaseCoverage * 100).toFixed(0)}%)`
  );

  // ── Phase 3: optimizer ──
  const iterations = options.optimizationIterations ?? 200;
  const optResult = optimize(entries, {
    pool,
    options: effectiveOptions,
    targetAvgCmc,
    locked: lockedIds,
    iterations,
    rng,
  });
  reasoning.push(
    `Optimizer: ${optResult.improvements} improvement(s) over ${optResult.steps} iterations → score ${optResult.finalScore.toFixed(1)}`
  );

  let finalEntries = optResult.entries;
  const optimizedMainLandCount = countMainLands(finalEntries);
  if (optimizedMainLandCount < baselineMainLandCount) {
    reasoning.push(
      `Optimizer guard: restored baseline mana base after land count dropped from ${baselineMainLandCount} to ${optimizedMainLandCount}`
    );
    finalEntries = cloneEntries(entries);
  }

  // Optimizer guard: role-slot floor. The optimizer swaps a card for the
  // top-scoring candidate from ONE of its matched role buckets (chosen at
  // random when a card fills multiple roles) -- it optimizes for raw score,
  // not for preserving the archetype's (or caller's roleTargetOverrides')
  // per-role counts. A dual-role card (e.g. a board wipe that's also
  // graveyard hate) can get swapped for a candidate that only satisfies the
  // OTHER role, silently dropping a role below the count Phase 1 deliberately
  // filled -- and this is invisible to deckScore, so nothing stops it.
  // Mirrors the land-floor guard above: if the optimizer let any
  // caller-relevant role regress below what Phase 1 achieved, restore the
  // pre-optimizer entries rather than accept a worse, silently-shrunk role
  // count. Generic across every archetype/role/override, keyed only off
  // live role counts, never a specific role name.
  const roleCountsIn = (list: DeckEntry[]): Partial<Record<RoleSlot, number>> => {
    const counts: Partial<Record<RoleSlot, number>> = {};
    for (const slot of ROLE_ORDER) {
      counts[slot] = list
        .filter((e) => matchesRole(slot, assignRoles(e.card)))
        .reduce((s, e) => s + e.quantity, 0);
    }
    return counts;
  };
  const baselineRoleCounts = roleCountsIn(entries);
  const optimizedRoleCounts = roleCountsIn(finalEntries);
  const regressedRoles = ROLE_ORDER.filter(
    // A role only counts as regressed when it fell below BOTH the Phase 1 count
    // and its target; trimming an oversupplied role is the optimizer working.
    (slot) =>
      (target[slot] ?? 0) > 0 &&
      (optimizedRoleCounts[slot] ?? 0) < Math.min(baselineRoleCounts[slot] ?? 0, target[slot] ?? 0)
  );
  if (regressedRoles.length > 0) {
    // Surgically restore only the missing copies for regressed roles from Phase 1
    // entries instead of discarding the entire 200+ iteration optimization run.
    let surgicallyRestored = true;
    const repaired = cloneEntries(finalEntries);
    const inRepaired = new Map(repaired.map((e) => [e.card.oracleId, e]));
    for (const slot of regressedRoles) {
      const floor = Math.min(baselineRoleCounts[slot] ?? 0, target[slot] ?? 0);
      let current = roleCountsIn(repaired)[slot] ?? 0;
      if (current >= floor) continue;
      const roleDonors = entries
        .filter((e) => e.board === "main" && !e.card.typeLine.includes("Land") && matchesRole(slot, assignRoles(e.card)))
        .sort((a, b) => cardScore(b.card, repaired, effectiveOptions, targetAvgCmc) - cardScore(a.card, repaired, effectiveOptions, targetAvgCmc));
      for (const restoreEntry of roleDonors) {
        if (current >= floor) break;
        const haveQty = inRepaired.get(restoreEntry.card.oracleId)?.quantity ?? 0;
        const canAdd = Math.min(restoreEntry.quantity - haveQty, floor - current);
        if (canAdd <= 0) continue;
        // Find lowest-scoring unlocked nonland entries in `repaired` that won't break another role floor
        let needed = canAdd;
        while (needed > 0) {
          const liveCounts = roleCountsIn(repaired);
          const victim = repaired
            .filter((e) => e.board === "main" && !e.card.typeLine.includes("Land") && !lockedIds.has(e.card.oracleId) && e.card.oracleId !== restoreEntry.card.oracleId)
            .filter((e) => {
              const r = assignRoles(e.card);
              if (matchesRole(slot, r)) return false;
              return ROLE_ORDER.every((other) => {
                if (!matchesRole(other, r)) return true;
                const otherFloor = Math.min(baselineRoleCounts[other] ?? 0, target[other] ?? 0);
                return (liveCounts[other] ?? 0) - 1 >= otherFloor;
              });
            })
            .sort((a, b) => cardScore(a.card, repaired, effectiveOptions, targetAvgCmc) - cardScore(b.card, repaired, effectiveOptions, targetAvgCmc))[0];
          if (!victim) break;
          victim.quantity -= 1;
          if (victim.quantity <= 0) {
            repaired.splice(repaired.indexOf(victim), 1);
            inRepaired.delete(victim.card.oracleId);
          }
          const existing = inRepaired.get(restoreEntry.card.oracleId);
          if (existing) {
            existing.quantity += 1;
          } else {
            const added: DeckEntry = { card: restoreEntry.card, quantity: 1, board: "main" };
            repaired.push(added);
            inRepaired.set(restoreEntry.card.oracleId, added);
          }
          current += 1;
          needed -= 1;
        }
      }
      if ((roleCountsIn(repaired)[slot] ?? 0) < floor) {
        surgicallyRestored = false;
        break;
      }
    }
    if (surgicallyRestored) {
      reasoning.push(
        `Optimizer guard: surgically restored ${regressedRoles.join(", ")} role floor(s) while preserving Phase 2 optimization gains`
      );
      finalEntries = repaired;
    } else {
      reasoning.push(
        `Optimizer guard: restored pre-optimizer role counts after ${regressedRoles.join(", ")} regressed below Phase 1 levels (${regressedRoles
          .map((slot) => `${slot}: ${optimizedRoleCounts[slot]} < ${baselineRoleCounts[slot]}`)
          .join("; ")})`
      );
      finalEntries = cloneEntries(entries);
    }
  }

  // Final invariant: regardless of any prior trim/optimizer step, never leave
  // the deck below the recommended land floor. If lands fell short, top up
  // with basics (color-balanced) by replacing the highest-cmc nonland slots.
  finalEntries = reconcileFloors(finalEntries, pool, lockedIds, effectiveOptions, targetAvgCmc, reasoning, (list) =>
    enforceLandFloor(list, landBudget, effectiveColors, allCards, lockedIds, targetMainboardSize, reasoning));

  // Recommended copy count for a nonland card once it's already in the
  // deck -- shared between Phase 3b (consolidating existing singletons)
  // and Phase 3c (promoting "strong-preference" seeds). Not clamped to the
  // card's current quantity, so it's safe to use as a promotion target.
  // Legendary/game-changer status is NOT a quantity cap here: the legend
  // rule only restricts the battlefield (one copy in play at a time), not
  // deck construction, and maxCopiesForCard already reflects that -- a
  // Legendary or game-changer card is capped by the same role-based logic
  // as everything else.
  const idealQty = (e: DeckEntry): number => {
    const cap = Math.min(maxCopiesForCard(e.card, effectiveOptions.format), 4);
    const roles = assignRoles(e.card);
    if (roles.includes("BoardWipe")) return Math.min((interactionTarget(effectiveOptions.metaProfile, effectiveOptions.archetype, targetMainboardSize)?.sweeper ?? 0) > 0 ? 2 : 1, cap);
    if (isThreat(roles) && e.card.cmc <= 2) return Math.min(4, cap);
    return Math.min(3, cap);
  };

  // ── Phase 3b: copy-count consolidation ───────────────────────────────────
  // The optimizer swaps one card for another, always keeping the outgoing
  // quantity. A board-wipe slot (1 copy) swapped for a 4-of threat stays at
  // 1 copy. After 200 iterations this fills the deck with singletons.
  // This pass scores every unlocked nonland with full deckAxes, then
  // redistributes copies budget-neutrally:
  //   - top-scored cards gain copies toward their recommended count
  //   - bottom-scored cards donate copies (floor: 1 each) to fund those gains
  // Locked seeds and lands are never touched.
  {
    const mainNonlands = finalEntries.filter(
      (e) => e.board === "main" && !e.card.typeLine.includes("Land")
    );
    const totalNonlandCopies = mainNonlands.reduce((s, e) => s + e.quantity, 0);
    const singletonsBefore = mainNonlands.filter((e) => e.quantity === 1).length;

    // Only run when there are meaningful singletons to fix.
    if (!options.curveTargets && singletonsBefore > mainNonlands.length / 3) {
      // Score with full deckAxes now available.
      const scoredFinal = mainNonlands
        .map((e) => ({
          entry: e,
          score: cardScore(e.card, finalEntries, effectiveOptions, targetAvgCmc),
          isLocked: lockedIds.has(e.card.oracleId),
        }))
        .sort((a, b) => b.score - a.score); // descending: best first

      // Two-pointer: i walks top (promotion candidates), j walks bottom (donors).
      // We mutate entry.quantity in-place since these are the same objects in finalEntries.
      let i = 0;
      let j = scoredFinal.length - 1;
      while (i < j) {
        const top = scoredFinal[i];
        const bot = scoredFinal[j];
        const want = idealQty(top.entry);
        if (top.entry.quantity >= want) { i++; continue; }
        if (bot.entry.quantity <= 1) { j--; continue; }
        // A transfer only conserves total copies when BOTH sides can move:
        // the donor gives up a copy AND the recipient receives it. If either
        // side is locked, that half of the transfer can't happen -- and
        // applying only the other half silently inflates or shrinks the
        // deck's total card count (the actual bug: a locked donor with an
        // unlocked recipient granted a free +1 with no matching -1). When
        // one side is locked, there's nothing valid this pair can do, so
        // skip past whichever side is locked and re-evaluate.
        if (top.isLocked) { i++; continue; }
        if (bot.isLocked) { j--; continue; }
        bot.entry.quantity -= 1;
        top.entry.quantity += 1;
        // If bot is now at 1, advance j; if top has reached its want, advance i.
        if (bot.entry.quantity <= 1) j--;
        if (top.entry.quantity >= want) i++;
      }

      // Verify total is unchanged.
      const newTotal = mainNonlands.reduce((s, e) => s + e.quantity, 0);
      if (newTotal !== totalNonlandCopies) {
        // Drift guard: shouldn't happen, but log it.
        reasoning.push(`Copy consolidation drift: ${newTotal} vs ${totalNonlandCopies} — skipped`);
      } else {
        const singletonsAfter = mainNonlands.filter((e) => e.quantity === 1).length;
        if (singletonsAfter < singletonsBefore) {
          reasoning.push(
            `Copy consolidation: ${singletonsBefore} singleton${singletonsBefore === 1 ? "" : "s"} \u2192 ${singletonsAfter}; ` +
            `top-scored nonlands promoted toward recommended copy counts`
          );
        }
      }
    }
  }

  // ── Phase 3c: seed quantity promotion ("strong-preference" seeds only) ────
  // "locked-core" seeds (the default) are exact: the count you seed with is
  // the count you get -- Phase 3b above never touches locked seeds either
  // direction. "strong-preference" instead treats each seed's imported
  // quantity as a FLOOR, not a ceiling: seeds may be promoted toward their
  // recommended copy count (idealQty -- same role-based heuristic Phase 3b
  // uses, capped only by the format's max-copy rule; Legendary/game-changer
  // status does NOT lower the cap, since the legend rule only restricts the
  // battlefield, not deck construction), funded by trading a copy away from
  // the lowest-scoring unlocked, non-seed, non-focus nonland in the deck.
  // Donors never drop below 1 copy; seeds here only ever GAIN copies
  // (never lose any), so a seed can never end up below what was imported.
  // Focus entries and locked-core seeds are completely untouched.
  //
  // Role floor: donating is pure score-order otherwise, which has no idea
  // that a card is (say) the deck's only counterspell -- it would happily
  // drain removal/counterspells/board wipes/card draw/ramp/threats below
  // the archetype's own target for that role just because those cards
  // scored lowest for unrelated reasons. So a donation is skipped whenever
  // it would drop any role the donor satisfies below target[slot], using
  // the same roleCountsIn/matchesRole/target machinery as the optimizer's
  // role-floor guard above, tracked live as donations happen (a role can't
  // be drained past target one copy at a time by several "individually
  // safe" donations either).
  if (resolvedSeedPolicy === "strong-preference" && seedEntries.length > 0) {
    const seedOracleIds = new Set(seedEntries.map((e) => e.card.oracleId));
    const quantityLockedSeedIds = new Set(
      seedEntries.filter((e) => e.quantityLocked).map((e) => e.card.oracleId)
    );
    const promotable = finalEntries
      .filter(
        (e) =>
          e.board === "main" &&
          !e.card.typeLine.includes("Land") &&
          seedOracleIds.has(e.card.oracleId) &&
          !quantityLockedSeedIds.has(e.card.oracleId) // pinned count -- never a promotion target
      )
      .map((e) => ({
        entry: e,
        score: cardScore(e.card, finalEntries, effectiveOptions, targetAvgCmc),
        want: idealQty(e),
      }))
      .sort((a, b) => b.score - a.score); // best seeds get first claim on donated copies

    const donors = finalEntries
      .filter((e) => e.board === "main" && !e.card.typeLine.includes("Land") && !lockedIds.has(e.card.oracleId))
      .map((e) => ({ entry: e, score: cardScore(e.card, finalEntries, effectiveOptions, targetAvgCmc) }))
      .sort((a, b) => a.score - b.score); // worst unlocked cards donate first

    const liveRoleCounts = roleCountsIn(finalEntries);
    const roleFloorBlockedRoles = new Set<RoleSlot>();
    const roleFloorBlocks = (donorCard: CardRecord): boolean => {
      let blocked = false;
      for (const slot of ROLE_ORDER) {
        const tgt = target[slot] ?? 0;
        if (tgt <= 0 || !matchesRole(slot, assignRoles(donorCard))) continue;
        if ((liveRoleCounts[slot] ?? 0) - 1 < tgt) {
          roleFloorBlockedRoles.add(slot);
          blocked = true;
        }
      }
      return blocked;
    };

    let promoted = 0;
    let roleFloorSkips = 0;
    let di = 0;
    for (const p of promotable) {
      while (p.entry.quantity < p.want) {
        while (
          di < donors.length &&
          (donors[di].entry.quantity <= 1 || roleFloorBlocks(donors[di].entry.card))
        ) {
          if (donors[di].entry.quantity > 1) roleFloorSkips++;
          di++;
        }
        if (di >= donors.length) break;
        donors[di].entry.quantity -= 1;
        p.entry.quantity += 1;
        for (const slot of ROLE_ORDER) {
          if (matchesRole(slot, assignRoles(donors[di].entry.card))) {
            liveRoleCounts[slot] = (liveRoleCounts[slot] ?? 0) - 1;
          }
        }
        promoted++;
      }
    }
    if (promoted > 0) {
      reasoning.push(
        `Seed promotion (strong-preference): +${promoted} cop${promoted === 1 ? "y" : "ies"} added to seed card(s) toward their recommended count, funded by the lowest-scoring unlocked nonland(s)`
      );
    }
    if (roleFloorSkips > 0) {
      reasoning.push(
        `Seed promotion role floor: skipped ${roleFloorSkips} donor cop${roleFloorSkips === 1 ? "y" : "ies"} that would have dropped ${Array.from(roleFloorBlockedRoles).join(", ")} below its archetype target`
      );
    }
  }

  const finalMainProfiles = finalEntries
    .filter((e) => e.board === "main" && !e.card.typeLine.includes("Land"))
    .map((e) => buildSynergyProfile(e.card));
  for (const e of finalEntries) {
    if (e.card.typeLine.includes("Land")) continue;
    if (!cardReasons[e.card.oracleId]) {
      cardReasons[e.card.oracleId] = [
        ...generateTribalReasons(e.card, options.tribalSupport),
        ...generateColorPieReasons(e.card, pieStrength),
        ...generateCardReasons(
        buildSynergyProfile(e.card),
        deckAxes,
        finalMainProfiles,
        "optimized"
        ),
      ];
    }
  }

  // Copy passes above can undo the floors; restore them and measure the result.
  finalEntries = reconcileFloors(finalEntries, pool, lockedIds, effectiveOptions, targetAvgCmc, reasoning, (list) =>
    enforceLandFloor(list, landBudget, effectiveColors, allCards, lockedIds, targetMainboardSize, reasoning));
  if (effectiveOptions.fitnessSearch) {
    const field = buildFieldProfiles(
      resolveFieldDecks((effectiveOptions.fieldSnapshot ?? getGauntletSnapshot("bo1")).archetypes as unknown as FieldDeckSource[], allCards),
    );
    const basics = allCards.filter((c) => /^Basic Land/.test(c.typeLine) && !/Snow/.test(c.typeLine) && c.name !== "Wastes" && effectiveColors.some((k) => c.producedManaJson?.includes(`"${k}"`)));
    const found = fitnessSearch(finalEntries, {
      pool,
      basics: [...new Map(basics.map((c) => [c.oracleId, c])).values()],
      options: effectiveOptions,
      locked: lockedIds,
      targetAvgCmc,
      fitness: { field, plan: effectiveOptions.comboPlan, archetype: effectiveOptions.archetype, deckSize: targetMainboardSize, locked: lockedIds },
      iterations: effectiveOptions.fitnessSearch.iterations,
      seed: effectiveOptions.fitnessSearch.seed,
    });
    finalEntries = found.entries;
    reasoning.push(
      `Fitness search: ${found.accepted}/${found.evaluated} swaps kept, modelled field win rate ${(found.before.total * 100).toFixed(1)}% -> ${(found.after.total * 100).toFixed(1)}% (screw ${(found.after.goldfish.screwRate * 100).toFixed(0)}%, colour screw ${(found.after.goldfish.colourScrewRate * 100).toFixed(0)}%, flood ${(found.after.goldfish.floodRate * 100).toFixed(0)}%, mean goldfish kill turn ${found.after.goldfish.meanKillTurn.toFixed(1)})`,
      ...found.log.map((l) => `  Fitness swap ${l}`),
    );
  }
  finalEntries = repairPlayability(finalEntries, pool, lockedIds, effectiveOptions, targetAvgCmc, reasoning, (list) =>
    enforceLandFloor(list, landBudget, effectiveColors, allCards, lockedIds, targetMainboardSize, reasoning));
  if (options.curveTargets) {
    fitInitialCurve(finalEntries, pool, effectiveOptions, lockedIds, (card) =>
      cardScore(card, finalEntries, effectiveOptions, targetAvgCmc)
    );
  }
  const surrogate = surrogateMetrics(finalEntries, { trials: 1500, plan: effectiveOptions.comboPlan });
  reasoning.push(
    `Early-game surrogate (${surrogate.trials} games): play by T2 ${(surrogate.playByTurn2 * 100).toFixed(0)}%, mana used T1-5 ${(surrogate.manaEfficiency * 100).toFixed(0)}%, land stumble ${(surrogate.stumbleRate * 100).toFixed(0)}%, answer by T4 ${(surrogate.answerByTurn4 * 100).toFixed(0)}%, two answers by T5 ${(surrogate.twoAnswersByTurn5 * 100).toFixed(0)}%` +
      (surrogate.planByTurn6 !== null ? `, plan assembled by T6 ${(surrogate.planByTurn6 * 100).toFixed(0)}%` : "")
  );

  // ── Phase 4: optional sideboard ──
  if (options.generateSideboard) {
    const side = generateSideboard(finalEntries, allCards, effectiveOptions);
    finalEntries = [...finalEntries, ...side];
    reasoning.push(
      `Sideboard: ${side.reduce((s, e) => s + e.quantity, 0)} of ${formatRules.sideboardSize ?? 0} available slot(s) generated against typical meta`
    );
  }

  const compositionNotes = compositionWarnings(finalEntries, effectiveOptions);
  reasoning.push(...compositionNotes);
  const finalScore = deckScore(finalEntries, effectiveOptions, targetAvgCmc);
  const scoreBreakdown = buildScoreBreakdown(finalEntries, effectiveOptions, targetAvgCmc);

  // ── New sonar.md metrics ─────────────────────────────────────────────────
  const mythicViability = computeMythicViability(
    finalEntries.filter((e) => e.board === "main"),
    options.archetype,
    {
      colors: options.colors,
      format: options.format,
      playEnvironment: options.playEnvironment,
      liveWinRate: options.liveWinRate ?? null,
    },
  );
  const tempoScore = computeTempoScore(
    finalEntries.filter((e) => e.board === "main"),
    options.archetype,
  );
  const cardAdvantageScore = computeCardAdvantageScore(
    finalEntries.filter((e) => e.board === "main"),
  );
  const synergyViolations = validateSynergyPairs(finalEntries, options.archetype);
  const ruleOfNineWarnings = enforceRuleOfNine(finalEntries, options.archetype);

  if (ruleOfNineWarnings.length > 0) {
    reasoning.push(...ruleOfNineWarnings);
  }
  if (synergyViolations.length > 0) {
    reasoning.push(
      ...synergyViolations.map((v) =>
        `Synergy constraint [${v.severity}] ${v.constraintId}: ${v.description} (${v.sourceCount}/${v.requiredSources} sources)`
      ),
    );
  }

  // Per-axis confidence over the assembled deck's nonland cards — surfaces how
  // dominant vs. marginal each detected axis actually is, rather than a flat list.
  const axisConfidence = inferPrimaryAxesDetailed(finalMainProfiles);
  if (axisConfidence.length > 0) {
    reasoning.push(
      `Axis confidence: ${axisConfidence
        .map((a) => `${a.axis} ${Math.round(a.confidence * 100)}% (${a.coverage} card${a.coverage === 1 ? "" : "s"})`)
        .join(", ")}`,
    );
  }

  // Seed-synergy feasibility gate: color-agnostic, deck-agnostic structural
  // check (recommendColorSources() under the hood) run on the ACTUAL finished
  // deck. Only active when this call was given a seed (seedSynergyContext set
  // above). See seedSynergy.ts::checkFeasibility — already generalized.
  let seedFeasibilityFlags: { severity: "fail" | "warn"; message: string }[] | undefined;
  if (seedSynergyContext) {
    const finalCounts = tallyRoleCounts(
      finalEntries.filter((e) => e.board === "main"),
      seedSynergyContext.seedPackage,
      seedSynergyContext.resourceSpec
    );
    const flags = checkFeasibility(
      finalCounts,
      finalEntries.filter((e) => e.board === "main"),
      seedSynergyContext.roleTargets
    );
    if (flags.length > 0) {
      seedFeasibilityFlags = flags;
      reasoning.push(
        ...flags.map((f) => `Seed feasibility [${f.severity}]: ${f.message}`)
      );
    }
  }

  const diagnostics: GenerationDiagnostic = {
    reasoning,
    surrogate,
    deckScore: finalScore.total,
    cardScoreSum: finalScore.cardScoreSum,
    curveDeviation: finalScore.curveDeviation,
    manaBaseCoverage: finalScore.manaBaseCoverage,
    optimizerSteps: optResult.steps,
    primaryAxes: deckAxes,
    axisConfidence,
    seedFeasibilityFlags,
  };

  const finalDeckSynergyGraph = buildDeckSynergyGraph(finalEntries);
  const comboChains = detectComboChains(finalDeckSynergyGraph);
  const verifiedCombos = (effectiveOptions.comboSynergyContext?.verifiedCombos ?? [])
    .filter((combo) => isComboPackagePresent(combo, finalEntries));
  if (effectiveOptions.comboPlan) {
    const planProbability = planAssemblyProbability(finalEntries, effectiveOptions.comboPlan);
    reasoning.push(`Combo plan: ${(planProbability * 100).toFixed(1)}% chance the hub, a partner${effectiveOptions.comboPlan.requireStarter ? " and a starter" : ""} are all in hand by turn 6 on the play (hypergeometric, final deck)`);
  }
  if (comboChains.length > 0 || verifiedCombos.length > 0) {
    const curatedComplete = verifiedCombos.filter((combo) => combo.source === "Commander Spellbook").length;
    const localComplete = verifiedCombos.length - curatedComplete;
    reasoning.push(
      `Combo signals: ${comboChains.length} heuristic chain(s)/cycle(s), ` +
      `${localComplete} locally detected and ${curatedComplete} curated package(s) present in the final deck; not a gameplay proof`,
    );
  }

  const validation = validateGenerationResult(finalEntries, options);
  if (!validation.legal) {
    reasoning.push(
      ...validation.violations.map((violation) =>
        `Final deck validation [${violation.rule}]: ${violation.message}`
      ),
    );
  }

  return {
    scoringOptions: effectiveOptions,
    ...(composition ? { warnings: compositionNotes } : {}),
    entries: finalEntries,
    archetype: options.archetype,
    totalCards: finalEntries.reduce((s, e) => s + e.quantity, 0),
    diagnostics,
    validation,
    seededCards,
    focusedCards,
    cardReasons,
    scoreBreakdown,
    scenarioCoverage: finalScore.scenarioCoverage,
    mythicViability,
    tempoScore,
    cardAdvantageScore,
    synergyViolations,
    deckSynergyGraph: finalDeckSynergyGraph,
    comboChains,
    verifiedCombos,
  };
}

// ─── helpers ────────────────────────────────────────────────────────────────

function fillRole(
  role: RoleSlot,
  pool: CardRecord[],
  used: Set<string>,
  deckSoFar: DeckEntry[],
  need: number,
  target: RoleTarget,
  options: GenerateOptions,
  targetAvgCmc: number,
  spellRatio: GenerateOptions["spellRatio"],
  deckAxes: MechanicAxis[]
): DeckEntry[] {
  const candidates = pool.filter((c) => {
    if (used.has(c.oracleId)) return false;
    const roles = assignRoles(c);
    if (!matchesRole(role, roles, c, options)) return false;
    if (role === "threats" && spellRatio) {
      const isCreature = c.typeLine.includes("Creature");
      if (spellRatio === "creature-heavy" && !isCreature) return false;
      if (spellRatio === "spell-heavy" && isCreature) return false;
    }
    return true;
  });

  const inCurve = candidates.filter((c) => c.cmc <= target.maxAvgCmc + 1);
  const outCurve = candidates.filter((c) => c.cmc > target.maxAvgCmc + 1);
  const candidatePool = [...inCurve, ...outCurve];
  const mergedOptions = { ...options, keywordFocus: mergeAxesIntoKeywordFocus(options.keywordFocus, deckAxes) };

  if (!options.seedSynergyContext) {
    const ordered = candidatePool
      .map((card) => ({
        card,
        score: cardScore(card, deckSoFar, mergedOptions, targetAvgCmc),
      }))
      .filter(({ score }) => Number.isFinite(score))
      .sort((a, b) => b.score - a.score);

    const result: DeckEntry[] = [];
    let placed = 0;
    for (const { card } of ordered) {
      if (placed >= need) break;
      const qty = recommendedCopyCount(card, role, need - placed, options.format);
      result.push({ card, quantity: qty, board: "main" });
      placed += qty;
    }
    return result;
  }

  const result: DeckEntry[] = [];
  const pickedIds = new Set<string>();
  let placed = 0;
  while (placed < need) {
    const workingDeck = [...deckSoFar, ...result];
    let bestCard: CardRecord | null = null;
    let bestScore = -Infinity;
    for (const card of candidatePool) {
      if (pickedIds.has(card.oracleId)) continue;
      const score = cardScore(card, workingDeck, mergedOptions, targetAvgCmc);
      // scoreCandidate uses -Infinity as a hard seed-role veto. Exclude it
      // before placement rather than merely sorting it below valid candidates.
      if (!Number.isFinite(score)) continue;
      if (score > bestScore) {
        bestScore = score;
        bestCard = card;
      }
    }
    if (!bestCard) break;
    pickedIds.add(bestCard.oracleId);
    const qty = recommendedCopyCount(bestCard, role, need - placed, options.format);
    result.push({ card: bestCard, quantity: qty, board: "main" });
    placed += qty;
  }
  return result;
}

function recommendedCopyCount(card: CardRecord, role: RoleSlot, remainingNeed: number, format?: GenerateOptions["format"]): number {
  const cap = maxCopiesForCard(card, format);

  // Preserve special "any number" cards when the database/card text allows it.
  if (cap > 4) return Math.min(cap, remainingNeed);

  // Singleton formats (Commander/Brawl): one copy per card, always. Their
  // deckbuilding constraint is variety, not redundancy.
  if (isSingletonFormat(format)) {
    return Math.min(cap, remainingNeed, 1);
  }

  // 60-card constructed: playsets first. Consistency is the dominant property
  // of a constructed deck, and capping every role at 1-3 copies produced decks
  // of 17-19 distinct two-ofs that never resembled a real list. Real lists put
  // roughly 70% of their nonland copies into four-ofs across ~12 distinct
  // cards. Legendary and sweepers stay below four because redundancy is
  // genuinely wasted there.
  const legendary = card.typeLine.includes("Legendary");

  switch (role) {
    case "boardWipes":
      return Math.min(cap, remainingNeed, legendary ? 1 : 2);
    case "removal":
    case "counterspells":
      return Math.min(cap, remainingNeed, legendary ? 3 : 4);
    case "cardDraw":
      return Math.min(cap, remainingNeed, legendary ? 2 : 3);
    case "ramp":
      return Math.min(cap, remainingNeed, card.cmc <= 2 ? 4 : legendary ? 2 : 3);
    case "threats":
      return Math.min(cap, remainingNeed, legendary ? 3 : card.cmc <= 4 ? 4 : 3);
  }
}

function buildFocusEntries(
  focusSourceEntries: DeckEntry[],
  options: GenerateOptions,
  _target: RoleTarget,
  targetAvgCmc: number,
  reasoning: string[]
): DeckEntry[] {
  const byOracle = new Map<string, DeckEntry>();
  for (const entry of focusSourceEntries) {
    const existing = byOracle.get(entry.card.oracleId);
    if (existing) existing.quantity += entry.quantity;
    else byOracle.set(entry.card.oracleId, { card: entry.card, quantity: entry.quantity, board: "main" });
  }

  const ordered = [...byOracle.values()]
    .map((entry) => ({
      entry,
      score: cardScore(entry.card, [], options, targetAvgCmc),
    }))
    .sort((a, b) => b.score - a.score);

  const result: DeckEntry[] = [];
  for (const { entry } of ordered) {
    const qty = recommendedFocusCopyCount(entry.card, entry.quantity, targetAvgCmc, options.format);
    if (qty <= 0) continue;
    result.push({ card: entry.card, quantity: qty, board: "main" });
    reasoning.push(`Focus: ${entry.card.name} set to ${qty} cop${qty === 1 ? "y" : "ies"} (current ${entry.quantity}, cap ${maxCopiesForCard(entry.card, options.format)})`);
  }

  reasoning.push(`Focus: preserved ${result.length} unique build-around card(s); no strategy card was dropped by an arbitrary focus budget`);

  return result;
}

function recommendedFocusCopyCount(card: CardRecord, currentQuantity: number, targetAvgCmc: number, format?: GenerateOptions["format"]): number {
  const cap = Math.min(maxCopiesForCard(card, format), 4);
  if (cap <= 0) return 0;

  const roles = assignRoles(card);
  let desired = card.cmc <= 2 ? 4 : 3;

  if (roles.includes("BoardWipe")) desired = 1;
  else if (isThreat(roles) && card.cmc <= targetAvgCmc + 0.75) desired = 4;
  else if (isThreat(roles)) desired = 3;
  else if (roles.includes("Removal") || roles.includes("Counterspell") || roles.includes("CardDraw") || roles.includes("Ramp")) desired = 3;
  else if (roles.includes("Enabler") || roles.includes("Payoff")) desired = card.cmc <= 2 ? 4 : 3;

  if (card.typeLine.includes("Legendary") || card.gameChanger) desired = Math.min(desired, 2);
  if (card.cmc >= targetAvgCmc + 2) desired = Math.min(desired, 2);

  // Build-around should preserve the user's strategy core, not explode every
  // imported 1-of into a 3–4-of package that crowds out all new candidates.
  // When the user explicitly supplied multiple copies (e.g. 4-of build-around),
  // honour their requested copy count up to the format cap.
  if (currentQuantity > 1) {
    return Math.max(1, Math.min(cap, currentQuantity));
  }
  return Math.max(1, Math.min(cap, currentQuantity, desired));
}

function matchesRole(slot: RoleSlot, roles: CardRole[], card?: CardRecord, options?: GenerateOptions): boolean {
  switch (slot) {
    case "threats": {
      if (isThreat(roles)) return true;
      if (!card) return false;
      const text = (card.oracleText ?? "").toLowerCase();
      // Scaling/synergy creatures (e.g. Essence Channeler, Ajani's Pridemate, Aerith)
      // whose base power is < 3 are still primary threats.
      if (card.typeLine.includes("Creature") && /\+1\/\+1 counter|whenever you gain life|lifelink/.test(text)) {
        return true;
      }
      // Proactive synergy engine pieces (e.g. Authority of the Consuls, Space-Time Anomaly,
      // The Water Crystal) that don't belong to interaction/draw/ramp compete for threat slots.
      if (
        options?.seedSynergyContext &&
        (roles.includes("Enabler") || roles.includes("Payoff") || roles.includes("Lifegain")) &&
        !roles.includes("Removal") &&
        !roles.includes("BoardWipe") &&
        !roles.includes("Counterspell") &&
        !roles.includes("CardDraw") &&
        !roles.includes("Ramp")
      ) {
        return true;
      }
      return false;
    }
    case "removal":      return roles.includes("Removal") && (!card || !isNarrowAnswer(card));
    case "boardWipes":   return roles.includes("BoardWipe") && (!card || card.cmc >= 3 || isEarlySweeper(card));
    case "counterspells":return roles.includes("Counterspell");
    case "cardDraw":     return roles.includes("CardDraw");
    case "ramp":         return roles.includes("Ramp") || Boolean(card && card.cmc <= 4 && /\bspells? you cast cost \{[1-9]\}/i.test(card.oracleText ?? ""));
  }
}

function pickBasicLands(
  allCards: CardRecord[],
  colors: ManaColor[],
  count: number
): DeckEntry[] {
  if (count <= 0) return [];

  if (colors.length === 0) {
    const wastes = resolveBasicLand(allCards, "Wastes");
    return [{ card: wastes, quantity: count, board: "main" }];
  }

  const perColor = Math.floor(count / colors.length);
  const remainder = count - perColor * colors.length;
  const entries: DeckEntry[] = [];

  colors.forEach((color, i) => {
    const name = BASIC_BY_COLOR[color];
    const land = resolveBasicLand(allCards, name);
    const qty = perColor + (i < remainder ? 1 : 0);
    if (qty > 0) entries.push({ card: land, quantity: qty, board: "main" });
  });

  return entries;
}

/**
 * Demand-driven mana base picker.
 *
 * The OLD version treated every color in `colors` as a symmetric peer: it
 * divided basic land slots evenly and equalised land counts across all
 * colors.  That produced catastrophic results for splash colors (e.g. one
 * green card → 10 Forests).
 *
 * The NEW version works from `colorTargets`, which already encodes:
 *   - role (main / secondary / splash)
 *   - targetSources: how many effective sources this color needs
 *   - maxBasics: hard cap on basic lands for this color (splashes = 2)
 *
 * Algorithm:
 *   1. Fill fixing slots with dual lands, preferring those that serve the
 *      largest combined source deficit.  Count each dual as a source for
 *      each of its colors.
 *   2. Fill remaining basic slots using a deficit-aware greedy loop:
 *      always add a basic for the color with the largest positive
 *      (targetSources − currentSources) that has not yet hit maxBasics.
 *   3. If all targets are satisfied but slots remain, distribute extras to
 *      main colors proportionally (overflow safety net).
 */
function pickManaBaseLands(
  allCards: CardRecord[],
  colorTargets: ColorRoleTarget[],
  colors: ManaColor[],
  count: number,
  seedLands: DeckEntry[],
  format?: GenerateOptions["format"]
): DeckEntry[] {
  if (count <= 0) return [];

  // Fall back to simple even split when there is no role information or only
  // one color — this keeps mono-color and colorless decks working.
  if (colorTargets.length === 0 || colors.length < 2) {
    return pickBasicLands(allCards, colors, count);
  }

  const entries: DeckEntry[] = [];
  const existingByOracle = new Map(seedLands.map((e) => [e.card.oracleId, e.quantity]));

  // Build initial current-sources map from seed lands.
  const currentSources: Record<string, number> = {};
  for (const t of colorTargets) currentSources[t.color] = 0;
  for (const sl of seedLands) {
    try {
      const ci = JSON.parse(sl.card.colorIdentityJson) as ManaColor[];
      for (const c of ci) {
        if (c in currentSources) currentSources[c] = (currentSources[c] ?? 0) + sl.quantity;
      }
    } catch { /* ignore */ }
  }

  // Build per-color target and cap maps.
  const targetMap: Record<string, number> = {};
  const maxBasicsMap: Record<string, number> = {};
  for (const t of colorTargets) {
    targetMap[t.color] = t.targetSources;
    maxBasicsMap[t.color] = t.maxBasics;
  }

  // ── Step 1: dual / fixing lands ────────────────────────────────────────
  // Allocate roughly 60 % of remaining slots to fixing (same rough split as
  // before), but later we can recover any wasted fixing slots into basics.
  const seedLandTotal = seedLands.reduce((sum, e) => sum + e.quantity, 0);
  const totalLandTarget = seedLandTotal + count;
  const fixingSlots = Math.max(0, count - recommendedBasicLandReserve(colors, totalLandTarget));
  let remainingFixing = fixingSlots;
  const maxTier3Taplands = colors.length === 2 ? 2 : 4;
  let tier3Used = 0;

  for (const suggestion of recommendDualLands(allCards, colors, fixingSlots, format)) {
    if (remainingFixing <= 0) break;
    if (suggestion.tier === 3 && tier3Used >= maxTier3Taplands) continue;
    const already = existingByOracle.get(suggestion.card.oracleId) ?? 0;
    const available = Math.max(0, maxCopiesForCard(suggestion.card, format) - already);

    // Greedy cap: don't add a dual if it would push BOTH of its colors past
    // their target (i.e. it's useless for source coverage).
    let ci: ManaColor[] = [];
    try { ci = JSON.parse(suggestion.card.colorIdentityJson) as ManaColor[]; } catch { /* ignore */ }
    const wouldHelp = ci.some((c) => (currentSources[c] ?? 0) < (targetMap[c] ?? 0));
    if (!wouldHelp) continue;

    const tierCap = suggestion.tier === 3 ? Math.max(0, maxTier3Taplands - tier3Used) : suggestion.quantity;
    const qty = Math.min(remainingFixing, suggestion.quantity, tierCap, available);
    if (qty <= 0) continue;
    entries.push({ card: suggestion.card, quantity: qty, board: "main" });
    remainingFixing -= qty;
    if (suggestion.tier === 3) tier3Used += qty;
    // Update current sources for each color the dual produces.
    for (const c of ci) {
      if (c in currentSources) currentSources[c] = (currentSources[c] ?? 0) + qty;
    }
  }

  // ── Step 2: basics via deficit-aware greedy loop ───────────────────────
  const usedFixing = fixingSlots - remainingFixing;
  const basicSlotsAvailable = count - usedFixing;

  const basicCounts: Record<string, number> = {};
  for (const t of colorTargets) basicCounts[t.color] = 0;

  let slotsLeft = basicSlotsAvailable;

  // Ensure each pip-bearing color with basic headroom gets at least 1-2 basic
  // lands when basic slots permit (enables Verge-style basic checks and fetches).
  for (const t of colorTargets) {
    if (slotsLeft <= 0) break;
    const minBasics = Math.min(2, maxBasicsMap[t.color] ?? 0);
    while (slotsLeft > 0 && (basicCounts[t.color] ?? 0) < minBasics) {
      basicCounts[t.color] = (basicCounts[t.color] ?? 0) + 1;
      currentSources[t.color] = (currentSources[t.color] ?? 0) + 1;
      slotsLeft--;
    }
  }

  // First pass: fill deficits up to target, respecting maxBasics cap.
  while (slotsLeft > 0) {
    // Find the color with the largest positive deficit that still has basic headroom.
    let bestColor: ManaColor | null = null;
    let bestDeficit = 0;
    for (const t of colorTargets) {
      const deficit = (targetMap[t.color] ?? 0) - (currentSources[t.color] ?? 0);
      const basicsUsed = basicCounts[t.color] ?? 0;
      const basicsAllowed = maxBasicsMap[t.color] ?? 999;
      if (deficit > bestDeficit && basicsUsed < basicsAllowed) {
        bestDeficit = deficit;
        bestColor = t.color as ManaColor;
      }
    }
    if (!bestColor) break; // all deficits satisfied (or capped), move to overflow pass
    basicCounts[bestColor] = (basicCounts[bestColor] ?? 0) + 1;
    currentSources[bestColor] = (currentSources[bestColor] ?? 0) + 1;
    slotsLeft--;
  }

  // Second pass (overflow): remaining basic slots go to main/secondary colors only.
  // IMPORTANT: only consider colors that classifyColorRoles found pip demand for
  // (i.e. colors present in colorTargets).  Colors that slipped into effectiveColors
  // via color-identity merging but have ZERO pips must never receive basic lands.
  if (slotsLeft > 0) {
    // Use a string-level set so ManaColor and Color types compare correctly.
    const knownColorStrings = new Set<string>(colorTargets.map((t) => String(t.color)));
    const mainColors = colorTargets
      .filter((t) => t.role === "main" || t.role === "secondary")
      .map((t) => t.color as ManaColor);
    // fallback: only pip-bearing colors, never zero-pip stragglers
    const fallbackColors = mainColors.length > 0
      ? mainColors
      : colors.filter((c) => knownColorStrings.has(c));
    while (slotsLeft > 0 && fallbackColors.length > 0) {
      let bestColor: ManaColor = fallbackColors[0];
      let bestVal = Infinity;
      for (const c of fallbackColors) {
        const v = basicCounts[c] ?? 0;
        if (v < bestVal) { bestVal = v; bestColor = c; }
      }
      basicCounts[bestColor] = (basicCounts[bestColor] ?? 0) + 1;
      slotsLeft--;
    }
  }

  // Convert basicCounts map → DeckEntry list.
  const basicOut = new Map<string, DeckEntry>();
  for (const [colorStr, qty] of Object.entries(basicCounts)) {
    if (qty <= 0) continue;
    const color = colorStr as ManaColor;
    if (!(color in BASIC_BY_COLOR)) continue;
    const name = BASIC_BY_COLOR[color];
    const land = allCards
      .filter((c) => c.name === name && c.typeLine.includes("Basic"))
      .sort((a, b) => (a.priceUsd ?? 0) - (b.priceUsd ?? 0))[0]
      ?? resolveBasicLand(allCards, name);
    const existing = basicOut.get(land.oracleId);
    if (existing) existing.quantity += qty;
    else basicOut.set(land.oracleId, { card: land, quantity: qty, board: "main" });
  }
  entries.push(...basicOut.values());

  return entries;
}

function recommendedBasicLandReserve(colors: ManaColor[], totalLandTarget: number): number {
  if (totalLandTarget <= 0) return 0;
  if (colors.length < 2) return totalLandTarget;

  const ratio = colors.length === 2 ? 0.32 : 0.24;
  const floor = colors.length === 2 ? 6 : 4;
  const cap = colors.length === 2 ? 8 : 6;
  const reserve = Math.max(floor, Math.ceil(totalLandTarget * ratio));

  return Math.min(totalLandTarget, cap, reserve);
}

function mergeSeedColors(colors: ManaColor[], seed: DeckEntry[]): ManaColor[] {
  const set = new Set(colors);
  for (const e of seed) {
    try {
      const ci = JSON.parse(e.card.colorIdentityJson) as ManaColor[];
      for (const c of ci) set.add(c);
    } catch { /* ignore */ }
  }
  return Array.from(set);
}

function isWithinColorIdentity(card: CardRecord, colors: ManaColor[]): boolean {
  const allowed = new Set(colors);
  try {
    const identity = JSON.parse(card.colorIdentityJson) as ManaColor[];
    return identity.every((c) => allowed.has(c));
  } catch {
    return true;
  }
}

/**
 * Derive the deck's mechanical axes from archetype defaults, user keyword focus,
 * seed-profile inference, and — crucially — graph-confirmed axes from the seed
 * synergy graph.
 *
 * graphConfirmedAxes are pairwise source→payoff relationships proven between actual
 * seed cards. They carry stronger evidence than inferPrimaryAxes (which only requires
 * per-card tag coverage), so they are prepended to get first-pick priority.
 */
function deriveDeckAxes(
  options: GenerateOptions,
  seedProfiles: ReturnType<typeof buildSynergyProfile>[],
  graphConfirmedAxes: MechanicAxis[] = [],
): MechanicAxis[] {
  const inferredFromSeeds = inferPrimaryAxes(seedProfiles);
  const archAxes =
    seedProfiles.length >= 2 && inferredFromSeeds.length >= 2
      ? archetypeAxes(options.archetype).filter((a) => a !== "etb" || inferredFromSeeds.includes("etb"))
      : archetypeAxes(options.archetype);
  return uniqueAxes([
    ...graphConfirmedAxes,             // highest confidence: proven pairwise links
    ...inferredFromSeeds,              // explicit seed/focus card mechanical axes
    ...(options.themes ?? []),
    ...keywordFocusToAxes(options.keywordFocus ?? []),
    ...archAxes,                       // fallback archetype defaults
    ...(options.secondaryArchetypes ?? []).flatMap(archetypeAxes),
  ]).slice(0, 4);
}

function archetypeAxes(archetype: GenerateOptions["archetype"]): MechanicAxis[] {
  switch (archetype) {
    case "Aggro":    return ["counters"];
    case "Midrange": return ["etb", "draw"];
    case "Control":  return ["draw"];
    case "Tempo":    return ["spellslinger", "etb"];
    case "Combo":    return ["draw", "spellslinger"];
    case "Ramp":     return ["draw"];
    case "Prison":   return ["stax"];
    case "Unknown":  return [];
  }
}

function uniqueAxes(axes: MechanicAxis[]): MechanicAxis[] {
  return [...new Set(axes)];
}

function mergeAxesIntoKeywordFocus(
  existing: GenerateOptions["keywordFocus"],
  axes: MechanicAxis[]
): GenerateOptions["keywordFocus"] {
  const focus = new Set(existing ?? []);
  for (const axis of axes) {
    if (axis === "tokens") focus.add("Tokens");
    if (axis === "sacrifice") focus.add("Sacrifice");
    if (axis === "graveyard" || axis === "selfMill") focus.add("Graveyard");
    if (axis === "mill") focus.add("Mill");
    if (axis === "lifegain") focus.add("Lifegain");
    if (axis === "counters") focus.add("Counters");
    if (axis === "discard") focus.add("Discard");
    if (axis === "selfMill") focus.add("Graveyard");
  }
  return [...focus];
}

function countSeedRoles(seed: DeckEntry[]): Record<RoleSlot, number> {
  const counts: Record<RoleSlot, number> = {
    threats: 0, removal: 0, boardWipes: 0, counterspells: 0, cardDraw: 0, ramp: 0,
  };
  for (const e of seed) {
    if (e.card.typeLine.includes("Land")) continue;
    const roles = assignRoles(e.card);
    for (const slot of ROLE_ORDER) {
      if (matchesRole(slot, roles)) counts[slot] += e.quantity;
    }
  }
  return counts;
}

function approxAvgCmcForArchetype(t: RoleTarget): number {
  return t.maxAvgCmc;
}

function cloneEntries(entries: DeckEntry[]): DeckEntry[] {
  return entries.map((e) => ({ card: e.card, quantity: e.quantity, board: e.board }));
}

function countMainLands(entries: DeckEntry[]): number {
  return entries
    .filter((e) => e.board === "main" && e.card.typeLine.includes("Land"))
    .reduce((sum, entry) => sum + entry.quantity, 0);
}

function normalizedMainboardSize(options: GenerateOptions): number {
  return generationMainboardSize(options);
}

function scaleRoleTarget(target: RoleTarget, mainboardSize: number): RoleTarget {
  if (mainboardSize === 60) return target;
  const ratio = mainboardSize / 60;
  return {
    ...target,
    threats: Math.round(target.threats * ratio),
    removal: Math.round(target.removal * ratio),
    boardWipes: Math.round(target.boardWipes * ratio),
    counterspells: Math.round(target.counterspells * ratio),
    cardDraw: Math.round(target.cardDraw * ratio),
    ramp: Math.round(target.ramp * ratio),
    lands: Math.round(target.lands * ratio),
  };
}

export function enforceLandFloor(
  entries: DeckEntry[],
  landFloor: number,
  colors: ManaColor[],
  allCards: CardRecord[],
  lockedIds: Set<string>,
  targetMainboardSize: number,
  reasoning: string[]
): void {
  /* STRICT land floor — no tolerance. Every deck MUST have at least
   * ABSOLUTE_MINIMUM_LANDS or landFloor (whichever is higher). Synthetic
   * basic land fallback (resolveBasicLand) guarantees we can always add
   * lands even when the real Scryfall database is missing them. */
  const requiredLands = Math.max(ABSOLUTE_MINIMUM_LANDS, landFloor);
  let landCount = countMainLands(entries);
  if (landCount >= requiredLands) return;

  const needed = requiredLands - landCount;
  const before = landCount;

  // Step 1: shed the highest-cmc removable nonlands to make room.
  let total = entries.filter((e) => e.board === "main").reduce((s, e) => s + e.quantity, 0);
  const headroom = Math.max(0, targetMainboardSize - total);
  let toFree = Math.max(0, needed - headroom);
  if (toFree > 0) {
    const shedCandidates = entries
      .filter((e) => e.board === "main" && !e.card.typeLine.includes("Land") && !lockedIds.has(e.card.oracleId))
      // Keep answers: shed ordinary cards first, highest mana value first.
      .sort((a, b) => Number(interactionValue(a.card) > 0) - Number(interactionValue(b.card) > 0) || b.card.cmc - a.card.cmc);
    for (const entry of shedCandidates) {
      if (toFree <= 0) break;
      const remove = Math.min(entry.quantity, toFree);
      entry.quantity -= remove;
      toFree -= remove;
      total -= remove;
    }
    for (let i = entries.length - 1; i >= 0; i--) if (entries[i].quantity <= 0) entries.splice(i, 1);
  }

  // Step 2: add basics up to requiredLands (or until mainboard hits target).
  const room = Math.max(0, targetMainboardSize - entries.filter((e) => e.board === "main").reduce((s, e) => s + e.quantity, 0));
  const toAdd = Math.min(needed, room);
  if (toAdd > 0) {
    const basics = pickBasicLandsAdditive(allCards, colors, toAdd, entries);
    for (const b of basics) {
      const existing = entries.find((e) => e.board === "main" && e.card.oracleId === b.card.oracleId);
      if (existing) existing.quantity += b.quantity;
      else entries.push(b);
    }
  }

  landCount = countMainLands(entries);
  if (landCount > before) {
    reasoning.push(`Land-floor guard: padded ${landCount - before} basic land(s) to reach required ${requiredLands} (was ${before})`);
  } else if (landCount < requiredLands) {
    reasoning.push(`ERROR: deck has ${landCount} land(s), required ${requiredLands} minimum. This should not happen — the synthetic basic land fallback guarantees lands are always available.`);
  }
}

function pickBasicLandsAdditive(
  allCards: CardRecord[],
  colors: ManaColor[],
  count: number,
  existing: DeckEntry[]
): DeckEntry[] {
  if (count <= 0) return [];

  // Derive color role targets from the current deck so that the land-floor
  // enforcement never over-populates splash colors the same way the old
  // symmetric equaliser did.
  const nonlandsForTargets = existing.filter((e) => !e.card.typeLine.includes("Land"));
  const colorRecs = recommendColorSources(nonlandsForTargets, count);
  const roleTargets = classifyColorRoles(colorRecs, nonlandsForTargets, 60); // 60-card proxy; ratio is what matters

  // Build current-sources map from ALL existing lands (basic + nonbasic).
  const currentSources: Record<string, number> = {};
  for (const c of colors) currentSources[c] = 0;
  for (const e of existing) {
    if (!e.card.typeLine.includes("Land")) continue;
    try {
      const ci = JSON.parse(e.card.colorIdentityJson) as ManaColor[];
      for (const c of ci) {
        if (c in currentSources) currentSources[c] = (currentSources[c] ?? 0) + e.quantity;
      }
    } catch { /* ignore */ }
  }

  // If we have role data, use deficit-aware greedy selection with splash caps.
  if (roleTargets.length > 0) {
    const targetMap: Record<string, number> = {};
    const maxBasicsMap: Record<string, number> = {};
    for (const t of roleTargets) {
      targetMap[t.color] = t.targetSources;
      maxBasicsMap[t.color] = t.maxBasics;
    }
    // Count existing basics per color (not just land sources) to enforce maxBasics cap.
    const existingBasicsByColor: Record<string, number> = {};
    for (const c of colors) existingBasicsByColor[c] = 0;
    for (const e of existing) {
      if (!e.card.typeLine.includes("Land")) continue;
      if (!BASIC_LAND_NAMES.has(e.card.name)) continue;
      try {
        const ci = JSON.parse(e.card.colorIdentityJson) as ManaColor[];
        for (const c of ci) {
          if (c in existingBasicsByColor)
            existingBasicsByColor[c] = (existingBasicsByColor[c] ?? 0) + e.quantity;
        }
      } catch { /* ignore */ }
    }

    const basicCounts: Record<string, number> = {};
    for (const c of colors) basicCounts[c] = 0;
    let slotsLeft = count;

    // First pass: honour deficits, capped by maxBasics.
    while (slotsLeft > 0) {
      let bestColor: ManaColor | null = null;
      let bestDeficit = 0;
      for (const c of colors) {
        const deficit = (targetMap[c] ?? 0) - (currentSources[c] ?? 0);
        const basicsUsed = (existingBasicsByColor[c] ?? 0) + (basicCounts[c] ?? 0);
        const basicsAllowed = maxBasicsMap[c] ?? 999;
        if (deficit > bestDeficit && basicsUsed < basicsAllowed) {
          bestDeficit = deficit;
          bestColor = c;
        }
      }
      if (!bestColor) break;
      basicCounts[bestColor] = (basicCounts[bestColor] ?? 0) + 1;
      currentSources[bestColor] = (currentSources[bestColor] ?? 0) + 1;
      slotsLeft--;
    }

    // Second pass (overflow): round-robin across non-splash colors only.
    if (slotsLeft > 0) {
      const mainColors = roleTargets
        .filter((t) => t.role !== "splash")
        .map((t) => t.color as ManaColor)
        .filter((c) => colors.includes(c));
      const fallbackColors = mainColors.length > 0 ? mainColors : colors;
      while (slotsLeft > 0 && fallbackColors.length > 0) {
        let bestColor: ManaColor = fallbackColors[0];
        let bestVal = Infinity;
        for (const c of fallbackColors) {
          const v = basicCounts[c] ?? 0;
          if (v < bestVal) { bestVal = v; bestColor = c; }
        }
        basicCounts[bestColor] = (basicCounts[bestColor] ?? 0) + 1;
        slotsLeft--;
      }
    }

    const out = new Map<string, DeckEntry>();
    for (const [colorStr, qty] of Object.entries(basicCounts)) {
      if (qty <= 0) continue;
      const color = colorStr as ManaColor;
      if (!(color in BASIC_BY_COLOR)) continue;
      const name = BASIC_BY_COLOR[color];
      const land = allCards
        .filter((c) => c.name === name && c.typeLine.includes("Basic"))
        .sort((a, b) => (a.priceUsd ?? 0) - (b.priceUsd ?? 0))[0]
        ?? resolveBasicLand(allCards, name);
      const ex = out.get(land.oracleId);
      if (ex) ex.quantity += qty;
      else out.set(land.oracleId, { card: land, quantity: qty, board: "main" });
    }
    return [...out.values()];
  }

  // Fallback (no role data — colorless or mono-color): original symmetric equaliser.
  const haveByColor: Record<string, number> = { W: 0, U: 0, B: 0, R: 0, G: 0 };
  for (const [c, v] of Object.entries(currentSources)) haveByColor[c] = v;
  return pickBasicLandsBalanced(allCards, colors, count, haveByColor);
}

function pickBasicLandsBalanced(
  allCards: CardRecord[],
  colors: ManaColor[],
  count: number,
  haveByColor: Record<string, number>
): DeckEntry[] {
  if (count <= 0) return [];
  if (colors.length === 0) {
    const wastes = allCards.find((c) => c.name === "Wastes" && BASIC_LAND_NAMES.has(c.name));
    return wastes ? [{ card: wastes, quantity: count, board: "main" }] : [];
  }
  // Greedy: each iteration, add to the color with the lowest current share.
  const out = new Map<string, DeckEntry>();
  const counts: Record<string, number> = { ...haveByColor };
  for (let i = 0; i < count; i++) {
    let bestColor: ManaColor = colors[0];
    let bestVal = Infinity;
    for (const c of colors) {
      const v = counts[c] ?? 0;
      if (v < bestVal) { bestVal = v; bestColor = c; }
    }
    counts[bestColor] = (counts[bestColor] ?? 0) + 1;
    const name = BASIC_BY_COLOR[bestColor];
    const land = allCards
      .filter((c) => c.name === name && c.typeLine.includes("Basic"))
      .sort((a, b) => (a.priceUsd ?? 0) - (b.priceUsd ?? 0))[0];
    if (!land) continue;
    const existing = out.get(land.oracleId);
    if (existing) existing.quantity += 1;
    else out.set(land.oracleId, { card: land, quantity: 1, board: "main" });
  }
  return [...out.values()];
}

function trimMainboardToSize(entries: DeckEntry[], targetSize: number, lockedIds: Set<string>): void {
  let total = entries.filter((e) => e.board === "main").reduce((sum, entry) => sum + entry.quantity, 0);
  if (total <= targetSize) return;

  const removable = entries
    .map((entry, index) => ({ entry, index }))
    .filter(({ entry }) => entry.board === "main" && !lockedIds.has(entry.card.oracleId))
    .sort((a, b) => {
      const landA = a.entry.card.typeLine.includes("Land") ? 1 : 0;
      const landB = b.entry.card.typeLine.includes("Land") ? 1 : 0;
      if (landA !== landB) return landA - landB;
      return b.entry.card.cmc - a.entry.card.cmc;
    });

  for (const { entry } of removable) {
    if (total <= targetSize) break;
    const remove = Math.min(entry.quantity, total - targetSize);
    entry.quantity -= remove;
    total -= remove;
  }

  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i].quantity <= 0) entries.splice(i, 1);
  }
}

/**
 * Maximum cards inserted to complete pinned-card packages. Bounded so a seed
 * card with many detected partners cannot reshape the whole deck.
 */
const MAX_ANCHORED_COMBO_ADDITIONS = 4;

/**
 * Complete detected combo packages that contain a card the caller pinned.
 *
 * A package qualifies only when every missing piece is available in the
 * candidate pool, so the deck is never credited with a combo it cannot
 * actually assemble. A piece that the seed-role model hard-rejects (a
 * non-finite score, i.e. it fills zero seed roles) is never inserted: the
 * seed-role veto outranks combo completion. Packages needing fewer cards are completed first, and
 * each added card is marked used so role filling cannot duplicate it.
 *
 * Works from `comboSynergyContext` alone: locally detected packages and
 * curated records are treated identically here, and provenance is reported in
 * the reasoning trace rather than silently flattened.
 */
export function completeAnchoredComboPackages(
  entries: DeckEntry[],
  pool: CardRecord[],
  used: Set<string>,
  options: GenerateOptions,
  targetAvgCmc: number,
  reasoning: string[],
): string[] {
  const packages = options.comboSynergyContext?.verifiedCombos ?? [];
  if (packages.length === 0) return [];
  const pinned = new Set([
    ...(options.seedEntries ?? []).map((entry) => entry.card.oracleId),
    ...(options.focusEntries ?? []).map((entry) => entry.card.oracleId),
  ]);
  if (pinned.size === 0) return [];

  const poolById = new Map(pool.map((card) => [card.oracleId, card]));
  const planned = packages
    .filter((pkg) => pkg.prerequisitesSatisfied !== false)
    .filter((pkg) => pkg.cardOracleIds.some((id) => pinned.has(id)))
    // Two-card packages sharing a plan hub are already covered, at playset depth, by the combo plan.
    .filter((pkg) => !pkg.cardOracleIds.some((id) => options.comboPlan?.hubIds.includes(id)))
    .map((pkg) => ({ pkg, missing: pkg.cardOracleIds.filter((id) => !used.has(id)) }))
    .filter(({ missing }) => missing.length > 0 && missing.every((id) => poolById.has(id)))
    .sort((a, b) => a.missing.length - b.missing.length || a.pkg.id.localeCompare(b.pkg.id));

  const added: string[] = [];
  for (const { pkg, missing } of planned) {
    if (added.length >= MAX_ANCHORED_COMBO_ADDITIONS) break;
    const names: string[] = [];
    for (const id of missing) {
      if (added.length >= MAX_ANCHORED_COMBO_ADDITIONS) break;
      if (used.has(id)) continue;
      const card = poolById.get(id);
      if (!card) continue;
      if (!Number.isFinite(cardScore(card, entries, options, targetAvgCmc))) continue;
      entries.push({ card, quantity: 1, board: "main" });
      used.add(id);
      added.push(id);
      names.push(card.name);
    }
    if (names.length > 0) {
      reasoning.push(
        `Combo completion: added ${names.join(", ")} to finish a detected ${pkg.cardOracleIds.length}-card package containing a pinned card (source: ${pkg.source})`,
      );
    }
  }
  return added;
}


const PLAN_PARTNER_COPIES = 8;
/** Combo hub + partners + planned starters never lock more slots than this; the rest of the deck must be a functioning shell. */
const PLAN_MAX_LOCKED_SLOTS = 14;

/**
 * Copy-aware combo completion. Two-card packages are grouped around their
 * shared (hub) card; every card completing a package with the hub is a
 * substitutable partner. The hub gets a full playset, partners share a class
 * budget (cheapest and best-scoring first), and when the packages declare a
 * prerequisite a cheap starter class is added. Copies are raised on focus
 * cards (and on seeds only under "strong-preference"); a locked-core seed
 * keeps its imported quantity and the plan reports the resulting odds.
 */
export function buildAnchoredComboPlan(
  entries: DeckEntry[],
  pool: CardRecord[],
  used: Set<string>,
  options: GenerateOptions,
  targetAvgCmc: number,
  reasoning: string[],
): { plan?: ComboPlan; locked: string[] } {
  const packages = options.comboSynergyContext?.verifiedCombos ?? [];
  const seedIds = new Set((options.seedEntries ?? []).map((e) => e.card.oracleId));
  const focusIds = new Set((options.focusEntries ?? []).map((e) => e.card.oracleId));
  const pinned = new Set([...seedIds, ...focusIds]);
  if (packages.length === 0 || pinned.size === 0) return { locked: [] };

  const cards = new Map<string, CardRecord>(pool.map((c) => [c.oracleId, c]));
  for (const e of entries) cards.set(e.card.oracleId, e.card);
  for (const e of [...(options.seedEntries ?? []), ...(options.focusEntries ?? [])]) cards.set(e.card.oracleId, e.card);
  const groups = compileComboGroups(packages, pinned, (id) => cards.has(id), 2, (id) => cards.get(id)?.oracleText ?? "");
  if (groups.length === 0) return { locked: [] };

  const raisable = (id: string) => focusIds.has(id) || (seedIds.has(id) && options.seedPolicy === "strong-preference");
  const generic = (card: CardRecord) => {
    const d = cardScoreDetail(card, entries, options, targetAvgCmc);
    return Number.isFinite(d.genericTotal ?? NaN) ? (d.genericTotal as number) : -Infinity;
  };
  const capFor = (card: CardRecord) => {
    const cap = Math.min(maxCopiesForCard(card, options.format), 4);
    return card.typeLine.includes("Legendary") ? Math.min(cap, 2) : cap;
  };
  const setQuantity = (card: CardRecord, target: number): number => {
    const existing = entries.find((e) => e.board === "main" && e.card.oracleId === card.oracleId);
    if (existing) {
      if (raisable(card.oracleId) && existing.quantity < target) existing.quantity = target;
      return existing.quantity;
    }
    entries.push({ card, quantity: target, board: "main" });
    used.add(card.oracleId);
    return target;
  };

  const plan: ComboPlan = { hubIds: [], partnerIds: [], starterIds: [], requireStarter: false, events: [], groups: [] };
  const locked: string[] = [];
  for (const group of groups) {
    const hub = cards.get(group.hubId);
    if (!hub) continue;
    const hubQty = setQuantity(hub, capFor(hub));
    plan.hubIds.push(hub.oracleId);
    const planGroup = { hubIds: [hub.oracleId], partnerIds: [] as string[] };
    plan.groups?.push(planGroup);
    locked.push(hub.oracleId);

    const ranked = group.partnerIds
      .map((id) => cards.get(id))
      .filter((c): c is CardRecord => !!c)
      .filter((c) => pinned.has(c.oracleId) || Number.isFinite(generic(c)))
      .sort((a, b) =>
        Number(pinned.has(b.oracleId)) - Number(pinned.has(a.oracleId)) ||
        a.cmc - b.cmc || generic(b) - generic(a) || a.oracleId.localeCompare(b.oracleId));
    let partnerCopies = 0;
    const partnerNames: string[] = [];
    const budget = Math.min(PLAN_PARTNER_COPIES, Math.max(hubQty * 2, 4));
    for (const partner of ranked) {
      if (partnerCopies >= budget) break;
      const qty = setQuantity(partner, Math.min(capFor(partner), budget - partnerCopies));
      partnerCopies += qty;
      plan.partnerIds.push(partner.oracleId);
      planGroup.partnerIds.push(partner.oracleId);
      locked.push(partner.oracleId);
      partnerNames.push(`${qty} ${partner.name}`);
    }

    if (group.requireStarter && group.events.length > 0) {
      plan.requireStarter = true;
      for (const ev of group.events) if (!plan.events.includes(ev)) plan.events.push(ev);
      const planned = new Set([...plan.hubIds, ...plan.partnerIds]);
      const starters = [...cards.values()]
        .filter((c) => !planned.has(c.oracleId) && (!used.has(c.oracleId) || pinned.has(c.oracleId)))
        .filter((c) => !c.typeLine.includes("Land") && c.cmc <= 3)
        .filter((c) => group.events.some((ev) => producesEvent(c.oracleText ?? "", ev)))
        .filter((c) => pinned.has(c.oracleId) || (Number.isFinite(generic(c)) && !hasSelfDrain(c)))
        // Pinned starter seeds first, then starters that also answer threats.
        .sort((a, b) =>
          Number(pinned.has(b.oracleId)) - Number(pinned.has(a.oracleId)) ||
          (generic(b) + 25 * interactionValue(b, options.metaProfile)) - (generic(a) + 25 * interactionValue(a, options.metaProfile)) ||
          a.cmc - b.cmc ||
          a.oracleId.localeCompare(b.oracleId));
      const hasPinnedStarter = starters.some((s) => pinned.has(s.oracleId));
      const starterBudget = Math.max(hasPinnedStarter ? 4 : 0, PLAN_MAX_LOCKED_SLOTS - hubQty - partnerCopies);
      let starterCopies = 0;
      const starterNames: string[] = [];
      for (const starter of starters) {
        if (starterCopies >= starterBudget) break;
        const maxStarterQty = pinned.has(starter.oracleId) ? 4 : 3;
        const qty = setQuantity(starter, Math.min(maxStarterQty, capFor(starter), starterBudget - starterCopies));
        starterCopies += qty;
        plan.starterIds.push(starter.oracleId);
        locked.push(starter.oracleId);
        starterNames.push(`${qty} ${starter.name}`);
      }
      reasoning.push(`Combo plan starters (${group.events.join("/")} producers, MV <= 3): ${starterNames.join(", ") || "none available in pool"}`);
    }
    reasoning.push(
      `Combo plan: hub ${hubQty} ${hub.name}; ${partnerCopies} interchangeable partner cop${partnerCopies === 1 ? "y" : "ies"} (${partnerNames.join(", ")}) across ${group.packageIds.length} package(s)`,
    );
  }
  if (plan.requireStarter && plan.starterIds.length === 0) reasoning.push("Combo plan: no starter available in the pool; the loop cannot be started");
  return { plan, locked };
}


/**
 * Run the interaction floor and the land floor until neither undoes the other.
 * A floor swap is kept only if the early-game surrogate does not show the deck
 * losing its early plays or mana use for a negligible answer gain.
 */
export function reconcileFloors(
  entries: DeckEntry[],
  pool: CardRecord[],
  lockedIds: Set<string>,
  options: GenerateOptions,
  targetAvgCmc: number,
  reasoning: string[],
  landFloor: (list: DeckEntry[]) => void,
): DeckEntry[] {
  let current = entries;
  const target = interactionTarget(options.metaProfile, options.archetype, generationMainboardSize(options));
  for (let round = 0; round < 3; round++) {
    const snapshot = cloneEntries(current);
    const before = target ? surrogateMetrics(current, { trials: 800, plan: options.comboPlan }) : null;
    const scratch: string[] = [];
    enforceInteractionFloor(current, pool, lockedIds, options, targetAvgCmc, scratch);
    if (before) {
      const after = surrogateMetrics(current, { trials: 800, plan: options.comboPlan });
      const earlyLoss = before.playByTurn2 - after.playByTurn2 > 0.08 || before.manaEfficiency - after.manaEfficiency > 0.05;
      const answerGain = after.answerByTurn4 - before.answerByTurn4;
      if (earlyLoss && answerGain < 0.05) {
        reasoning.push("Interaction floor reverted: swaps cost early plays or mana use for a negligible answer gain (surrogate guard)");
        current = snapshot;
        landFloor(current);
        return current;
      }
    }
    reasoning.push(...scratch);
    landFloor(current);
    const now = countInteraction(current);
    const stable = !target || (now.total >= target.total && now.cheap >= target.cheap && now.instant >= target.instant && now.sweeper >= target.sweeper);
    if (stable) break;
    if (JSON.stringify(snapshot.map((e) => [e.card.oracleId, e.quantity])) === JSON.stringify(current.map((e) => [e.card.oracleId, e.quantity]))) break;
  }
  return current;
}

/**
 * Raise interaction to a floor set by how hard the field pressures the deck:
 * the lowest-scoring unlocked non-interactive cards are traded for the best
 * available answers (fast, instant, ward-proof first). Skipped when no field
 * profile exists, so decks for unprofiled formats are unchanged.
 */
export function enforceInteractionFloor(
  entries: DeckEntry[],
  pool: CardRecord[],
  lockedIds: Set<string>,
  options: GenerateOptions,
  targetAvgCmc: number,
  reasoning: string[],
): void {
  const target = interactionTarget(options.metaProfile, options.archetype, generationMainboardSize(options));
  if (!target) return;
  const before = countInteraction(entries);
  const cap = (card: CardRecord) => Math.min(maxCopiesForCard(card, options.format), 4);
  const inDeck = (id: string) => entries.find((e) => e.board === "main" && e.card.oracleId === id);
  const candidates = pool
    .filter((c) => interactionValue(c, options.metaProfile) > 0)
    .filter((c) => Number.isFinite(cardScore(c, entries, options, targetAvgCmc)))
    .sort((a, b) =>
      interactionValue(b, options.metaProfile) - interactionValue(a, options.metaProfile) ||
      cardScore(b, entries, options, targetAvgCmc) - cardScore(a, entries, options, targetAvgCmc) ||
      a.oracleId.localeCompare(b.oracleId));
  let swapped = 0;
  for (let guard = 0; guard < 24; guard++) {
    const now = countInteraction(entries);
    const needCheap = now.cheap < target.cheap;
    const needInstant = now.instant < target.instant;
    const needSweeper = now.sweeper < target.sweeper;
    if (now.total >= target.total && !needCheap && !needInstant && !needSweeper) break;
    const wants = (c: CardRecord) =>
      needSweeper ? isEarlySweeper(c) : needInstant ? isInstantInteraction(c) && (!needCheap || isCheapInteraction(c)) : !needCheap || isCheapInteraction(c);
    const open = (c: CardRecord) => (inDeck(c.oracleId)?.quantity ?? 0) < cap(c);
    // Fall back to any answer when the pool lacks the wanted kind so total still rises.
    const pick = candidates.find((c) => wants(c) && open(c)) ?? (now.total < target.total ? candidates.find(open) : undefined);
    if (!pick) break;
    const victim = entries
      .filter((e) => e.board === "main" && !e.card.typeLine.includes("Land") && !lockedIds.has(e.card.oracleId) && interactionValue(e.card) === 0)
      .map((e) => ({ e, score: cardScore(e.card, entries, options, targetAvgCmc) }))
      .sort((a, b) => (Number.isFinite(a.score) ? a.score : -1e9) - (Number.isFinite(b.score) ? b.score : -1e9))[0]?.e;
    if (!victim) break;
    victim.quantity -= 1;
    if (victim.quantity <= 0) entries.splice(entries.indexOf(victim), 1);
    const existing = inDeck(pick.oracleId);
    if (existing) existing.quantity += 1;
    else entries.push({ card: pick, quantity: 1, board: "main" });
    swapped++;
  }
  const after = countInteraction(entries);
  reasoning.push(
    `Interaction floor (field pressure ${(Math.min(1, options.metaProfile?.pressure ?? 0) * 100).toFixed(0)}%): target ${target.total} total / ${target.cheap} cheap / ${target.instant} instant / ${target.sweeper} sweeper; had ${before.total}/${before.cheap}/${before.instant}/${before.sweeper}, now ${after.total}/${after.cheap}/${after.instant}/${after.sweeper} after ${swapped} swap(s)`,
  );
}


/**
 * Final human-playability gate. Trades the worst offenders (narrow answers over
 * the cap, gated cards beyond the conditional budget, bodies that do nothing
 * alone, orphan one-ofs) for the best-scoring cards that do not share the flaw,
 * preferring card flow and mana sinks while the deck is short of them. Locked
 * cards are never touched. Bounded, deterministic, and name-free.
 */
export function repairPlayability(
  entries: DeckEntry[],
  pool: CardRecord[],
  lockedIds: Set<string>,
  options: GenerateOptions,
  targetAvgCmc: number,
  reasoning: string[],
  landFloor: (list: DeckEntry[]) => void,
): DeckEntry[] {
  const size = generationMainboardSize(options);
  const isAnswer = (c: CardRecord) => interactionValue(c) > 0;
  const rep = () => playabilityReport(entries, { archetype: options.archetype, deckSize: size, isAnswer, locked: lockedIds });
  const unsupportedPayoffNames = (): Set<string> => {
    const vs = validateSynergyPairs(entries, options.archetype);
    const out = new Set<string>();
    for (const v of vs) {
      if (v.severity === "error" || v.sourceCount < v.requiredSources) {
        for (const name of v.payoffCards) out.add(name);
      }
    }
    return out;
  };
  const before = rep();
  const initialUnsupported = unsupportedPayoffNames();
  if (before.issues.length === 0 && initialUnsupported.size === 0) {
    reasoning.push("Playability gate: no issues");
    return entries;
  }
  const inDeck = (id: string) => entries.find((e) => e.board === "main" && e.card.oracleId === id);
  const cap = (card: CardRecord) => Math.min(maxCopiesForCard(card, options.format), 4);
  const activeAxes = options.synergyAxes ?? [];
  const seedRes = options.seedSynergyContext?.resourceSpec?.name;
  const onSynergyPlan = (c: CardRecord): boolean => {
    if (seedRes && new RegExp(`\\b${seedRes}\\b`, "i").test(c.oracleText ?? "")) return true;
    if (activeAxes.length > 0) {
      const p = buildSynergyProfile(c);
      if (activeAxes.some((ax) => ax !== "draw" && ax !== "etb" && (p.sourceTags.has(ax) || p.payoffTags.has(ax)))) {
        return true;
      }
    }
    return false;
  };
  const scoreOf = (c: CardRecord) => {
    const s = cardScore(c, entries, options, targetAvgCmc);
    return Number.isFinite(s) ? s : -1e9;
  };
  let swaps = 0;
  for (let step = 0; step < 16; step++) {
    const r = rep();
    const unsupported = unsupportedPayoffNames();
    if (r.issues.length === 0 && unsupported.size === 0) break;
    const scale = size / 60;
    const flowNeed = Math.round((options.archetype === "Aggro" ? 3 : options.archetype === "Control" ? 8 : 6) * scale);
    const needFlow = r.flowCopies < flowNeed;
    const narrowOver = r.narrowAnswerCopies > Math.max(2, Math.round(4 * scale));
    const condOver = r.conditionalShare > 0.4;
    const chaffOver = r.chaffShare > 0.1;
    const needSink = r.sinkCopies < 3;
    const main = entries.filter((e) => e.board === "main" && !e.card.typeLine.includes("Land") && !lockedIds.has(e.card.oracleId));
    const flaw = (e: DeckEntry): number => {
      const c = e.card;
      const synergyAligned = onSynergyPlan(c);
      let f = 0;
      if (unsupported.has(c.name)) f += 5;
      if (narrowOver && isAnswer(c) && isNarrowAnswer(c)) f += 3;
      if (condOver && isConditional(c) && !synergyAligned) f += 2;
      if (chaffOver && !synergyAligned && /creature/i.test(c.typeLine.split("//")[0]) && !isAnswer(c) && !isCardFlow(c) && standaloneValue(c) < STANDALONE_FLOOR) f += 2;
      if (r.orphanOneOfs > 0 && e.quantity === 1 && !isCardFlow(c) && !isAnswer(c)) f += 1;
      return f;
    };
    const victims = main
      .map((e) => ({ e, f: flaw(e), s: scoreOf(e.card) }))
      .filter((x) => x.f > 0 || (needFlow || needSink) && x.s < 0)
      .sort((a, b) => b.f - a.f || a.s - b.s || a.e.card.oracleId.localeCompare(b.e.card.oracleId));
    const victim = victims[0]?.e;
    if (!victim) break;
    const victimFlaw = flaw(victim);
    const isOrphanOnlyVictim =
      victimFlaw === 1 && victim.quantity === 1 && !isCardFlow(victim.card) && !isAnswer(victim.card);
    const ok = (c: CardRecord) =>
      !c.typeLine.includes("Land") &&
      c.oracleId !== victim.card.oracleId &&
      (inDeck(c.oracleId)?.quantity ?? 0) < cap(c) &&
      (!isOrphanOnlyVictim || Boolean(inDeck(c.oracleId)) || isCardFlow(c) || isAnswer(c)) &&
      (!isConditional(c) || onSynergyPlan(c)) &&
      !(isAnswer(c) && isNarrowAnswer(c)) &&
      !/can't attack or block unless there are (?:five|six|seven|eight|\d+) or more cards in exile/i.test(c.oracleText ?? "") &&
      (standaloneValue(c) >= STANDALONE_FLOOR || onSynergyPlan(c));
    const wanted = (c: CardRecord) => (needFlow && isCardFlow(c)) || (needSink && isManaSink(c)) || (narrowOver && isAnswer(c));
    // Score each candidate once per step (cardScore is the expensive call).
    const scored = pool
      .filter(ok)
      .map((c) => ({ c, s: scoreOf(c) }))
      .filter((x) => x.s > -1e8)
      .sort((a, b) => b.s - a.s || a.c.oracleId.localeCompare(b.c.oracleId));
    const wantedPick = scored.find((x) => wanted(x.c))?.c;
    if (flaw(victim) === 0 && !wantedPick) break;
    const pick = wantedPick ?? scored[0]?.c;
    if (!pick) break;
    victim.quantity -= 1;
    if (victim.quantity <= 0) entries.splice(entries.indexOf(victim), 1);
    const existing = inDeck(pick.oracleId);
    if (existing) existing.quantity += 1;
    else entries.push({ card: pick, quantity: 1, board: "main" });
    swaps++;
  }
  landFloor(entries);
  const after = rep();
  reasoning.push(
    `Playability gate: ${swaps} swap(s); narrow answers ${before.narrowAnswerCopies}->${after.narrowAnswerCopies}, conditional ${(before.conditionalShare * 100).toFixed(0)}%->${(after.conditionalShare * 100).toFixed(0)}%, chaff ${(before.chaffShare * 100).toFixed(0)}%->${(after.chaffShare * 100).toFixed(0)}%, card flow ${before.flowCopies}->${after.flowCopies}, mana sinks ${before.sinkCopies}->${after.sinkCopies}` +
      (after.issues.length ? `; unresolved: ${after.issues.join(", ")}` : ""),
  );
  return entries;
}

export interface ColorExploration {
  colors: string[];
  issues: number;
  deckScore: number;
  chosen: boolean;
}

/**
 * Seeds often sit in one or two colours whose Standard pool is too shallow for a
 * playable deck (few unrestricted answers, little card flow). Build the seed
 * colours and every single-colour extension, then keep the build with the fewest
 * playability issues, breaking ties by deck score. Deterministic and name-free.
 */
export function generateDeckExploringColors(
  options: GenerateOptions,
  allCards: CardRecord[],
): { result: GenerateResult; explored: ColorExploration[] } {
  const baseColors = (options.colors ?? []) as ManaColor[];
  const all: ManaColor[] = ["W", "U", "B", "R", "G"];
  const variants: ManaColor[][] = [baseColors];
  if (baseColors.length > 0 && baseColors.length < 3) {
    for (const c of all) if (!baseColors.includes(c)) variants.push([...baseColors, c]);
  }
  const size = generationMainboardSize(options);
  const scored = variants.map((colors) => {
    const result = generateDeck({ ...options, colors }, allCards);
    const report = playabilityReport(result.entries, {
      archetype: options.archetype,
      deckSize: size,
      isAnswer: (c) => interactionValue(c) > 0,
      locked: new Set(options.focusEntries?.map((e) => e.card.oracleId) ?? options.seedEntries?.map((e) => e.card.oracleId) ?? []),
    });
    return { colors, result, issues: report.issues.length, deckScore: result.diagnostics.deckScore };
  });
  const best = [...scored].sort((a, b) => a.issues - b.issues || b.deckScore - a.deckScore || a.colors.join("").localeCompare(b.colors.join("")))[0];
  best.result.diagnostics.reasoning.push(
    `Color exploration: ${scored.map((s) => `${s.colors.join("")} ${s.issues} issue(s)/score ${s.deckScore.toFixed(0)}`).join("; ")}; chose ${best.colors.join("")}`,
  );
  return {
    result: best.result,
    explored: scored.map((s) => ({ colors: s.colors, issues: s.issues, deckScore: s.deckScore, chosen: s === best })),
  };
}
