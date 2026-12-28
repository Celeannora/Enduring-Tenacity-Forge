/**
 * packages.ts — Universal rules-text discovery of coupled multi-card packages
 * and metagame-hazard counter cards.
 *
 * Like synergy.ts, every rule inspects oracle text, type line, and mana value
 * only — never hardcoded card names — so package and meta-counter discovery
 * works identically across formats, sets, and future rotations.
 */
import type { CardRecord } from "../types";
import type { DeckEntry } from "../legality";
import { maxCopiesForCard } from "../legality";
import { isCardLegalInFormat } from "../formats";
import type { TrialChange } from "../../store/testStore";
import type { Candidate } from "./autoloop";

export interface OpponentCardSummary {
  qty: number;
  oracleText?: string | null;
  typeLine?: string;
  cmc?: number;
}

export interface OpponentArchetypeSummary {
  id: string;
  name: string;
  metaShare: number;
  cards: readonly OpponentCardSummary[];
  /** Optional observed win rate (0..1) of the player's deck against this archetype. */
  observedWinRate?: number | null;
}

export interface FieldHazards {
  wardHexproofShare: number;
  permanentExilePunishShare: number;
  aggroSwarmShare: number;
  lifegainScaleShare: number;
  graveyardShare: number;
}

const stripReminder = (s: string | null | undefined) => (s ?? "").replace(/\([^)]*\)/g, " ");
const fullText = (c: { oracleText?: string | null }) => c.oracleText ?? "";
const colorsOf = (c: CardRecord): string[] => {
  try {
    return JSON.parse(c.colorIdentityJson) as string[];
  } catch {
    return [];
  }
};

const RE_HEXPROOF_WARD = /\bhexproof\b|\bward\b/i;
const RE_NONLAND_REMOVAL = /(?:exile|destroy) target (?:nonland permanent|artifact|enchantment)/i;
const RE_LIFEGAIN = /whenever you gain life|\blifelink\b/i;
const RE_GRAVEYARD_RECUR = /return target .* card .* from (?:your|a) graveyard to the battlefield/i;

const RE_STRIP_WARD_HEXPROOF = /as though they didn't have hexproof|ward abilities .* don't trigger|this spell can't be countered/i;
const RE_TEMP_EXILE_RING = /exile target .* until .* leaves the battlefield/i;
const RE_PERM_CREATURE_KILL = /(?:destroy|exile) target (?:creature|non-outlaw creature|nonartifact creature|tapped creature)/i;
const RE_WARD_LIFELINK_AURA = /exile target nonland permanent.*until .* leaves/is;
const RE_TURN_SHIELD = /opponents can't cast spells during your turn/i;
const RE_EFFICIENT_SWEEPER = /destroy all (?:creatures|tapped creatures)|exile all (?:artifacts and )?creatures/i;
const RE_CANT_GAIN_LIFE = /\b(?:players|opponents|enchanted player) can['’]t gain life\b/i;
// Replacement effects must suppress the same player's gain, not merely
// mention it, amplify it or trigger after it has already happened.
const RE_REPLACE_LIFEGAIN = /\bif (?:a player|an opponent) would gain life,\s+(?:that player (?:gains no|loses that much)|they (?:gain no|lose that much)) life instead\b/i;
const RE_GRAVEYARD_HATE = /exile (?:target player's|each opponent's|all) graveyards?|exile up to .* target cards? from (?:a )?graveyard|if a card or token would be put into a graveyard .* exile it instead/i;

const RE_OPPONENTS_ENTER_TAPPED = /creatures your opponents control enter tapped/i;
const RE_DESTROY_TAPPED_ALL = /(?:destroy|exile) all tapped creatures/i;
const RE_COMBAT_TRIGGER_ENGINE = /(?:at the beginning of combat on your turn.*(?:gain control|create|put)|whenever .* deals combat damage to a player)/is;
const RE_LIFELOSS_DOUBLER = /if an opponent would lose life.*twice that much|lose twice that much life/i;
const RE_HALF_LIFE = /loses? half their life/i;
const RE_CONDITIONAL_SUBTYPE = /(?:if|unless) you control an? ([A-Z][a-z]{2,})/g;

/**
 * Summarize structural hazards across an opponent gauntlet, weighting higher
 * on archetypes with larger meta share and matchups the deck is currently losing.
 */
export function analyzeFieldHazards(opponents: readonly OpponentArchetypeSummary[]): FieldHazards {
  if (opponents.length === 0) {
    return {
      wardHexproofShare: 0,
      permanentExilePunishShare: 0,
      aggroSwarmShare: 0,
      lifegainScaleShare: 0,
      graveyardShare: 0,
    };
  }

  let totalWeight = 0;
  let wardHex = 0;
  let permPunish = 0;
  let aggro = 0;
  let lifegain = 0;
  let graveyard = 0;

  for (const opp of opponents) {
    const baseShare = Math.max(0.001, opp.metaShare || 1 / opponents.length);
    // Weight losing matchups up to 1.75x so counter discovery focuses on actual pain points.
    const lossMultiplier =
      opp.observedWinRate !== null && opp.observedWinRate !== undefined && opp.observedWinRate < 0.5
        ? 1 + (0.5 - opp.observedWinRate) * 1.5
        : 1;
    const w = baseShare * lossMultiplier;
    totalWeight += w;

    let wardCopies = 0;
    let nonlandRemCopies = 0;
    let lowCreatureCopies = 0;
    let lifegainCopies = 0;
    let recurCopies = 0;

    for (const card of opp.cards) {
      const tl = card.typeLine ?? "";
      if (tl.includes("Land")) continue;
      const txt = fullText(card);
      if (RE_HEXPROOF_WARD.test(txt)) wardCopies += card.qty;
      if (RE_NONLAND_REMOVAL.test(txt)) nonlandRemCopies += card.qty;
      if (tl.includes("Creature") && (card.cmc ?? 99) <= 2) lowCreatureCopies += card.qty;
      if (RE_LIFEGAIN.test(txt)) lifegainCopies += card.qty;
      if (RE_GRAVEYARD_RECUR.test(txt)) recurCopies += card.qty;
    }

    if (wardCopies >= 4) wardHex += w;
    if (nonlandRemCopies >= 4) permPunish += w;
    if (lowCreatureCopies >= 14) aggro += w;
    if (lifegainCopies >= 8) lifegain += w;
    if (recurCopies >= 4) graveyard += w;
  }

  return {
    wardHexproofShare: wardHex / totalWeight,
    permanentExilePunishShare: permPunish / totalWeight,
    aggroSwarmShare: aggro / totalWeight,
    lifegainScaleShare: lifegain / totalWeight,
    graveyardShare: graveyard / totalWeight,
  };
}

export interface MetaCounterHit {
  score: number;
  reason: string;
}

/**
 * Score a candidate card on how directly its rules text answers the active
 * opponent-field hazards (and whether it upgrades a fragile temporary exile cut).
 */
export function scoreMetaCounterCard(
  card: CardRecord,
  hazards: FieldHazards,
  cutCard?: CardRecord,
): MetaCounterHit | null {
  if ((card.typeLine ?? "").includes("Land")) return null;
  const raw = fullText(card);
  const clean = stripReminder(card.oracleText);
  const tl = card.typeLine ?? "";
  const cmc = card.cmc ?? 0;

  let score = 0;
  const reasons: string[] = [];

  // 1. Ward / Hexproof stripping or uncounterable interaction
  if (hazards.wardHexproofShare >= 0.1 && RE_STRIP_WARD_HEXPROOF.test(raw) && cmc <= 3) {
    score += 14 * hazards.wardHexproofShare + 4;
    reasons.push("bypasses opponent hexproof/ward");
  }

  // 2. Replacing fragile unwarded O-rings with permanent instant/sorcery removal or ward+lifelink auras
  const cutIsFragileRing =
    cutCard !== undefined &&
    RE_TEMP_EXILE_RING.test(fullText(cutCard)) &&
    !/\bward\b/i.test(fullText(cutCard));

  const isPermanentSpellKill =
    (tl.includes("Instant") || tl.includes("Sorcery")) &&
    RE_PERM_CREATURE_KILL.test(clean) &&
    !RE_TEMP_EXILE_RING.test(clean) &&
    cmc <= 2;

  if (isPermanentSpellKill && (hazards.permanentExilePunishShare >= 0.1 || hazards.lifegainScaleShare >= 0.12 || cutIsFragileRing)) {
    score += (cutIsFragileRing ? 6 : 3) + 10 * Math.max(hazards.permanentExilePunishShare, hazards.lifegainScaleShare);
    reasons.push("permanent instant/sorcery removal");
  }

  // 3. Ward + Lifelink nonland exile aura (protects key creatures, buffers life, exiles any nonland)
  if (
    RE_WARD_LIFELINK_AURA.test(clean) &&
    /\bward\b/i.test(raw) &&
    /\blifelink\b/i.test(raw) &&
    cmc <= 3
  ) {
    score += 6 + 8 * Math.max(hazards.aggroSwarmShare, hazards.wardHexproofShare);
    reasons.push("grants ward + lifelink while exiling nonland threats");
  }

  // 4. Turn-shield protection creature
  if (RE_TURN_SHIELD.test(clean) && cmc <= 3) {
    score += 5.5;
    reasons.push("blocks opponent instant-speed interaction on your turn");
  }

  // 5. Efficient board sweepers vs swarm / scaling lifegain boards
  if (
    RE_EFFICIENT_SWEEPER.test(clean) &&
    cmc <= 3 &&
    (hazards.aggroSwarmShare >= 0.15 || hazards.lifegainScaleShare >= 0.12)
  ) {
    score += 5 + 10 * Math.max(hazards.aggroSwarmShare, hazards.lifegainScaleShare);
    reasons.push("low-cost board sweeper against go-wide/scaling boards");
  }

  // 6. Direct prohibitions and replacements that prevent opponent lifegain.
  if ((RE_CANT_GAIN_LIFE.test(clean) || RE_REPLACE_LIFEGAIN.test(clean)) && cmc <= 4 && hazards.lifegainScaleShare >= 0.15) {
    score += 4 + 8 * hazards.lifegainScaleShare;
    reasons.push("stops opponent lifegain");
  }

  // 7. Maindeckable graveyard hate vs reanimator fields
  if (RE_GRAVEYARD_HATE.test(clean) && cmc <= 3 && hazards.graveyardShare >= 0.08) {
    score += 4 + 10 * hazards.graveyardShare;
    reasons.push("answers graveyard recursion");
  }

  if (score <= 0) return null;
  return { score, reason: reasons.join(" + ") };
}

interface PackageRule {
  id: string;
  description: string;
  isLeft: (c: CardRecord, deckSubtypes: ReadonlySet<string>) => boolean;
  isRight: (c: CardRecord, deckSubtypes: ReadonlySet<string>) => boolean;
  /** When true, only propose when at least one half or a matching seed already exists in the deck, or when aggro/combat conditions apply. */
  applicable: (main: readonly DeckEntry[], hazards: FieldHazards, deckSubtypes: ReadonlySet<string>) => boolean;
}

function extractConditionalSubtypes(main: readonly DeckEntry[]): Set<string> {
  const out = new Set<string>();
  const ignore = new Set(["Player", "Opponent", "Creature", "Artifact", "Enchantment", "Land", "Planeswalker", "Token", "Permanent", "Card", "Spell"]);
  for (const e of main) {
    const txt = stripReminder(e.card.oracleText);
    for (const m of txt.matchAll(RE_CONDITIONAL_SUBTYPE)) {
      const sub = m[1];
      if (sub && !ignore.has(sub)) out.add(sub);
    }
  }
  return out;
}

const PACKAGE_RULES: readonly PackageRule[] = [
  {
    id: "tap-lock-sweep",
    description: "opponents' creatures enter tapped + one-sided tapped-creature sweeper",
    isLeft: (c) => (c.cmc ?? 99) <= 2 && RE_OPPONENTS_ENTER_TAPPED.test(stripReminder(c.oracleText)),
    isRight: (c) => (c.cmc ?? 99) <= 3 && RE_DESTROY_TAPPED_ALL.test(stripReminder(c.oracleText)),
    applicable: (main, hazards) =>
      hazards.aggroSwarmShare >= 0.12 ||
      hazards.lifegainScaleShare >= 0.1 ||
      main.some((e) => RE_OPPONENTS_ENTER_TAPPED.test(stripReminder(e.card.oracleText)) || RE_DESTROY_TAPPED_ALL.test(stripReminder(e.card.oracleText))),
  },
  {
    id: "turn-shield-combat",
    description: "turn-long spell shield protecting combat/donate trigger engine",
    isLeft: (c) => (c.cmc ?? 99) <= 3 && RE_TURN_SHIELD.test(stripReminder(c.oracleText)),
    isRight: (c) => (c.cmc ?? 99) <= 4 && RE_COMBAT_TRIGGER_ENGINE.test(stripReminder(c.oracleText)),
    applicable: (main) => main.some((e) => RE_COMBAT_TRIGGER_ENGINE.test(stripReminder(e.card.oracleText))),
  },
  {
    id: "lifeloss-doubler-halver",
    description: "life-loss doubler + half-life finisher combo",
    isLeft: (c) => (c.cmc ?? 99) <= 4 && RE_LIFELOSS_DOUBLER.test(stripReminder(c.oracleText)),
    isRight: (c) => (c.cmc ?? 99) <= 4 && RE_HALF_LIFE.test(stripReminder(c.oracleText)),
    applicable: (main) =>
      main.some((e) => RE_LIFELOSS_DOUBLER.test(stripReminder(e.card.oracleText)) || RE_HALF_LIFE.test(stripReminder(e.card.oracleText))),
  },
  {
    id: "conditional-tribe-lifelink",
    description: "lifelink Changeling/subtype stabilizer for conditional tribal engine",
    isLeft: (c, subs) => {
      if (subs.size === 0) return false;
      const txt = stripReminder(c.oracleText);
      for (const m of txt.matchAll(RE_CONDITIONAL_SUBTYPE)) {
        if (subs.has(m[1])) return true;
      }
      return false;
    },
    isRight: (c, subs) => {
      if (subs.size === 0 || (c.cmc ?? 99) > 3) return false;
      const tl = c.typeLine ?? "";
      if (!tl.includes("Creature")) return false;
      const raw = fullText(c);
      if (!/\blifelink\b/i.test(raw)) return false;
      if (/\bchangeling\b|is every creature type/i.test(raw)) return true;
      for (const sub of subs) {
        if (new RegExp(`\\b${sub}\\b`, "i").test(tl)) return true;
      }
      return false;
    },
    applicable: (_main, _hazards, subs) => subs.size > 0,
  },
];

export function allocateCuts(
  cuts: readonly CardRecord[],
  mainById: ReadonlyMap<string, DeckEntry>,
  pins: Readonly<Record<string, number>>,
  needed: number,
  forbidIds: ReadonlySet<string>,
): TrialChange[] | null {
  const changes: TrialChange[] = [];
  let rem = needed;
  for (const cut of cuts) {
    if (rem <= 0) break;
    if (forbidIds.has(cut.oracleId)) continue;
    const cur = mainById.get(cut.oracleId)?.quantity ?? 0;
    const pinned = pins[cut.oracleId] ?? 0;
    const removable = Math.max(0, cur - pinned);
    if (removable <= 0) continue;
    const take = Math.min(removable, rem, 2);
    changes.push({ oracleId: cut.oracleId, name: cut.name, delta: -take });
    rem -= take;
  }
  return rem === 0 ? changes : null;
}

/**
 * Discover coupled 2-card mechanical packages (+2 Left, +2 Right) and
 * missing-partner completions (+2 Partner when the other half is already in main)
 * from an arbitrary legal card pool.
 */
export function discoverCoupledPackages(args: {
  pool: readonly CardRecord[];
  main: readonly DeckEntry[];
  cuts: readonly CardRecord[];
  format: string;
  pins: Readonly<Record<string, number>>;
  exclude: ReadonlySet<string>;
  hazards?: FieldHazards;
}): Candidate[] {
  const { pool, main, cuts, format, pins, exclude } = args;
  const hazards = args.hazards ?? analyzeFieldHazards([]);
  if (cuts.length === 0) return [];

  const deckColors = new Set(main.flatMap((e) => colorsOf(e.card)));
  const mainById = new Map(main.map((e) => [e.card.oracleId, e]));
  const deckSubtypes = extractConditionalSubtypes(main);

  const legalPool = pool.filter((c) => {
    if (exclude.has(c.oracleId) || (c.typeLine ?? "").includes("Land")) return false;
    const cols = colorsOf(c);
    if (!cols.every((col) => deckColors.has(col))) return false;
    return isCardLegalInFormat(c, format as never);
  });

  const pickBest = (pred: (c: CardRecord) => boolean): CardRecord | undefined => {
    const matches = legalPool.filter((c) => {
      if (!pred(c)) return false;
      const cur = mainById.get(c.oracleId)?.quantity ?? 0;
      const cap = maxCopiesForCard(c, format as never);
      return cur + 2 <= cap;
    });
    matches.sort((a, b) => (a.cmc ?? 99) - (b.cmc ?? 99) || a.name.localeCompare(b.name));
    return matches[0];
  };

  const out: Candidate[] = [];

  for (const rule of PACKAGE_RULES) {
    if (!rule.applicable(main, hazards, deckSubtypes)) continue;

    const hasLeftInMain = main.some((e) => e.quantity >= 2 && rule.isLeft(e.card, deckSubtypes));
    const hasRightInMain = main.some((e) => e.quantity >= 2 && rule.isRight(e.card, deckSubtypes));

    // Case 1: One half is already established in main -> complete the missing partner (+2 copies)
    if (hasLeftInMain && !hasRightInMain) {
      const right = pickBest((c) => rule.isRight(c, deckSubtypes));
      if (right) {
        const forbid = new Set([right.oracleId, ...main.filter((e) => rule.isLeft(e.card, deckSubtypes)).map((e) => e.card.oracleId)]);
        const cutChanges = allocateCuts(cuts, mainById, pins, 2, forbid);
        if (cutChanges) {
          const changes: TrialChange[] = [
            ...cutChanges,
            { oracleId: right.oracleId, name: right.name, delta: 2, card: right },
          ];
          const label = changes.map((c) => `${c.delta > 0 ? `+${c.delta}` : c.delta} ${c.name}`).join(", ");
          out.push({ changes, label, synergy: `completes ${rule.description}` });
        }
      }
    } else if (hasRightInMain && !hasLeftInMain) {
      const left = pickBest((c) => rule.isLeft(c, deckSubtypes));
      if (left) {
        const forbid = new Set([left.oracleId, ...main.filter((e) => rule.isRight(e.card, deckSubtypes)).map((e) => e.card.oracleId)]);
        const cutChanges = allocateCuts(cuts, mainById, pins, 2, forbid);
        if (cutChanges) {
          const changes: TrialChange[] = [
            ...cutChanges,
            { oracleId: left.oracleId, name: left.name, delta: 2, card: left },
          ];
          const label = changes.map((c) => `${c.delta > 0 ? `+${c.delta}` : c.delta} ${c.name}`).join(", ");
          out.push({ changes, label, synergy: `completes ${rule.description}` });
        }
      }
    } else if (!hasLeftInMain && !hasRightInMain) {
      // Case 2: Neither half is at >=2 in main -> propose the coupled 4-card package (+2 Left, +2 Right)
      const left = pickBest((c) => rule.isLeft(c, deckSubtypes));
      const right = pickBest((c) => rule.isRight(c, deckSubtypes) && c.oracleId !== left?.oracleId);
      if (left && right) {
        const forbid = new Set([left.oracleId, right.oracleId]);
        const cutChanges = allocateCuts(cuts, mainById, pins, 4, forbid);
        if (cutChanges) {
          const changes: TrialChange[] = [
            ...cutChanges,
            { oracleId: left.oracleId, name: left.name, delta: 2, card: left },
            { oracleId: right.oracleId, name: right.name, delta: 2, card: right },
          ];
          const label = changes.map((c) => `${c.delta > 0 ? `+${c.delta}` : c.delta} ${c.name}`).join(", ");
          out.push({ changes, label, synergy: `coupled package: ${rule.description}` });
        }
      }
    }
  }

  return out;
}

/**
 * Propose 2-copy (or 1-copy fallback) meta-counter swaps against the active
 * opponent field hazards.
 */
export function discoverMetaCounterSwaps(args: {
  pool: readonly CardRecord[];
  main: readonly DeckEntry[];
  cuts: readonly CardRecord[];
  format: string;
  pins: Readonly<Record<string, number>>;
  exclude: ReadonlySet<string>;
  hazards: FieldHazards;
  limit?: number;
}): Candidate[] {
  const { pool, main, cuts, format, pins, exclude, hazards, limit = 4 } = args;
  if (cuts.length === 0) return [];

  const deckColors = new Set(main.flatMap((e) => colorsOf(e.card)));
  const mainById = new Map(main.map((e) => [e.card.oracleId, e]));
  const primaryCut = cuts[0];

  const scored: { card: CardRecord; score: number; reason: string }[] = [];
  const seen = new Set<string>();

  for (const c of pool) {
    if (seen.has(c.oracleId) || exclude.has(c.oracleId) || (c.typeLine ?? "").includes("Land")) continue;
    const cols = colorsOf(c);
    if (!cols.every((col) => deckColors.has(col))) continue;
    if (!isCardLegalInFormat(c, format as never)) continue;
    const cur = mainById.get(c.oracleId)?.quantity ?? 0;
    const cap = maxCopiesForCard(c, format as never);
    if (cur >= cap) continue;
    const hit = scoreMetaCounterCard(c, hazards, primaryCut);
    if (!hit) continue;
    seen.add(c.oracleId);
    scored.push({ card: c, score: hit.score, reason: hit.reason });
  }

  scored.sort((a, b) => b.score - a.score || (a.card.cmc ?? 99) - (b.card.cmc ?? 99));

  const out: Candidate[] = [];
  for (const item of scored.slice(0, limit)) {
    const cur = mainById.get(item.card.oracleId)?.quantity ?? 0;
    const cap = maxCopiesForCard(item.card, format as never);
    const want = Math.min(2, cap - cur);
    const forbid = new Set([item.card.oracleId]);
    const cutChanges =
      allocateCuts(cuts, mainById, pins, want, forbid) ??
      (want > 1 ? allocateCuts(cuts, mainById, pins, 1, forbid) : null);
    if (!cutChanges) continue;
    const added = -cutChanges.reduce((s, x) => s + x.delta, 0);
    const changes: TrialChange[] = [
      ...cutChanges,
      { oracleId: item.card.oracleId, name: item.card.name, delta: added, card: item.card },
    ];
    const label = changes.map((c) => `${c.delta > 0 ? `+${c.delta}` : c.delta} ${c.name}`).join(", ");
    out.push({ changes, label, synergy: `meta counter: ${item.reason}` });
  }

  return out;
}
