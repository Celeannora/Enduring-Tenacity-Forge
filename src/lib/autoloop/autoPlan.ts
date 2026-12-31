/**
 * autoPlan.ts — Turns "improve my deck" into optimizer settings.
 *
 * The user sets at most a time limit. Everything else follows from the number
 * of opponents and how fast this computer plays, so a slow computer tests
 * fewer ideas properly instead of many ideas badly.
 */

/** What the user can set. The defaults need no input. */
export interface AutoImproveOptions {
  /** Null picks a limit that leaves room for at least two rounds on this computer. */
  maxMinutes: number | null;
  /** Stop as soon as the deck measures this well, 0-1. Null keeps looking until the time is up. */
  targetWinRate: number | null;
  /** Ideas per round, or null to fit the time limit. */
  ideasPerRound: number | null;
  /** Ask for stronger evidence before keeping a change. */
  strict: boolean;
}

export const DEFAULT_AUTO_IMPROVE: AutoImproveOptions = {
  maxMinutes: null,
  targetWinRate: null,
  ideasPerRound: null,
  strict: false,
};

export interface AutoPlan {
  confirmSeeds: number[];
  gamesPerOpponentPerSeed: number;
  candidatesPerRound: number;
  finalists: number;
  promoteZ: number;
  stallRounds: number;
  maxRounds: number;
  maxSearchMs: number;
  /** Games in one typical round, and in the first measurement plus the final check. */
  roundGames: number;
  fixedGames: number;
  roundMinutes: number;
  /** Longest expected run, final check included. */
  totalMinutes: number;
  /** False when not even one full round fits in the time limit. */
  fits: boolean;
}

/** Games each deck should play before a decision; fewer cannot tell a 10-point gain from luck. */
const GAMES_PER_DECISION = 128;
/** Automatic time limit on a computer fast enough to use it well. */
const AUTO_MINUTES = 60;
const TIERS = [
  { ideas: 16, finalists: 3, games: 8 },
  { ideas: 12, finalists: 3, games: 8 },
  { ideas: 8, finalists: 2, games: 8 },
  { ideas: 6, finalists: 1, games: 8 },
  { ideas: 6, finalists: 1, games: 4 },
] as const;

export function planAutoImprove(
  options: AutoImproveOptions,
  opponents: number,
  minutesFor: (games: number) => number,
  random: () => number = Math.random,
): AutoPlan {
  const field = Math.max(1, opponents);
  const seeds = Math.min(8, Math.max(2, Math.round(GAMES_PER_DECISION / (8 * field))));
  const screenSeeds = Math.ceil(seeds / 2), quickSeeds = Math.ceil(screenSeeds / 2);
  const cost = (ideas: number, finalists: number, games: number) => {
    const perSeed = games * field;
    // Quick screen, longer screen of the better half, then finalists plus the merged change; each stage replays the current list.
    const round = perSeed * ((ideas + 1) * quickSeeds + (Math.max(4, Math.ceil(ideas / 2)) + 1) * screenSeeds + (finalists + 2) * seeds);
    return { round, fixed: perSeed * seeds * 5 };
  };
  const tiers = TIERS.map((t) => {
    const ideas = options.ideasPerRound ?? t.ideas;
    const c = cost(ideas, t.finalists, t.games);
    return { ...t, ideas, ...c, roundMinutes: minutesFor(c.round), fixedMinutes: minutesFor(c.fixed) };
  });
  const smallest = tiers[tiers.length - 1];
  const limit = options.maxMinutes ?? Math.max(AUTO_MINUTES, Math.ceil(smallest.fixedMinutes + 2 * smallest.roundMinutes));
  // Room for at least two rounds is better than one bigger round.
  const tier = tiers.find((t) => t.fixedMinutes + 2 * t.roundMinutes <= limit) ?? smallest;
  // The final check is about four fifths of the fixed games, and the search must leave time for it.
  const searchMinutes = Math.max(limit / 2, limit - tier.fixedMinutes * 0.8);
  return {
    confirmSeeds: Array.from({ length: seeds }, () => 1 + Math.floor(random() * 0x7ffffffe)),
    gamesPerOpponentPerSeed: tier.games,
    candidatesPerRound: tier.ideas,
    finalists: tier.finalists,
    promoteZ: options.strict ? 1.64 : 1.28,
    stallRounds: 3,
    maxRounds: 50,
    maxSearchMs: searchMinutes * 60_000,
    roundGames: tier.round,
    fixedGames: tier.fixed,
    roundMinutes: tier.roundMinutes,
    totalMinutes: Math.round(searchMinutes + tier.fixedMinutes * 0.8),
    fits: tier.fixedMinutes + tier.roundMinutes <= limit,
  };
}
