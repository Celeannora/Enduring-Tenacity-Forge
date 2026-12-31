# Auto-improve

Auto-improve (Test tab, under the matchup setup) has one button, **Improve my deck**. It tries card changes in Forge games against the chosen opponents, keeps the ones that win more, and finishes with a check of the old list against the new one. No settings are needed. Seeds and pinned cards are never cut.

## Settings (all under "Advanced settings")

- Time limit. Automatic is an hour, or longer on a computer too slow to finish two rounds in an hour. The limit ends the search; the final check still runs after it.
- Stop at win rate. Off by default.
- Ideas tested per round. Automatic fits the time limit (`src/lib/autoloop/autoPlan.ts`).
- Only keep very clear improvements. Asks for about 95 percent one-sided confidence instead of 90.

## How a round works

1. Ideas: whole-slot swaps (all copies of a card), card packages, answers to the opponents, cards from opposing lists, and faster lands.
2. Screen: every idea plays a short set of games. The worst half is dropped and the rest play more. Screening only ranks ideas.
3. Confirm: the best ideas, plus one merge of every idea that looked good, play fresh games. Close calls get more. A change is kept only if it is at least 2 points ahead with enough confidence.
4. Prune: if the merge wins, it is replayed without each of its parts. Parts that hold it back are dropped, but only if the shorter version also wins on fresh games.

The search ends at the time limit, at the target win rate if one is set, after three rounds in a row without a kept change, when ideas run out, or on Stop.

## Final check

The original and the improved list both play new games that no earlier step used. Only this result is reported as the gain. If the improved list is not ahead, the original deck is put back. Stopping by hand skips this check, and the panel says the gain is not confirmed.

"Restore the list from before" puts the starting deck back.

## Limits worth knowing

- Results are Forge AI-versus-AI games, weighted by each opponent's share of the meta. They are not ladder win rates.
- Small gains need far more games than large ones: about 225 games per deck to see a 10-point gain, 900 for 5 points and 22,000 for 1 point. The search therefore looks for large changes and will miss small ones.

## Code

`src/lib/autoloop/championship.ts` (search and decisions), `autoPlan.ts` (automatic settings), `candidates.ts` and `packages.ts` (ideas), `src/components/AutoImprovePanel.tsx` (UI), and `runAuto` in `src/components/ForgeSimPanel.tsx` (glue). The "Advanced: compare several decks" section and `scripts/championship.ts` use the same optimizer.
