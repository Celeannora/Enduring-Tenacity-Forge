# Strategy and package benchmark

This offline regression suite checks whether a card interaction reaches the
right downstream engine. It does not run Forge, use measured match outcomes,
prove a combo is legal to execute, or establish that a deck is competitive.

## Replay

Run from a checkout with dependencies installed. No downloads, private card
files, live field or additional scripts are needed.

```sh
STRATEGY_BENCHMARK=1 npx vitest run src/lib/__tests__/strategyBenchmark.test.ts --maxWorkers=1
```

Omit the environment variable for quiet CI assertions. With it, lines beginning
with `{"label":` report model metrics, unsupported identities, search budgets,
holdout decisions and discovery attempts. Preserve the full output including
failures, the checkout revision and local changes, and the Node version.

The 60-card execution lists use four copies of each of nine spells and 24 lands.
Each passes the Standard validator **against its fixture metadata**. That does
not imply current Arena availability. Some probes deliberately replace cards
with synthetic controls. The shared `src/test/fixtures/standard-pool.json`
contains two TST stand-ins: a mono-white Hope Estheim with variable power and a
blue Space-Time Anomaly enchantment. Do not use these to test the printed
cards. This suite embeds the FIN 226 and EOE 229 identities, costs, types and
rules text locally and does not modify the golden corpus.

## Deterministic checks

Execution pairs use the **experimental**, opt-in evaluator
(`strategyScoring: true`, CLI `--strategy-scoring`), 128 trials per arm with
seed 37, no field and no named matchup. Without that switch, generation uses
the previous evaluator. The control probe checks the omitted and explicit
false settings agree. Only `strategyTerms: false` on the opt-in evaluator
isolates its scoring bonus without also changing execution. Discovery and both
search arms in this suite explicitly opt in too.

Equal starting seeds do not force divergent lines to consume the same
random draws. Package-only probes use partial lists with a 60-card denominator
where applicable. Access means seeing the pieces, not paying for them.

| Family | Required comparison | Boundary |
| --- | --- | --- |
| Aggro / burn | Cheap spells reduce idle starts versus three expensive threats. Nine synthetic burn playsets kill earlier at one mana than five. Shock reaches a spell-trigger package; a creature decoy does not. | Report the representative turn-five kill difference even if zero or negative. |
| Tempo / midrange | Untapped versus always-tapped blue sources at fixed source count: higher turn-five power and early interaction plus pressure. | Does not price conditional untapped lands. |
| Control | Live counters versus same-cost blanks: more early interaction. Turning off the strategy bonus leaves simulation unchanged. | An additive bonus is not a win-rate increase. |
| Ramp / landfall | Replacing lands with mana creatures lowers nine-card access to a land plus a landfall payoff. | Not a simulation of extra land drops. |
| Graveyard | Self-mill reaches a recursion package; opponent-only mill does not. | Does not guarantee the right target is in the graveyard. |
| Sacrifice / tokens | Creature tokens feed a creature outlet; Treasure does not. | Does not estimate recurring fodder value. |
| Artifacts / typal | A one-mana artifact reaches an artifact payoff; a one-mana instant does not. | Not a complete creature-type matrix. |
| Combo / alternate wins | Seeing both pieces exceeds executable assembly by turn six. Removing the partner prevents assembly. | Checks the two pieces, not a starter, loop resolution or lethal damage. |
| Lifegain to mill | Equal gain in one or four events changes event count but not amount-based mill. Current life can mill without a gain spell. | Compare opponent cards milled, not inferred wins. |
| Unseen / hybrid | Unnamed creature, gain relay and mill payoff: lower access with one starter copy, zero without it, and higher score with a starter than a blank. | A synthetic transfer check, not a withheld training set. |

The lifegain interaction contrast is **both minus payoff alone minus source
alone plus neither**. Its controls retain a lifelink body and a same-cost blank
spell. The hybrid additionally reports the score with quantity weighting off.
The two scoring scales need not move in the same direction.

## Search diagnostics

- **Single versus coordinated:** Both start from the same red list with four
  Shock copies locked, proposal seed 29, eight distinct candidate evaluations
  each and at most 64 attempts. The package mode mixes coordinated and single
  moves. Count actual package evaluations, not merely proposals. The baseline
  and two 1,000-trial checks (seed 1037) are outside each eight-call budget.
  Equal counts do not imply equal CPU time.
- **Holdout:** A true decision requires a higher fresh-shuffle model score.
  False means rollback; null means no search improvement to check. A rejected
  challenger score is not the score of the returned deck. These are new
  shuffles, not independent opponents or evidence for release.
- **No-seed discovery:** Four strategy/color hypotheses use the existing
  synthetic five-color fixture, with one full-pool refinement and no time
  cutoff. Reversing the input must reproduce the entries and diagnostics. The
  winner must validate, and a contradictory fixed-color lock must fail.
  Compare legal to attempted counts, not only the winner. Refinements are
  separate from attempts. A zero field size means execution-only scoring.

## Failed predictions

The initial representative red probe produced **0/128 turn-five kills in
both arms**. It failed the proposed early-kill advantage; the initial search
also retained no moves in either mode. This exposed a gap in spell-trigger
coverage. The unchanged representative comparison remains a reported
diagnostic alongside a separate direct-damage control. Do not count the
control as confirmation of the original prediction or choose a new seed to
force an advantage.
