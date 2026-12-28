# Offline generation benchmark

This measures construction, not wins. It runs nine requests with and without
named cards, covering Aggro, Midrange, Control, Tempo, Combo, Ramp and Prison.
The no-seed arm keeps the same colors and archetype. It does not discover a
color combination or search across archetypes.

## Reproduce

From a checkout with dependencies installed, run:

```sh
npm run --silent benchmark:generation
npx vitest run src/lib/__tests__/benchmarkGeneration.test.ts
npm run --silent benchmark:generation -- --cards-jsonl /path/to/oracle_cards.jsonl > generation.json
```

Without a path the command creates and cleans up a small fictional JSONL pool.
It exercises the real index, generator, CLI export checks and deck parser using
four optimizer iterations per request. Do not treat those cards, rankings or
lists as game data. The tests also run the production CLI against a Modern-only
card in this fixture, check exact and minimum quantities, and verify that an
off-color locked request cannot overwrite a valid export.

For the full run, supply a local Scryfall Oracle snapshot as **one JSON object
per line**, not a JSON array. No network or Forge process is needed. Capture
`git rev-parse HEAD` and `node --version` alongside the report. Keep the file
unchanged during the run. Compare reports only when the card-file SHA-256,
field hashes, date, platform and iteration budget match.

## Reading the report

- Each arm makes one deterministic offline generation call with Standard
  legality and the Arena platform. The full run requests 200 optimization
  iterations and uses the bundled Bo1 profile. No external combo scan, color
  exploration, fitness search or sideboard is requested. The generator's
  internal heuristics remain active.
- `asOf` freezes the printing cutoff, not legality. Legality comes from the
  input snapshot. `poolSize` counts eligible Oracle identities, not printings.
  `coverage` counts unweighted mainboard copies across the bundled Bo1 and Bo3
  lists. A missing name means this index could not resolve it, not that no
  Arena printing exists. A representative Oracle row is not a printing catalog.
- Guided requests use automatic quantities. Each successful row includes its
  Arena text and board-aware Oracle deck hash. Re-import resolves every parsed
  name through the same index, compares identity totals rather than hashes,
  then rechecks legality, colors, requested quantities and the 60-card target.
  This is not a live Arena client import.
- `focusCopies` follows `names` order. Singletons and playsets count distinct
  nonland identities at one and four copies. Land classification uses the
  front face. Shared copies sum the smaller count per Oracle identity across
  two mainboards. Unresolved reference copies cannot contribute to overlap.
  No-seed results may independently contain the named cards.
- A failed build stays in the denominator, with its request and error instead
  of an export. Any failed row or invalid input makes the command exit nonzero.
  A high overlap, a playset or a passing run is not a strength or novelty gate.

## Historical comparison

The three archived focus runs at
[9e0a010](https://github.com/Celeannora/Enduring-Tenacity-Forge/tree/9e0a010fd026601bd8dd70fd21dafd68c6999e5c)
used the CLI's default focus mode and inferred colors, with `--no-combos`.
The matching probes preserve their name order, archetype and colors. The
original pool contained 4,608 records. The benchmark uses the current pool
and quantity policy together, so a change cannot be attributed to either alone.

| Probe | Archetype / colors | Comparison mainboard | Focus copies | Shared / 60 | Shared nonlands | Singles / playsets |
| --- | --- | --- | ---: | ---: | ---: | ---: |
| red | Aggro R | Bo1 Mono-Red Burn | 3 | 27 | 7 | 4 / 6 |
| landfall | Midrange G | Bo3 Mono-Green Landfall | 3 | 23 | 10 | 4 / 5 |
| dimir | Midrange BU | Bo1 Dimir Midrange | 3 | 14 | 3 | 8 / 6 |

Historical Oracle SHA-256:
`b402af77835e3a05a8bcd2b244d70e8d27388de56a0e0934e33100a3c024cfc4`.
All nine focus names were four-ofs in the matching references, so the archived
outputs contained 9 of 36 reference copies. The other six requests and all
no-seed arms establish new baselines. In particular, the Hope probe has no
matching reference and does not reproduce a historical combo-enabled run.
The bundled field also informs construction, so these are not held-out lists.
