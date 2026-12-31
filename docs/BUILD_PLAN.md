# Enduring-Tenacity-Forge Build Plan

Status: **Phase 0 in progress** · Last updated: 2026-11-28

This plan turns the architecture study in
[`docs/architecture/xmage-forge-comparison.md`](architecture/xmage-forge-comparison.md)
into deliverable work. The goal: give the deck builder **real game-outcome
evidence** for decks nobody has played yet. It does that by running optional,
local rules engines (Forge first, XMage second). The production build stays a
static PWA with no server.

> Repository convention note: the upstream README says new plans go in the
> ignored `/.hermes/plans/` folder. This plan is the project's main roadmap,
> so it is tracked under `docs/`. Working notes and one-off drivers still
> belong in `/.hermes/`.

---

## 1. Guiding principles (non-negotiable)

1. **Static production stays static.** `dist/` must keep working on any HTTPS
   static host with every engine feature turned off. Engines are opt-in, local,
   and found at runtime, the same way the existing AI providers work.
2. **Honest evidence.** There are three evidence tracks, and they are never
   blended:
   - **Live market**: Untapped.gg win rates (existing).
   - **Simulated**: AI-vs-AI games in a named engine, with a named AI profile,
     seed, game count, and a 95% interval.
   - **Heuristic**: existing scenario robustness and scoring.

   A simulated number is **withheld** if any card in either deck is missing
   from the engine. It is **flagged** as low confidence if too many cards are
   ones the engine's AI is known to play poorly.
3. **Sidecars are untrusted input.** Every response is validated against
   bounded schemas before it touches state. Loopback only, a token on every
   request, and no Java serialization over the wire to the browser.
4. **Reproducible.** Every run is keyed by deck hash, opponent hash, engine,
   engine version, AI profile, seed, and game count. The same key means the
   result comes from cache.
5. **License hygiene.** The app is GPL-3.0. Forge is GPL-3.0 and XMage is MIT,
   so both are compatible. Bridge source code stays public. Engine resources
   are never bundled into `dist/`.

---

## 2. Target architecture

```
React UI ─▶ Zustand store ─▶ engineWorker (job queue, progress, cancel)
                                   │
                         SimulationEngine port  (src/lib/engine/types.ts)
                     ┌─────────────┼──────────────────┐
              (none: default) ForgeSidecar         XMageOracle
                                   │ HTTP JSON v1      │ HTTP JSON v1
                            forge-bridge (JVM)   xmage-bridge (JVM)
                                   │
                    Dexie table: simulationRuns  ─▶ Evidence panel
```

The wire contract between the app and any bridge is
[`docs/engine-protocol.md`](engine-protocol.md) (**protocol v1**).

---

## 3. Phases and work items

Each work item has an ID, a deliverable, and acceptance criteria. A phase is
done only when every item in it meets its criteria and the global quality gate
in section 5 passes.

### Phase 0: Contracts and pure TypeScript foundations *(code complete, in review)*

No Java needed. Low risk, fully unit-tested.

| ID | Deliverable | Acceptance criteria |
|---|---|---|
| P0-1 | `src/lib/engine/types.ts`: `SimulationEngine` port, `MatchupRequest`, `SimulationRun`, `EngineSupport`, `EngineCapabilities`, `EngineSettings` | Types compile under `strict`. No runtime dependencies. |
| P0-2 | `src/lib/engine/identity.ts`: Scryfall → Forge / XMage card crosswalk | Handles split (`Fire // Ice`), DFC/MDFC/transform (front face), adventure, Alchemy `A-` names, diacritics, apostrophes. Includes Forge script-filename prediction and set-code override tables. Covered by fixture tests. |
| P0-3 | `src/lib/engine/dck.ts`: `exportForgeDck`, `exportXMageDck`, plus minimal parsers for round-trip tests | Forge format `[metadata]/[Main]/[Sideboard]`, `N Name|SET`. XMage format `N [SET:NUM] Name` / `SB: N [SET:NUM] Name`, matching XMage's `DckDeckImporter` regex. Round-trip tests pass. |
| P0-4 | `src/lib/engine/stats.ts`: Wilson interval, games-for-margin | Matches reference values. Edge cases (0 games, all wins, all losses) are well-defined. |
| P0-5 | `src/lib/engine/evidence.ts`: stable deck hash, run cache key, evidence gating | Hash ignores entry order and is case-stable. Gating withholds the win rate when cards are unsupported and flags low confidence past a threshold. |
| P0-6 | `src/lib/engine/protocol.ts`: bounded runtime validators for every v1 response | Rejects wrong types, oversized arrays and strings, unknown status values, and negative counts. Includes fuzz-style tests. |
| P0-7 | `src/lib/engine/sidecarClient.ts`: `SidecarEngine` (HTTP v1 client) | Refuses non-loopback URLs. Sends the bearer token. Has timeouts and `AbortSignal` cancel (which sends `DELETE` to the job). Polls with backoff. All tests use mocked `fetch`. |
| P0-8 | `src/lib/engine/factory.ts`: `makeEngine(settings)` | Returns `null` for `"none"` (the default), and an engine instance for `forge` and `xmage`. Mirrors `src/lib/ai/factory.ts`. |
| P0-9 | `docs/engine-protocol.md`: protocol v1 specification | Endpoints, JSON shapes, limits, error model, and security rules are fully specified, so a bridge can be built without reading TypeScript. |

Status: P0-1 to P0-9 implemented on branch `phase0/engine-foundations` with
47 unit tests in `src/lib/engine/__tests__/`. Additions beyond the table:
`src/lib/engine/forgeEditions.ts` plus `npm run engine:forge-editions -- <forge
checkout>`, which regenerates the Forge edition override table from Forge's
own edition files.

Findings recorded while building Phase 0:

- Forge (688 editions at `4f2d737`): 9 Scryfall codes need an override
  (`con→CFX`, `h09→PDS`, `mps→MPS_KLD`, `nem→NMS`, `p02→PO2`, `pdrc→DRC94`,
  `pvan→VAN`, `ugin→UGF`, `v09→FVE`). `med` is ambiguous (three Mythic
  Edition sets), and 6 editions have no `ScryfallCode`. When one Forge edition's
  `Code` equals the Scryfall code it wins (`plst→PLST`, not `MB1`).
- Forge Alchemy cards live at `cardsfolder/rebalanced/a-<slug>.txt`.
- XMage set codes matched Scryfall for all 595 sets whose names matched, so no
  override table is needed.
- `tests/deployment.test.mjs` (inherited) forbade `docs/` and new scripts. It
  now allows `docs/` and `scripts/buildForgeEditionMap.ts`; every other check
  is unchanged.

**Exit:** all Phase 0 code merged. The existing test suite, lint, typecheck,
and build pass. No UI change and no behavior change for users.

### Phase 1: `forge-bridge` sidecar (highest value)

> **Decision (2026-11-28):** Forge runs locally beside the app as a bundled,
> pinned release (Forge 2.0.16 on a bundled Temurin 17 JRE). One file,
> `Start Enduring Tenacity.cmd`, downloads, verifies (SHA-256), installs and launches
> everything. The bridge is a small Java program compiled against the released
> Forge jar, not a Maven build of Forge source. Running Forge inside the browser
> (CheerpJ/TeaVM) is deferred; see the progress log. The original P1-1 and P1-7
> criteria below are superseded by this decision: setup now downloads with the
> user's consent given by running the setup file, and the token is passed through
> `GET /v1/session` from a loopback-only, Origin-checked endpoint.

Lives in `bridges/forge-bridge/` (Maven, Java 17). It depends on Forge's
`forge-core`, `forge-game`, and `forge-ai`, pinned to a known Forge commit.

| ID | Deliverable | Acceptance criteria |
|---|---|---|
| P1-1 | Build scaffold: Maven module that resolves Forge modules from a pinned source checkout (`scripts/fetch-forge.*`) | `mvn -q package` produces one runnable JAR. Forge commit recorded in `/v1/capabilities`. |
| P1-2 | Warm engine host: load the card DB once, keep the JVM alive | A second matchup request skips card-DB load (verified by timing log). |
| P1-3 | `/v1/capabilities`, `/v1/decks/check` | Unknown cards reported per card. `AI:RemoveDeck` reported as `aiPlayable:"poor"`. |
| P1-4 | `/v1/matchups` job runner, following `SimulateMatch` (seeded RNG, `GameRules.setSimTimeout`, AI profile) | Same seed gives the same result counts across runs (determinism test). Timeouts counted separately. |
| P1-5 | Bounded parallelism (`min(cores-1, configured)`), cancel, progress | Cancel stops new games within one game's duration. Progress is monotonic. |
| P1-6 | Security: bind `127.0.0.1` only, random token per launch, CORS allowlist `http://localhost:5173`, JSON only, request size limits | Contract tests: wrong token → 401, foreign Origin → 403, oversized body → 413. |
| P1-7 | Launcher integration: optional **E (engine)** item in `Start-DeckBuilder.ps1` | Detects Java 17+. Never downloads without explicit consent. Stops only the process it started. Token handed to the app through a one-time local URL fragment. |
| P1-8 | Bridge contract test suite shared with the TS client (`tests/engine-contract/`) | The TS client passes against a real bridge in CI when Java is available. Skipped with a visible notice otherwise. |

**Exit:** a user on Windows with Java 17 can press **E**, and the app can run
100 games of deck A vs. deck B and get a validated `SimulationRun` back.

### Phase 2: Evidence model, worker, and UI

| ID | Deliverable | Acceptance criteria |
|---|---|---|
| P2-1 | Dexie schema bump: `simulationRuns` table keyed by run cache key | Migration test from the current schema. No data loss. |
| P2-2 | `src/workers/engineWorker.ts`: typed protocol like `generatorWorker.ts` (`start`, `progress`, `result`, `error`, `cancel`) | Protocol tests cover all message types. |
| P2-3 | Settings panel: engine selection, URL, token, connection test | The default stays "None". Connection test shows engine version and AI profiles. |
| P2-4 | Evidence panel: three side-by-side tracks with labels, the interval, and coverage warnings | Withheld and low-confidence states are visible. Snapshot and accessibility tests. |
| P2-5 | Matchup lab: run the current deck against snapshot meta archetypes | Opponent lists come from `src/data/meta/standard-snapshot.json`. Each archetype's result is cached separately. |

### Phase 3: Script-derived card facts (build time)

| ID | Deliverable | Acceptance criteria |
|---|---|---|
| P3-1 | `scripts/importForgeScripts.ts`: parse a local Forge `cardsfolder` | Extracts `ApiType`s, trigger modes, statics, keywords, `DeckHas`/`DeckNeeds`, `AI:RemoveDeck`. Emits a size-bounded `forge-facts.json` keyed by oracle id. |
| P3-2 | Feed facts into `deriveSecondaryTags` / the synergy graph behind a flag | Golden-corpus snapshot diffs are reviewed and approved. No regressions in generator tests. |

### Phase 4: `xmage-bridge` rules oracle

| ID | Deliverable | Acceptance criteria |
|---|---|---|
| P4-1 | Headless line verifier built on `Mage.Tests` (`CardTestPlayerBase`) | `/v1/lines/verify` takes a board plus actions and returns pass/fail plus the final state summary. |
| P4-2 | Wire combo-chain detector output to the verifier (opt-in) | Detected combos show a "rules-verified (XMage)" badge only when the check passes. |
| P4-3 | (Stretch) live-session relay through `SessionImpl` | Converts `GameView` snapshots to JSON diffs and enforces bridge-side auth. |

### Phase 5: Calibration loop (offline)

| ID | Deliverable | Acceptance criteria |
|---|---|---|
| P5-1 | `/.hermes/` driver runs Forge batches across the snapshot meta | Output: matchup matrix with intervals. |
| P5-2 | Fit `scoringConfig` scalars (`scenarioRobustnessScalar`, `scenarioConsistencyMultiplier`, role weights) to simulated outcomes | Only the resulting config plus a regression fixture are committed. Rank correlation is reported before and after. |

---

## 4. Dependencies and order

```
P0 (all) ──▶ P1 ──▶ P2 ──▶ P5
   │                 ▲
   └──▶ P3 ──────────┘ (independent of Java; can run in parallel with P1)
P1-6 security  ──▶ P1-7 launcher  (must not ship launcher without P1-6)
P4 depends only on P0 (protocol) and can follow P2.
```

---

## 5. Global quality gate (every merge)

```
npm ci --ignore-scripts
npm test -- --maxWorkers=2
npm run lint
npm run typecheck
npm run build
node --test tests/deployment.test.mjs
```

Plus, from Phase 1 on: `mvn -q verify` in each bridge, and the engine-contract
suite when Java is available.

Known environment note: on 2-core machines,
`src/__tests__/smoke.test.ts` and `src/lib/generator/__tests__/lockedSpine.test.ts`
can hit their timeouts when the full suite runs in parallel. They pass when run
alone. Item **QA-1** (below) tracks this.

---

## 6. Risks

| Risk | Mitigation |
|---|---|
| Simulated win rates mistaken for ladder win rates | Separate track, labels, engine and profile shown, no blending into `competitivePower` |
| AI skill bias by archetype | `aiPlayable` reporting, archetype-matched AI profiles, intervals |
| Engine coverage lags new sets | `/v1/decks/check` before every run. Withhold results when cards are missing. |
| Java serialization attack surface | Bridges speak JSON only on loopback with a token. Engine network ports are never exposed. |
| Long jobs block the UI | Dedicated worker, progress, cancel, cache |
| Engine version drift | Version in the cache key. Invalidate on upgrade. |
| Forge internals change | Pin the Forge commit. The contract suite catches breakage. |

---

## 7. Backlog / housekeeping

- **QA-1**: Make the two load-sensitive tests robust on 2-core machines
  (raise their per-test timeout or reduce fixture size). Verify the
  `npm test -- --maxWorkers=2` gate is green on a 2-core runner.
- **CI-1**: Add a GitHub Actions workflow running the global quality gate on
  Node 22 and 24.
- **ID-1**: The meta-snapshot CDN URL in `src/lib/meta/snapshot.ts` and the
  user agent in `scripts/refreshMetaSnapshot.ts` still point at the public
  upstream Intimidation-Tactics repo. This is intentional for now: this
  repository is private, so jsDelivr cannot serve it. Revisit if this repo
  becomes public.
- **ID-2**: The launcher's legacy-copy detection (`Intimidation-Tactics-main`
  paths) is kept for users migrating from the upstream ZIP.

---

## 8. Progress log

| Date | Change |
|---|---|
| 2026-11-28 | Repository created from Intimidation-Tactics@6a07231. Baseline gate verified (1,024 tests; 2 load-sensitive timeouts pass when run alone). Plan and protocol v1 drafted. Phase 0 started. |
| 2026-11-28 | Phase 0 implemented: engine port, identity crosswalk (split, adventure, DFC, Alchemy, diacritics, set codes), Forge/XMage `.dck` writers, Wilson stats, evidence gating, protocol v1 validators, loopback `SidecarEngine`, factory, Forge edition-map generator. Gate: typecheck, lint, build and deployment test pass. Full suite 1,071 tests (incl. 47 new); the same 2 load-sensitive timeouts pass alone. |
| 2026-11-28 | Engine decision: bundle Forge locally, defer in-browser engines. Added `bridges/forge-bridge` (HTTP bridge on 127.0.0.1:17280 with Host/Origin checks, token, body limit, job queue, cancel; `GET /v1/session` for token hand-off; tar.bz2 extractor). Added `Setup and Play.cmd` plus `scripts/Setup-EnduringTenacity.ps1` (pinned Node 24, Temurin 17 JRE, Forge 2.0.16; idempotent; engine stops with the app). Added a 15-archetype Standard gauntlet (`npm run refresh-gauntlet`, MTGGoldfish), `gauntlet.ts` (meta-weighted summary) and the Playtest > Simulate panel. Verified end to end on a fresh copy: setup, card load ~12 s, all 250 gauntlet cards supported, generated deck vs. 2 archetypes x 4 games in about 4 minutes (real decks: ~15-40 s per game under Forge's 5 s per-decision AI limit). |
