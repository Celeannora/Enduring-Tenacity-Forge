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

Double-click **`Start Enduring Tenacity.cmd`**. No administrator rights and no existing
Node.js or Java are needed.

- The first run downloads about 650 MB (Node.js, a Java 17 runtime and the Forge
  rules engine) into the ignored `.runtime/` folder, checks each file against a
  pinned SHA-256, then starts the app and the engine and opens your browser.
  Later runs start in seconds. Needs Windows x64 and about 2 GB of free disk.
- In the app, press **Download from Scryfall** once to load the card database.
- Generate or import a deck, then open **Playtest > Simulate**. Choose opponents
  from the current Standard meta, the number of games and the AI profile, then
  press **Run**. Forge plays the games AI vs. AI and the panel shows each
  matchup's record, win rate, 95% range and a meta-weighted overall rate.
  Real decks take roughly 15-40 seconds per game.
- **Auto-improve** (same tab): press **Improve my deck** and it tests card changes in
  Forge games and keeps the ones that win more. No settings are needed. See [`docs/auto-improve.md`](docs/auto-improve.md).
- Closing the terminal stops the app and the engine. Logs are in `.runtime/logs/`.
- Forge is GPL-3.0 and runs as a separate local program; see
  [`bridges/forge-bridge/README.md`](bridges/forge-bridge/README.md).

## Launcher notes

There is a single launcher file: `Start Enduring Tenacity.cmd`. Running
`scripts\Start-DeckBuilder.ps1` directly before setup has finished also
hands off to setup automatically. Once running, the terminal menu offers
**O** (open app), **S** (stop), **R** (start/restart), **L** (logs) and
**Q** (quit). The address stays **http://localhost:5173**, so your browser
data is kept.

Launcher checks (Windows): `node --test tests/launcher.test.mjs` and
`powershell.exe -NoProfile -ExecutionPolicy Bypass -File tests/launcher-gui.ps1`.
Despite its historical filename, the acceptance script drives the real terminal
menu through redirected stdin/stdout on an unused local port without opening a browser.

## Reference-anchored deck building

A deck is built and judged against proven lists of the same archetype, not by a modelled score.

1. Save two or more current real lists of the archetype as Arena text files.
2. `npm run consensus-build -- --ref a.txt --ref b.txt --lock "4 Card Name" --cards-jsonl oracle_cards.jsonl --out candidate.txt` builds a starting list from the cards those lists agree on.
3. `npm run championship -- --anchor a.txt --anchor b.txt --deck candidate.txt --mode bo1 --cache runs.jsonl` plays every list against the same field on the same seeds and reports each candidate's gap to the best reference with a 95% interval.

The engine's absolute win rate carries its pilot bias, so only the gap to a reference list is used to accept or reject a candidate.

## Build and verify

Use a supported Node.js LTS release (22.x or 24.x) and npm.

    npm ci --ignore-scripts
    npm test -- --maxWorkers=2
    npm run lint
    npm run typecheck
    npm run build
    node --test tests/deployment.test.mjs

The final command requires a completed build. No CI workflow is currently
included; these commands must pass before release.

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
