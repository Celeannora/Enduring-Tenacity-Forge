# Auto-improve

Auto-improve (Test tab, under the matchup setup) tests the deck, tries one-for-one card swaps, keeps the ones that win clearly, and repeats until the deck reaches a win rate the user types in.

## What the user sets

- Target win rate, 50 to 95 percent. This is the meta-weighted win rate in Forge AI-versus-AI games over the opponents chosen above the panel. It is not a ladder win rate.
- Most rounds (default 8) and a time limit (default 1.5 hours).

## How a round works

1. Baseline: the current list plays every chosen opponent once (12 games each). If it already meets the target, the loop ends.
2. Candidates: cuts come from the tuner's own cut suggestions (bold strength), then from the lowest measured card impact. Seeds and pinned copies are never cut. Replacements come from the local card database, minus cards that already lost a head-to-head for this deck.
3. Screen: each candidate swap (6 per round) plays 5 games per opponent.
4. Confirm: the best two screened swaps play 20 games per opponent on fresh games. Only these games decide.
5. Keep a swap only if it beats the current list by at least 2 points and the one-sided 90 percent bound on the gain is above zero. A kept swap is applied to the deck and recorded in the evidence ledger; a swap that fails is recorded as reverted so it is not offered again.
6. After a swap is kept and the target looks reached, the list plays once more on fresh games. The target counts only if that holds, because the games that picked a swap flatter it.

## When it stops

Target reached, round limit, time limit, two rounds in a row with no kept swap, no new swaps left, an engine error, or Stop. After a run, "Restore the list from before" puts the starting deck back.

## Continuous-loop variant

Tick **Continuous loop** in the panel for the variant on the `feat/continuous-loop` branch. It keeps testing, swapping and retesting until the user presses Stop, the time limit runs out, or no new swaps are left:

- The target win rate, the round limit and the stall limit are ignored — a reached target is a milestone, not a stop.
- Swaps rejected against an earlier version of the list are reconsidered once a swap is kept, because the deck they were judged on has changed. The swap just kept is never re-tried.
- The same screen/confirm keep bar applies every round, so a swap is still kept only when it clearly beats the current list on fresh games.
- Candidate exhaustion is the natural end: a finite pool of swaps runs out, so the loop cannot spin forever on the same ideas.

Code: `continuous` in `src/lib/autoloop/autoloop.ts` (preset `DEFAULT_CONTINUOUS_LOOP`), the checkbox in `src/components/AutoImprovePanel.tsx`.

## Limits worth knowing

- Early stop and parallel engines (Test speed settings) apply, so a round takes far fewer games than the plan when matchups are lopsided.
- Win rates from a few dozen games per opponent carry several points of noise. A high target on a small field can be hit by luck, which is why the last check uses fresh games.
- Lands are not swapped by the loop; use the suggestions panel for mana changes.

Code: `src/lib/autoloop/autoloop.ts` (decision loop, engine-free and unit-tested), `src/lib/autoloop/candidates.ts` (swap candidates), `src/components/AutoImprovePanel.tsx` (UI), and the glue in `src/components/ForgeSimPanel.tsx`.
