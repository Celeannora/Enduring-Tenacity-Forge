# Auto-improve and Championship

Open **Test**, choose opponents and look below the matchup settings.
**Auto-improve** searches for card swaps. **Championship** can compare lists
or optimize one. Both optimizers test changes on a working copy and make at
most one change to the editor: applying the complete winning list.

## Set a goal

For Auto-improve, choose a target from 50% to 95%, a round limit (default 8)
and a time limit (default 90 minutes). The target is a meta-weighted win rate
in Forge AI-versus-AI games, not a prediction about the ladder.

Check the estimated time for the final challenge before you start. It takes
at least 1,200 games in addition to the search. A short time limit may leave
no time to finish it. Stopping a run does not apply provisional swaps.

## How Auto-improve searches

1. **Baseline:** play the current list for 12 games per opponent. If a list
   appears to reach the target, recheck it on 20 fresh games per opponent.
   If the unchanged original passes that check, no swap is needed.
2. **Screen:** try up to six one-for-one swaps per round, five games per
   opponent each. The search protects pinned copies and seeds. You can
   include swaps with no synergy for comparison.
3. **Compare:** for up to two promising swaps, test both the working list
   and the variant on fresh games, 20 per opponent each. The default staging
   rule requires at least a two percentage point gain and a positive
   one-sided lower bound at about 75% confidence. This is a search heuristic,
   not evidence that a swap should be applied.
4. **Stage:** keep at most one swap on the working copy per round. Search
   ends after a successful target recheck, the round limit, two consecutive
   rounds without a staged swap, or no remaining candidates. Only a changed
   working copy needs a final challenge.

## How a list earns promotion

Freeze the finalist. Test it and the original on separate fresh game streams
against the same field. The games that selected the swaps do not count.
Auto-improve rounds 600 games per list up to an equal count per opponent.
Championship also divides the budget across seeds. The final comparison
requires the full game counts, not an early-stopped estimate.

- **Promoted:** the finalist gains at least two percentage points and the
  one-sided 95% lower bound for the gain is above zero. This is evidence for
  the whole list, not for every swap in isolation. It can improve on the
  original without reaching your target.
- **Rejected:** the completed comparison did not show enough improvement.
  The original stays. This does not prove the finalist is worse.
- **Inconclusive:** missing or unusable matchups, inconsistent records,
  fewer than 600 scheduled games per list or too little effective evidence
  cannot justify promotion. The original stays.

An engine error, cancellation, expired Auto-improve time limit or intervening
deck edit prevents automatic application. After a promotion, use the restore
button before making further edits to return to the starting list.

Rates use decided games within each matchup, weighted by opponent share.
Draws and unequal weights can reduce the effective sample size. The displayed
two-sided 95% interval and the one-sided promotion check answer different
questions. Both use an independent-game approximation. Fresh seeds do not
test unseen opponents, remove pilot bias or guarantee independent outcomes.
Repeatedly trying the same challenge until it passes undermines the check.

## Reproduce a Championship run

See [the CLI example](../README.md#compare-and-optimize-with-forge).
The reference gap is reported separately and does not decide promotion.

- **Search seeds:** use `--seed 42` for a single literal seed, `--seeds 4`
  for four deterministic seeds, or `--seeds 42,99` for a list.
- **Final seeds:** `--holdout-seeds 43,99,201,890` requests four seeds for
  the original arm. Otherwise the optimizer draws four fresh seeds. The
  challenger uses a separate stream; collisions can change requested seeds.
  Save the actual `seedPlan` from `--out result.json`, the deck files, field,
  card snapshot and engine settings for replay.
- **Game budget:** `--holdout-games` sets games per opponent per seed.
  With eight opponents and four seeds, the default is 19 games each
  (608 per list). Setting it to 20 gives 640 per list. Smaller fields
  may need more games per seed. A short smoke run is not proof of a gain.

For reproducible tests without Forge, run the
[synthetic promotion controls](promotion-benchmark.md).
