# Enduring-Tenacity-Forge

Client-side Magic: The Gathering deck builder using React, TypeScript, Vite,
Zustand and IndexedDB. No application backend is required. Card/deck data is
stored in the visitor's browser. AI providers are optional.

Enduring-Tenacity-Forge is a new build derived from
[Intimidation-Tactics](https://github.com/Celeannora/Intimidation-Tactics)
(imported at commit `6a07231`). Its goal is to add optional, local rules-engine
evidence (Forge and XMage) on top of the existing heuristic analysis. See
[`docs/BUILD_PLAN.md`](docs/BUILD_PLAN.md) and the architecture study in
[`docs/architecture/xmage-forge-comparison.md`](docs/architecture/xmage-forge-comparison.md).

## Setup and play (Windows, one step)

Double-click **`Setup and Play.cmd`**. No administrator rights and no existing
Node.js or Java are needed.

- The first run downloads about 650 MB (Node.js, a Java 17 runtime and the Forge
  rules engine) into the ignored `.runtime/` folder, checks each file against a
  pinned SHA-256, then starts the app and the engine and opens your browser.
  Later runs start in seconds. Needs Windows x64 and about 2 GB of free disk.
- In the app, press **Download from Scryfall** once to load the card database.
- Generate or import a deck, then open **Test**. Choose opponents
  from the current Standard meta, the number of games and the AI profile, then
  press **Run**. Forge plays the games AI vs. AI and the panel shows each
  matchup's record, win rate, 95% range and a meta-weighted overall rate.
  Real decks take roughly 15-40 seconds per game.
- **Auto-improve** (same tab): choose a target and a time limit. Swaps stay on
  a working copy until the whole list beats the original in a fresh comparison.
  See [how the final challenge works](docs/auto-improve.md).
- Closing the terminal stops the app and the engine. Logs are in `.runtime/logs/`.
- Forge is GPL-3.0 and runs as a separate local program; see
  [`bridges/forge-bridge/README.md`](bridges/forge-bridge/README.md).

## Older launcher file

`Start MTG Deck Builder.cmd` now does exactly the same as `Setup and Play.cmd`,
so either file works. Running `scripts\Start-DeckBuilder.ps1` directly before
setup has finished also hands off to setup automatically. Once running, the
terminal menu offers **O** (open app), **S** (stop), **R** (start/restart),
**L** (logs) and **Q** (quit). The address stays **http://localhost:5173**, so
your browser data is kept.

Launcher checks (Windows): `node --test tests/launcher.test.mjs` and
`powershell.exe -NoProfile -ExecutionPolicy Bypass -File tests/launcher-gui.ps1`.
Despite its historical filename, the acceptance script drives the real terminal
menu through redirected stdin/stdout on an unused local port without opening a browser.

## Generate a candidate

After installing dependencies, provide a local Scryfall Oracle file in JSONL
format (one card object per line, not a JSON array). You can set
`ETF_CARDS_JSONL` instead of passing `--cards-jsonl`. Replace the example
seed with a legal card in your snapshot. Generation runs offline by default.

    npm run generate -- --cards-jsonl oracle_cards.jsonl --format standard --platform arena --seed "2+ Enduring Tenacity" --out candidate.txt

Repeat `--seed` for multiple cards. By default a name lets the generator
choose the count, `2 Name` locks two copies, and `2+ Name` sets a minimum.
With `--seed-mode seed`, counts are exact (one if omitted).

For Arena, supply `--printings-jsonl printings.jsonl` if the Oracle file
lacks the Arena printing. A name-only warning means the exact printing
could not be verified. Check those cards in Arena before relying on the
export. `--platform any` does not check Arena availability. The
`--as-of YYYY-MM-DD` cutoff filters printings, not historical legality.
Use `npm run generate -- --help` for all options.

## Compare and optimize with Forge

Start the local Forge bridge before running `championship`. To build from
references instead of seeds:

1. Save two or more current real lists of the archetype as Arena text files.
2. `npm run consensus-build -- --ref a.txt --ref b.txt --lock "4 Card Name" --cards-jsonl oracle_cards.jsonl --out candidate.txt` builds a starting list from the cards those lists agree on.
3. `npm run championship -- --anchor a.txt --anchor b.txt --deck candidate.txt --mode bo1 --cache runs.jsonl` plays every list against the same field on the same seeds and reports each candidate's gap to the best reference with a 95% interval.

To optimize, pass exactly one `--deck` and a card file (`--cards-jsonl` or
`ETF_CARDS_JSONL`). Anchors are optional comparisons, never optimization
targets, regardless of argument order.

    npm run championship -- --anchor a.txt --deck candidate.txt --optimize --cards-jsonl oracle_cards.jsonl --out result.json --export winner.txt

Search is exploratory. A finalist must beat the original candidate on fresh
games, not just outperform a reference. The JSON report records `seedPlan`
and `holdout` (null if there was no challenger). Only a `promoted` result
changes the exported list. On a completed run without promotion, `winner.txt`
contains the original list. See [budgets and limitations](docs/auto-improve.md).

## Offline benchmarks

These commands require neither Forge nor a network connection after installation.
They check software behavior, not ladder win rates.

- [Generation](docs/generation-benchmark.md): `npm run benchmark:generation`
  uses a synthetic card pool. Add `-- --cards-jsonl oracle_cards.jsonl` to
  measure a local snapshot instead.
- [Promotion](docs/promotion-benchmark.md): `npm run benchmark:promotion`
  runs seeded null and positive controls. Add `-- --smoke` for a shorter run.

Use `npm run --silent benchmark:promotion` or `npm run --silent benchmark:generation`
to capture JSON on stdout without npm's command banner.

## Build and verify

Use Node.js 22.x or 24.x and npm in a Git checkout. The deployment tests
inspect tracked files as well as the built payload.

    npm ci --ignore-scripts
    npm run verify

The [verification workflow](.github/workflows/verify.yml) runs this sequence
on Linux with both Node versions, plus the separate Windows launcher checks
above on Node 22. To isolate a failure, run the relevant step:

1. `npm run lint`, `npm run lint:scripts` and `npm run typecheck:scripts`
   check the app's lint rules and the CLI files listed in `tsconfig.scripts.json`.
2. `npm test -- --maxWorkers=2 --testTimeout=60000` runs the unit suite.
   Tests with explicit timeouts retain their own limits.
3. `npm run test:cli` loads both CLI help screens and runs both offline benchmarks.
4. `npm run build` type-checks the app and builds the production files.
   Use `npm run typecheck` for the app check alone.
5. `node --test tests/deployment.test.mjs` checks the completed build.

## Deploy

Upload only the contents of `dist/` to an HTTPS static host at the origin root.
Do not upload this repository, `node_modules/`, `src/`, tests or `.hermes/`.
Production needs no Node or Python server and no server-side API keys.

Serve JavaScript, CSS, JSON, PNG and the web manifest with their appropriate MIME
types. Serve `index.html`, `manifest.webmanifest` and `sw.js` with revalidation
(e.g. Cache-Control: no-cache); hashed files under `assets/` may use long-lived
immutable caching. Keep old hashed assets available during a rolling update.

Root-path hosting is the supported deployment shape. Subpath hosting, including
GitHub Pages project URLs, requires a separate URL/service-worker compatibility
change; changing Vite's base alone is insufficient.

Open the deployed URL, load the card database from Scryfall or a local file, and
verify search, deck editing, import/export and the service worker. Optional AI
providers require their own reachable endpoints and browser CORS permission.
Do not provide real credentials as part of a release smoke test.

## Repository boundaries

Source, tests, fixtures, build configuration and the active snapshot-refresh tool
are tracked so releases can be reproduced. Only `dist/` is deployed. One-off pool,
calibration and playtest drivers are archived locally rather than shipped in Git.

All new plans belong in `/.hermes/plans/`. Local planning history, diagnostic
reports and one-off outputs belong in `/.hermes/archive/` or another directory
under `/.hermes/`. The entire workspace is Git-ignored. Ignoring a path does not
untrack previously committed files; remove those explicitly from the index.

Bundled snapshots under `src/data/` are application inputs, not stale outputs.
The maintenance command `npm run refresh-meta` is optional and performs network
requests; it is not part of installation, tests or deployment.

## License and attribution

GNU GPL v3.0; see LICENSE. Keep LICENSE with distributed builds and retain the
source and other notices required by the license.

Enduring-Tenacity-Forge (like Intimidation-Tactics, from which it derives) is unofficial Fan Content permitted under the Fan Content
Policy. Not approved/endorsed by Wizards. Portions of the materials used are
property of Wizards of the Coast. ©Wizards of the Coast LLC.
