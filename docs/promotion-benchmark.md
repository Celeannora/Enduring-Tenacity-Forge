# AutoLoop promotion benchmark

This checks whether the real `runAutoLoop` decision releases noise and whether it can still find a large improvement. The game outcomes are synthetic. This is not a Forge win rate, a card evaluation, or a test of the championship pipeline.

## Reproduce

After `npm ci`, run from the repository root:

```sh
npm run --silent benchmark:promotion
npm run --silent benchmark:promotion -- --smoke
npx vitest run src/lib/autoloop/__tests__/promotionBenchmark.test.ts
```

The default is 1,500 searches per scenario. Smoke runs the first 256 null and randomized positive searches, omitting the fixed-first sensitivity. It is a regression check, not the release estimate.

The CLI writes JSON with rates as fractions, costs summed over each scenario, and the exact options and seed offsets. It exits nonzero for unexpected terminations, incomplete or repeated challenges, inconsistent release records, **more than 5% false promotions under the null**, or **less than 80% recovery of the randomized planted gain**. These are point-estimate gates. The two-sided 95% Wilson intervals describe Monte Carlo uncertainty across searches, not uncertainty across individual games.

## What counts

- **Null:** The original and every proposal have win probability 55%. Any release is false.
- **Positive:** Until staged, one randomly positioned proposal of each six has win probability 65%. Once staged, that gain persists; all other swaps are neutral. Recovery requires that the actual released list includes this proposal. A release of only neutral swaps counts as false, not as recovery.
- **Fixed-first sensitivity:** The historical fixture put the gain first, which can favor it on a tied screen. Repeat that placement separately for comparison, without using it to pass the gate. Proposal IDs, labels and order are identical across all scenarios. Only the game sampler and scorer know the helpful ID.
- **Denominator:** All searches, including those with no staged swap. A staged swap is not a promotion. One challenge tests the final list as a whole, not each change to it.
- **Budget:** Use eight equally weighted simulated opponents, independent Bernoulli games and a 95% target to exercise stalled and round-limited searches. Defaults allow eight rounds, two consecutive stalls, 12 baseline games per opponent, five per screened candidate and 20 per confirmation, with at most two candidates confirmed each round. A staged list gets one fresh challenge against the original at 75 games per opponent per arm (600 each). No retry.
- **Random streams:** For zero-based search index `i`, Mulberry32 seeds are `123456+i` (search), `345678+i` (original), `567890+i` (challenger), `765432+i` (randomized position) and `987654+i` (post-decision audit). All scenarios use the same game seed offsets. The audit samples 8,000 additional games per released list, including unchanged originals. These results never reach the optimizer.

## Measured promotion results

Full run on Node 20.20.2, with the seed manifest above. The current loop now compares both arms on fresh games for every shortlisted positive screen instead of filtering against a stale result. This changes which lists reach validation.

| Scenario | Staged lists challenged | Released | Outcome per 1,500 searches | 95% Wilson interval | Mean exploratory rate | Independent audit |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Null | 905 | 38 | 38 false (2.53%) | 1.85–3.46% | 57.92% | 55.02% |
| Positive, randomized | 1,393 | 1,335 | 1,330 genuine (88.67%) | 86.96–90.17% | 67.09% | 63.87% |
| Positive, fixed first | 1,410 | 1,349 | 1,347 genuine (89.80%) | 88.17–91.23% | 67.32% | 63.99% |

Of the 1,393 randomized positive challenges, 1,367 contained the real gain. Validation rejected 37 of those and released five neutral-only lists. Counting all 1,335 releases as detections would overstate recovery.

| Scenario | Rounds | Screened | Staged swaps | Search games | Challenge games | Audit games |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Null | 5,497 | 32,982 | 1,891 | 3,876,080 | 1,086,000 | 12,000,000 |
| Positive, randomized | 7,286 | 43,716 | 3,531 | 5,043,040 | 1,671,600 | 12,000,000 |
| Positive, fixed first | 7,304 | 43,824 | 3,530 | 5,031,680 | 1,692,000 | 12,000,000 |

## Frozen comparison

The historical reference is [the original loop at 9e0a010](https://github.com/Celeannora/Enduring-Tenacity-Forge/blob/9e0a010fd026601bd8dd70fd21dafd68c6999e5c/src/lib/autoloop/autoloop.ts) with the same search and audit seeds, field, target and default `keepZ=0.674`. Its keeps immediately changed the deck. Historical numbers are frozen, not recomputed by the CLI; the old loop did not spend the additional challenge budget. The comparison therefore measures policy plus extra games, not equal-compute superiority.

| Historical result, 1,500 searches per scenario | Count | Rate (95% Wilson interval) | Mean returned rate | Independent audit |
| --- | ---: | ---: | ---: | ---: |
| Null, any keep | 704 | 46.93% (44.42–49.46%) | 58.27% | 55.02% |
| Positive, fixed first, kept real gain | 1,303 | 86.87% (85.06–88.48%) | 67.37% | 63.69% |

Rates in the last two columns average all searches. Counting each request as games per opponent times eight and excluding post-decision audits, the old loop used 2,456,400 games under the null and 3,463,040 with the gain first. The corresponding new totals are 4,962,080 (2.02×) and 6,723,680 (1.94×), including both search and validation. The randomized positive scenario used 6,714,640 games.

The high recovery target concerns a ten-percentage-point effect, not a two- or three-point edge. These controls do not establish the same error rates for a skewed field, dependent games, a different pilot or repeated attempts at promotion.
