# XMage vs. Forge: Architecture, Rules Enforcement, and AI, and How Intimidation-Tactics Can Use Them

> Imported from the original study. Paths under "Intimidation-Tactics" refer to the upstream project this repository was seeded from (commit `6a07231`); the same files exist here unchanged unless noted in `docs/BUILD_PLAN.md`.

**Scope.** This report compares two open-source Magic: The Gathering rules engines, [XMage (magefree/mage)](https://github.com/magefree/mage) and [Forge (Card-Forge/forge)](https://github.com/Card-Forge/forge). It then explains how [Intimidation-Tactics](https://github.com/Celeannora/Intimidation-Tactics), a browser-only MTG deck builder, can use XMage's client-server networking and Forge's rules-scripting modularity. It covers architectural bottlenecks, data models, and refactoring strategies.

**Revisions analyzed (source read directly, not summarized from docs):**

| Repository | Commit | Date |
|---|---|---|
| magefree/mage | [`900ee9a`](https://github.com/magefree/mage/tree/900ee9ace38d58e9cf15cb9ebc7c51fb7c285d01) | 2026-11-27 |
| Card-Forge/forge | [`4f2d737`](https://github.com/Card-Forge/forge/tree/4f2d737) | 2026-11-28 |
| Celeannora/Intimidation-Tactics | [`6a07231`](https://github.com/Celeannora/Intimidation-Tactics/tree/6a07231) | latest `main` |

Line counts and file counts in this report come from those checkouts. Anything I could not confirm in source is marked **(unverified)**.

---

## 1. Executive summary

- **Intimidation-Tactics (IT) has no rules engine, by design.** Its simulation layer is an explainable heuristic. The [scenarioTypes.ts header](https://github.com/Celeannora/Intimidation-Tactics/blob/6a07231/src/lib/simulation/scenarioTypes.ts) says it describes "coarse, deterministic game-plan signals rather than attempting to model complete Magic rules or board state". The [liveWinRate.ts](https://github.com/Celeannora/Intimidation-Tactics/blob/6a07231/src/lib/meta/liveWinRate.ts) docstring names the main limit directly: "no data source has a win rate for a deck nobody has played." A real engine running AI-vs-AI games is the only way to get outcome evidence for a brand-new deck.
- **Forge is the better first integration target.** It has a working headless `sim` CLI ([SimulateMatch.java](https://github.com/Card-Forge/forge/blob/4f2d737/forge-gui-desktop/src/main/java/forge/view/SimulateMatch.java)) that takes deck files, a game count (`-n`), a seed (`-s`), AI profiles (`-a`), and a per-game timeout (`-c`). Its cards are plain-text scripts, so checking whether a card is supported is a file lookup, not a compile. Its license (GPL-3.0) matches IT's.
- **XMage is the better choice when rules correctness matters most, and for networked play.** It is a true dedicated server with rooms, tables, tournaments, ratings, and watchers. Its `CardTestPlayerBase` test API is a precise rules oracle for scripted lines. Its networking, however, is a Java-only RPC stack ([JBoss Remoting 2.5.4.SP5 over bisocket, with Java serialization](https://github.com/magefree/mage/blob/900ee9ace38d58e9cf15cb9ebc7c51fb7c285d01/Mage.Common/pom.xml)) that a browser cannot reach without a Java bridge.
- **Recommended path:** add a pluggable `SimulationEngine` port to IT that mirrors its existing AI-provider factory pattern. Ship a Forge sidecar adapter first, add an XMage rules-oracle adapter second, and keep the static PWA deploy unchanged. Store engine results as a new, clearly labeled evidence track ("simulated AI-vs-AI"). It must never merge into the live market win-rate track.

---

## 2. Intimidation-Tactics today (the integration target)

| Aspect | Current state | Evidence |
|---|---|---|
| Runtime | React 18 + TypeScript + Vite PWA. Zustand state, Dexie/IndexedDB storage. No backend. | [README](https://github.com/Celeannora/Intimidation-Tactics/blob/6a07231/README.md), [package.json](https://github.com/Celeannora/Intimidation-Tactics/blob/6a07231/package.json) |
| Card model | `CardRecord`, a flattened Scryfall card keyed by Scryfall `id` and `oracleId`, with `setCode` and `collectorNumber` | [types.ts](https://github.com/Celeannora/Intimidation-Tactics/blob/6a07231/src/lib/types.ts) |
| "Simulation" | Role-based coverage of scripted opponent turns, plus a "one land drop per turn" mana clock | [scenarioSimulator.ts](https://github.com/Celeannora/Intimidation-Tactics/blob/6a07231/src/lib/simulation/scenarioSimulator.ts) |
| Goldfish | Monte Carlo opening-hand and on-curve tester using a seeded Mulberry32 PRNG | [handSimulator.ts](https://github.com/Celeannora/Intimidation-Tactics/blob/6a07231/src/lib/handSimulator.ts) |
| Competitive signal | Untapped.gg archetype win rates. Decks that match no archetype get no number, on purpose. | [liveWinRate.ts](https://github.com/Celeannora/Intimidation-Tactics/blob/6a07231/src/lib/meta/liveWinRate.ts) |
| Pluggable backends | AI providers (OpenAI, Ollama, llama.cpp) behind `provider.ts` / `factory.ts` | [src/lib/ai/](https://github.com/Celeannora/Intimidation-Tactics/tree/6a07231/src/lib/ai) |
| Off-main-thread work | Typed request/response protocol for the generator worker | [generatorWorker.ts](https://github.com/Celeannora/Intimidation-Tactics/blob/6a07231/src/workers/generatorWorker.ts) |
| Exports | MTGO, Arena, JSON, CSV, share link. No Forge `.dck` or XMage `.dck` export. | [deckExporter.ts](https://github.com/Celeannora/Intimidation-Tactics/blob/6a07231/src/lib/deckExporter.ts) |
| Local launcher | Windows PowerShell launcher that starts and stops a local server on `localhost:5173` | [scripts/](https://github.com/Celeannora/Intimidation-Tactics/tree/6a07231/scripts) |
| License | GPL-3.0 | [LICENSE](https://github.com/Celeannora/Intimidation-Tactics/blob/6a07231/LICENSE) |

Three properties shape every recommendation below.

1. **IT is strictly static.** The README says "Production needs no Node or Python server." Any engine therefore has to be optional and run locally, the same way the AI providers are optional.
2. **The honesty rule.** IT already refuses to make up a competitive number. Engine results must keep that rule: they show how a deck did against a specific AI at a specific seed, not how it does on the ladder.
3. **IT already has the right seams.** The provider factory, the typed worker protocol, the seeded PRNG, and the `scenarioRobustnessScalar` in [scoringConfig.ts](https://github.com/Celeannora/Intimidation-Tactics/blob/6a07231/src/lib/config/scoringConfig.ts) are natural places to attach an engine.

---

## 3. Architecture comparison

### 3.1 Module topology

| Concern | XMage | Forge |
|---|---|---|
| Language / target | Java, `java.release` **8** ([pom.xml](https://github.com/magefree/mage/blob/900ee9ace38d58e9cf15cb9ebc7c51fb7c285d01/pom.xml)) | Java, `maven.compiler.release` **17** ([pom.xml](https://github.com/Card-Forge/forge/blob/4f2d737/pom.xml)) |
| Rules core | `Mage/` (framework: abilities, effects, game, players, filters, targets, watchers) | `forge-game/` (game, ability, trigger, replacement, staticability, zone, phase) |
| Static card data | `Mage.Sets/`, with one Java class per card (32,854 files under `Mage.Sets/src/mage/cards`) | `forge-gui/res/cardsfolder/`, with one text script per card (34,485 files), plus `forge-core` (`CardRules`, `PaperCard`, `CardDb`, editions) |
| AI | Server plugins: `Mage.Player.AI` (base heuristics), `Mage.Player.AI.MAD` (minimax), `Mage.Player.AIMCTS` (MCTS), `Mage.Player.AI.DraftBot` | `forge-ai/` (heuristic `AiController`, one `SpellAbilityAi` per API, plus `simulation/` with Flat Monte Carlo and combo planners) |
| Networking | `Mage.Common/remote` + `Mage.Server` (dedicated server, JBoss Remoting) | `forge-gui/.../gamemodes/net` (host-as-server, Netty) |
| Game variants | Pluggable JARs declared in [config.xml](https://github.com/magefree/mage/blob/900ee9ace38d58e9cf15cb9ebc7c51fb7c285d01/Mage.Server/release/config/config.xml) `<gameTypes>` / `<playerTypes>` | `GameType` enum plus `GameRules` |
| Headless use | `Mage.Tests` harness (`CardTestPlayerBase`, 2,326 test files) | `forge sim` CLI ([SimulateMatch.java](https://github.com/Card-Forge/forge/blob/4f2d737/forge-gui-desktop/src/main/java/forge/view/SimulateMatch.java)), plus headless network test harnesses |
| License | MIT ([LICENSE.txt](https://github.com/magefree/mage/blob/900ee9ace38d58e9cf15cb9ebc7c51fb7c285d01/LICENSE.txt)) | GPL-3.0 ([LICENSE](https://github.com/Card-Forge/forge/blob/4f2d737/LICENSE)) |

```mermaid
flowchart LR
  subgraph XMage
    XC[Swing Client] -- JBoss Remoting / bisocket / Java serialization --> XS[Mage.Server]
    XS --> GC[GameController<br/>one game thread per game]
    GC --> XG[Mage GameImpl + GameState]
    XG --> XSets[Mage.Sets: 1 Java class per card]
    GC --> XAI[AI plugins: MAD minimax / MCTS]
  end
  subgraph Forge
    FH[Host client: embedded server] -- Netty / Java serialization + allowlist / DeltaPacket --> FC[Remote clients]
    FH --> FG[forge-game Game + GameAction]
    FG --> FS[cardsfolder: text scripts -> AbilityFactory -> ApiType -> Effect]
    FG --> FAI[forge-ai: heuristic per ApiType + Flat MC]
  end
```

### 3.2 Process and threading model

**XMage** runs as a long-lived server process. [ThreadExecutorImpl](https://github.com/magefree/mage/blob/900ee9ace38d58e9cf15cb9ebc7c51fb7c285d01/Mage.Server/src/main/java/mage/server/util/ThreadExecutorImpl.java) separates a `callExecutor` (short tasks), a `gameExecutor` ("game threads to run long tasks, one per game"), a `tourneyExecutor`, and scheduled executors for timeouts and server health. The release config caps `maxGameThreads="10"` and `maxAiOpponents="15"`, and sets `leasePeriod="5000"` for connection-failure detection ([config.xml](https://github.com/magefree/mage/blob/900ee9ace38d58e9cf15cb9ebc7c51fb7c285d01/Mage.Server/release/config/config.xml)). A game thread blocks while it waits for player input. Human input arrives on remoting threads and is handed to the game thread.

**Forge** is a desktop or mobile application. In multiplayer, one participant hosts. [HostingServer / FServerManager](https://github.com/Card-Forge/forge/tree/4f2d737/forge-gui/src/main/java/forge/gamemodes/net/server) embed a Netty server inside the host's client. Remote GUIs are proxied through `RemoteClientGuiGame` / `IToClient`. The game loop is single-threaded per match. In `sim` mode no GUI is involved, and [`GameRules.simTimeout`](https://github.com/Card-Forge/forge/blob/4f2d737/forge-game/src/main/java/forge/game/GameRules.java) defaults to 120 seconds per game.

---

## 4. Rules enforcement

### 4.1 How a card becomes behavior

The same two cards in each engine:

**Lightning Bolt**

```java
// XMage — Mage.Sets/src/mage/cards/l/LightningBolt.java
public LightningBolt(UUID ownerId, CardSetInfo setInfo) {
    super(ownerId, setInfo, new CardType[]{CardType.INSTANT}, "{R}");
    this.getSpellAbility().addTarget(new TargetAnyTarget());
    this.getSpellAbility().addEffect(new DamageTargetEffect(3));
}
```

```text
# Forge — forge-gui/res/cardsfolder/l/lightning_bolt.txt
Name:Lightning Bolt
ManaCost:R
Types:Instant
A:SP$ DealDamage | ValidTgts$ Any | NumDmg$ 3 | SpellDescription$ CARDNAME deals 3 damage to any target.
```

**Smothering Tithe** (a trigger plus an "unless pays" choice)

- XMage ([SmotheringTithe.java](https://github.com/magefree/mage/blob/900ee9ace38d58e9cf15cb9ebc7c51fb7c285d01/Mage.Sets/src/mage/cards/s/SmotheringTithe.java)) needs a bespoke `SmotheringTitheEffect extends OneShotEffect` that calls `player.chooseUse(Outcome.Detriment, ...)` and `cost.pay(...)` directly.
- Forge ([smothering_tithe.txt](https://github.com/Card-Forge/forge/blob/4f2d737/forge-gui/res/cardsfolder/s/smothering_tithe.txt)) composes it from parameters: `T:Mode$ Drawn | ValidCard$ Card.OppOwn ... Execute$ TrigToken` and `SVar:TrigToken:DB$ Token | UnlessCost$ 2 | UnlessPayer$ TriggeredCardController | TokenScript$ c_a_treasure_sac`. It also declares `DeckHas:Ability$Token`, a deckbuilding hint that IT could read directly.

| Dimension | XMage (code-as-card) | Forge (script-as-card) |
|---|---|---|
| Primitive vocabulary | Large library of reusable `Effect`, `Ability`, `Cost`, `Filter`, `Target`, `Condition`, `DynamicValue` classes. Anything unusual is written as a one-off Java class. | 209 `ApiType` entries, each bound to an effect class ([ApiType.java](https://github.com/Card-Forge/forge/blob/4f2d737/forge-game/src/main/java/forge/game/ability/ApiType.java)). Record kinds are `AB` / `SP` / `DB` / `ST` ([AbilityFactory.java](https://github.com/Card-Forge/forge/blob/4f2d737/forge-game/src/main/java/forge/game/ability/AbilityFactory.java)), plus `T:` triggers, `R:` replacements, `S:` statics, `K:` keywords, and `SVar`s. |
| Type safety | Checked at compile time | Checked at parse and run time. A wrong `$` key fails when the card is loaded or played. |
| Adding a card | Java class, recompile, rebuild the card DB | Drop in a text file. No compile. |
| Machine readability (for IT) | Low. You need reflection or a Java bridge to ask "what does this card do". | High. Key-value lines are easy to parse in TypeScript. |
| Oracle verification | `Mage.Verify` compares cards against MTGJSON | `Oracle:` line stored in each script |

### 4.2 Turn structure, priority, and state-based actions

- **XMage.** [GameImpl.playPriority](https://github.com/magefree/mage/blob/900ee9ace38d58e9cf15cb9ebc7c51fb7c285d01/Mage/src/main/java/mage/game/GameImpl.java) (4,425-line class) loops `applyEffects()` → `checkStateAndTriggered()` → player priority. It takes `bookmarkState()` at the start of priority and calls `restoreState(...)` on errors (lines ~1828–1925). Undo, error recovery, and AI simulation all rely on full `GameState` copies (`GameState.java`, 1,717 lines).
- **Forge.** [PhaseHandler](https://github.com/Card-Forge/forge/blob/4f2d737/forge-game/src/main/java/forge/game/phase/PhaseHandler.java) (1,519 lines) drives steps. [GameAction](https://github.com/Card-Forge/forge/blob/4f2d737/forge-game/src/main/java/forge/game/GameAction.java) (2,944 lines) runs state-based actions and zone changes. [MagicStack](https://github.com/Card-Forge/forge/blob/4f2d737/forge-game/src/main/java/forge/game/zone/MagicStack.java) handles the stack. Undo lives in `forge.game.undo`. AI simulation uses a separate deep copier (`GameCopier`, 707 lines) instead of bookmarks.

### 4.3 Continuous effects and layers (CR 613)

- **XMage** encodes layers explicitly. [ContinuousEffects.java](https://github.com/magefree/mage/blob/900ee9ace38d58e9cf15cb9ebc7c51fb7c285d01/Mage/src/main/java/mage/abilities/effects/ContinuousEffects.java) applies `Layer.CopyEffects_1` (with sublayers 1a copy and 1b face-down), then `ControlChangingEffects_2`, `TextChangingEffects_3`, `TypeChangingEffects_4`, `ColorChangingEffects_5`, `AbilityAddingRemovingEffects_6`, and P/T sublayers, with timestamp and dependency grouping (`lastEffectsListOnLayer`). This is the most auditable layer implementation of the two.
- **Forge** expresses continuous effects as `S:Mode$ Continuous | Affected$ ... | AddPower$ ...` statics. [StaticAbilityContinuous](https://github.com/Card-Forge/forge/blob/4f2d737/forge-game/src/main/java/forge/game/staticability/StaticAbilityContinuous.java) (1,147 lines) assigns them to layers by the parameters each effect sets. This is less explicit per card, but card authors never deal with layers directly.

### 4.4 Events, triggers, and replacements

- **XMage**: a single `GameEvent.EventType` enum with well over 100 values, plus `fireEvent` / `replaceEvent` paths in `GameImpl`. `Watcher`s track history such as "cards drawn this turn".
- **Forge**: separate `TriggerHandler` (621 lines) and `ReplacementHandler` (996 lines). Trigger and replacement modes are named in the scripts (`Mode$ Drawn`, `Event$ DamageDone`).

**What this means for IT.** For "is this line legal and does it do what I think", XMage's explicit layers and strict test harness make it the better oracle. For "what are cards like this one", Forge's declarative scripts make it the better source.

---

## 5. AI implementations

### 5.1 XMage

| Player type | Algorithm | Key limits (from source) |
|---|---|---|
| `ComputerPlayer` ([Mage.Player.AI](https://github.com/magefree/mage/blob/900ee9ace38d58e9cf15cb9ebc7c51fb7c285d01/Mage.Server.Plugins/Mage.Player.AI/src/mage/player/ai/ComputerPlayer.java)) | Rule-based target, attack, and block choice | Base for the others |
| `ComputerPlayer6/7` "MAD" ([ComputerPlayer6.java](https://github.com/magefree/mage/blob/900ee9ace38d58e9cf15cb9ebc7c51fb7c285d01/Mage.Server.Plugins/Mage.Player.AI.MAD/src/mage/player/ai/ComputerPlayer6.java)) | Minimax with alpha-beta (`minimaxAB`, `addActions`) over simulated game copies. Leaves scored by `GameStateEvaluator2`. | `MAX_SIMULATED_NODES_PER_CALC = 5000`; `maxDepth = skill` (or 4); `maxThinkTimeSecs = skill * 3`; one shared static `threadPoolSimulations`. Source TODOs question whether 5,000 nodes is enough. |
| `ComputerPlayerMCTS` ([ComputerPlayerMCTS.java](https://github.com/magefree/mage/blob/900ee9ace38d58e9cf15cb9ebc7c51fb7c285d01/Mage.Server.Plugins/Mage.Player.AIMCTS/src/mage/player/ai/ComputerPlayerMCTS.java)) | Root-parallel MCTS. `poolSize = availableProcessors()` executors, each with its own simulated game, merged afterward. | `maxThinkTime = skill * 2.0`; adaptive `THINK_MIN_RATIO = 40` simulations per node |
| `ComputerDraftPlayer` | Rating-based picks | Draft only |

[GameStateEvaluator2](https://github.com/magefree/mage/blob/900ee9ace38d58e9cf15cb9ebc7c51fb7c285d01/Mage.Server.Plugins/Mage.Player.AI/src/mage/player/ai/score/GameStateEvaluator2.java) is a hand-weighted material and life evaluator (`WIN_GAME_SCORE = 100000000`). Card authors add AI hints through the `Outcome` enum on each effect (for example `Outcome.Benefit` or `Outcome.Detriment` in Smothering Tithe), so search quality depends on how accurately thousands of cards are annotated. The release config exposes only "Computer - mad" (through `ComputerPlayerControllableProxy`) and the draft bot.

### 5.2 Forge

- **Heuristic core.** [AiController](https://github.com/Card-Forge/forge/blob/4f2d737/forge-ai/src/main/java/forge/ai/AiController.java) plus the `ComputerUtil*` helpers, and one `SpellAbilityAi` subclass per `ApiType` mapped in [SpellApiToAi](https://github.com/Card-Forge/forge/blob/4f2d737/forge-ai/src/main/java/forge/ai/SpellApiToAi.java) (159 classes in `forge-ai/ai/ability`). Cards can steer the AI from their scripts (`AILogic$`, `AIPreference` SVars). `AI:RemoveDeck:All|Random` hints in [CardAiHints](https://github.com/Card-Forge/forge/blob/4f2d737/forge-core/src/main/java/forge/card/CardAiHints.java) mark cards the AI plays poorly.
- **Profiles.** `Default`, `Cautious`, `Reckless`, `Experimental`, `Hard`, `Hardest` `.ai` property files. [Default.ai](https://github.com/Card-Forge/forge/blob/4f2d737/forge-gui/res/ai/Default.ai) has about 143 tunables (for example `PLAY_AGGRO`, `MULLIGAN_THRESHOLD`).
- **Flat Monte Carlo layer.** [FlatMonteCarloPicker](https://github.com/Card-Forge/forge/blob/4f2d737/forge-ai/src/main/java/forge/ai/simulation/FlatMonteCarloPicker.java) (3,564 lines) re-ranks the heuristic's top approved plays, plus a "hold mana" option, by playing each one out with the heuristic AI as the rollout policy, then scoring at main phase 2. Budgets in Default.ai: `FLAT_MC_MAX_CANDIDATES=5`, `FLAT_MC_ROLLOUTS_PER_CANDIDATE=4`, `FLAT_MC_DECISION_BUDGET_MS=450`, `FLAT_MC_TURN_BUDGET_MS=2000`.
- **No peeking at hidden cards.** [HiddenInfoShuffler](https://github.com/Card-Forge/forge/blob/4f2d737/forge-ai/src/main/java/forge/ai/simulation/HiddenInfoShuffler.java) re-deals unseen hand and library cards in each copied game, so rollouts do not cheat by seeing the opponent's hand. XMage's simulated games come from game copies, and I did not find an equivalent re-dealing step in the MAD or MCTS code I read **(unverified whether XMage hides opponent information inside its simulations)**.
- **Strategic planners.** `simulation/` also contains deck-plan modules (`ComboPlan` 4,143 lines, `StormSolver`, `AlurenPlan`, `DoomsdayPile`, `RampPlan`, `OpeningHand`, `LoopRunner`, and more), about 30,600 lines in total. These let the AI pilot combo archetypes, which matters if IT wants useful win rates for non-midrange decks.

### 5.3 AI comparison for IT's purpose (deck evaluation)

| Criterion | XMage MAD/MCTS | Forge heuristic + Flat MC |
|---|---|---|
| Speed per game | Slower. Search per decision, full `GameState` copies, think time in seconds scaled by skill. | Faster. Heuristic first, with millisecond MC budgets. |
| Plays combo decks | Generic search, no deck-plan modules | Dedicated planners for many combo shells |
| Fair hidden information | Unverified | Explicit determinization |
| Reproducibility | No CLI seed found | `sim -s <seed>` |
| Tunability | Skill integer | ~143 profile properties plus MC switches |
| Bulk headless runs | Possible only through the test harness or a custom runner | Built-in `sim` mode with `-n`, `-m`, tournaments (`-t`), and deck folders (`-D`) |

For "run N games of deck A vs. deck B and give me a win rate," Forge is the practical choice today.

---

## 6. Networking

### 6.1 XMage client-server

- **Transport.** [Main.java](https://github.com/magefree/mage/blob/900ee9ace38d58e9cf15cb9ebc7c51fb7c285d01/Mage.Server/src/main/java/mage/server/Main.java) builds a `TransporterServer` on a `BisocketServerInvoker` with `serializationtype => jboss` (default port **17171**). The dependencies are `jboss-remoting 2.5.4.SP5`, `jboss-serialization 4.2.2.GA`, and the old `concurrent` library ([Mage.Common/pom.xml](https://github.com/magefree/mage/blob/900ee9ace38d58e9cf15cb9ebc7c51fb7c285d01/Mage.Common/pom.xml)).
- **Client to server.** About 80 RPC methods on [MageServer](https://github.com/magefree/mage/blob/900ee9ace38d58e9cf15cb9ebc7c51fb7c285d01/Mage.Common/src/main/java/mage/interfaces/MageServer.java): auth, rooms, tables, tournaments, drafts, game input (`sendPlayerUUID/String/Boolean/Integer/ManaType`, `sendPlayerAction`), replays, and admin. Several are marked `// TODO: miss session`, meaning they take no session ID (for example `chatSendMessage`, `roomGetAllTables`).
- **Server to client.** Asynchronous callbacks typed by [ClientCallbackMethod](https://github.com/magefree/mage/blob/900ee9ace38d58e9cf15cb9ebc7c51fb7c285d01/Mage.Common/src/main/java/mage/interfaces/callback/ClientCallbackMethod.java): `GAME_UPDATE`, `GAME_TARGET`, `GAME_ASK`, `GAME_SELECT`, `GAME_PLAY_MANA`, `GAME_OVER`, and others. They are queued per session (`ClientCallbacksQueue`) and flushed by `User.fireCallback`.
- **State sync.** Every update is a **full per-player `GameView` snapshot**. [GameController.updateGame()](https://github.com/magefree/mage/blob/900ee9ace38d58e9cf15cb9ebc7c51fb7c285d01/Mage.Server/src/main/java/mage/server/game/GameController.java) is `synchronized` and calls `update()` on every player session and watcher. [GameSessionPlayer](https://github.com/magefree/mage/blob/900ee9ace38d58e9cf15cb9ebc7c51fb7c285d01/Mage.Server/src/main/java/mage/server/game/GameSessionPlayer.java) builds `new GameView(game.getState(), game, playerId, null)` and attaches it to every dialog callback. Payloads are gzip-wrapped (`ZippedObjectImpl`). Hidden information is filtered on the server per player, and watchers get a separate view.
- **Server features IT could use.** Priority timers (`PriorityTimer`, 250 ms tick), idle auto-concede (`maxSecondsIdle`), Glicko ratings (`GlickoRatingSystem`), table records, replays, and a pluggable game, player, and tournament registry.

### 6.2 Forge peer-hosted

- **Transport.** Netty `netty-all 4.1.115.Final` ([forge-gui/pom.xml](https://github.com/Card-Forge/forge/blob/4f2d737/forge-gui/pom.xml)) with custom `CompatibleObjectEncoder/Decoder` (Java serialization).
- **Security hardening.** [WireClassFilter](https://github.com/Card-Forge/forge/blob/4f2d737/forge-gui/src/main/java/forge/gamemodes/net/WireClassFilter.java) is an allowlist that rejects classes before they load. Its own comment explains why: "The protocol is Java native serialization, so without one a peer's frame can name any class on the classpath." `WireStreamLimits` caps frame sizes.
- **State sync.** [DeltaPacket](https://github.com/Card-Forge/forge/blob/4f2d737/forge-gui/src/main/java/forge/gamemodes/net/DeltaPacket.java) carries per-`TrackableObject` property deltas (`Map<Integer, Map<TrackableProperty, Object>>`), full maps for new objects, a `sequenceNumber`, and a checksum. `DeltaSyncManager` produces them on the host. This is structurally much lighter than XMage's full snapshots.
- **RPC surface.** [ProtocolMethod](https://github.com/Card-Forge/forge/blob/4f2d737/forge-gui/src/main/java/forge/gamemodes/net/ProtocolMethod.java) mirrors the `IGuiGame` interface (`setGameView`, `showPromptMessage`, `updateButtons`, and so on). In practice this is remote GUI control, not a game-service API.

### 6.3 Networking comparison

| | XMage | Forge |
|---|---|---|
| Topology | Dedicated server with lobby, many games | One player hosts one match |
| Wire format | JBoss serialization over bisocket (Java-only) | Java serialization over Netty, with allowlist |
| State sync | Full `GameView` per update, gzip | Property deltas, sequence number, checksum |
| API shape | Game-service RPC plus typed callbacks | Remote `IGuiGame` method calls |
| Browser reachable | No | No |
| Multi-tenant features | Rooms, tables, tournaments, ratings, replays, admin | Lobby per host |

Neither engine can be called from a browser as it stands. Both need a **JVM-side bridge** that speaks HTTP or WebSocket with JSON to IT.

---

## 7. Data models and the identity crosswalk

### 7.1 Model layers

| Layer | IT | XMage | Forge |
|---|---|---|---|
| Static card | `CardRecord` (Scryfall-flattened) | `CardInfo` rows in an H2 DB via ORMLite ([CardRepository](https://github.com/magefree/mage/blob/900ee9ace38d58e9cf15cb9ebc7c51fb7c285d01/Mage/src/main/java/mage/cards/repository/CardRepository.java)), built by scanning card classes. H2 is pinned to 1.4.197 for compatibility. | `CardRules` / `PaperCard` / `CardEdition` in `forge-core`, parsed from scripts and edition files |
| Card identity | Scryfall `id`, `oracleId` | `setCode` + `cardNumber` (+ name) in [DeckCardInfo](https://github.com/magefree/mage/blob/900ee9ace38d58e9cf15cb9ebc7c51fb7c285d01/Mage/src/main/java/mage/cards/decks/DeckCardInfo.java) | Exact card name, optionally `|SET` |
| Runtime object | n/a | `Card` / `Permanent` / `Spell` keyed by `UUID` | `Card` (8,255 lines) keyed by `int` id, with `CardState` faces |
| Client view | n/a | `GameView`, `CardView`, `PlayerView` (`Serializable`) | `TrackableObject` property bags (`CardView`, `PlayerView`, `GameView`) |
| Deck file | Arena/MTGO text, JSON | `.dck`: `4 [M10:146] Lightning Bolt`, matching `(SB:)?\s*(\d*)\s*\[([^]:]+):([^]:]+)\]\s*(.*)` in [DckDeckImporter](https://github.com/magefree/mage/blob/900ee9ace38d58e9cf15cb9ebc7c51fb7c285d01/Mage/src/main/java/mage/cards/decks/importer/DckDeckImporter.java) | `.dck` with `[metadata]`, `[Main]`, `[Sideboard]` sections and `4 Lightning Bolt|M10` lines |
| AI hints | Role tags (`roles.ts`), secondary tags | `Outcome` enum per effect | `AILogic$`, `AIPreference`, `AI:RemoveDeck`, `DeckHas`/`DeckNeeds` |

### 7.2 Crosswalk design

IT already stores `setCode` and `collectorNumber`, which map **directly** to XMage's `[SET:NUM]`. Forge needs the exact name plus an edition code. Edge cases (DFCs, split and adventure cards, Alchemy "A-" rebalanced cards, promo set codes, Arena-only sets) need a normalization table:

```ts
// src/lib/engine/identity.ts (proposed)
export interface EngineCardRef {
  oracleId: string;               // IT's canonical identity
  forgeName: string;              // e.g. "Fire // Ice", front face for MDFCs per Forge convention
  forgeEdition?: string;          // Forge edition code, may differ from Scryfall set code
  xmageSet?: string;              // XMage set code
  xmageNumber?: string;           // collector number as XMage expects it
}
export interface EngineSupport {
  engine: "forge" | "xmage";
  supported: boolean;
  aiPlayable?: "yes" | "poor" | "unknown";   // Forge AI:RemoveDeck → "poor"
  reason?: string;
}
```

**Coverage is a first-class result.** If any card in a deck is missing from the engine, or flagged "AI plays poorly", the run must report that instead of quietly playing a different deck.

---

## 8. Architectural bottlenecks

### 8.1 XMage

| # | Bottleneck | Evidence | Impact on IT use |
|---|---|---|---|
| X1 | Old, Java-only RPC (JBoss Remoting 2.5.x, JBoss serialization, `concurrent`) | Mage.Common/pom.xml | You need a Java bridge. You cannot talk to the server from TypeScript directly. |
| X2 | Full-snapshot state sync, with `synchronized updateGame()` fanning out to every session | GameController, GameSessionPlayer | Bandwidth and CPU grow with board size times watchers. A bridge that turns snapshots into JSON pays the full cost on every update. |
| X3 | One blocking game thread per game, `maxGameThreads=10` by default | ThreadExecutorImpl, config.xml | Limits parallel AI-vs-AI batches unless reconfigured |
| X4 | AI search copies the full game state per node, 5,000-node cap, think time = skill × 3 s, shared static pool | ComputerPlayer6 | Slow per game. Large batches cost a lot of CPU. |
| X5 | MCTS allocates `availableProcessors()` threads per AI decision | ComputerPlayerMCTS | Several AI games at once oversubscribe the CPU |
| X6 | Timer callback runs on the timer thread (source TODO: "buggy, must run in game thread") | GameController ~L284 | Edge-case races under load |
| X7 | Some RPCs carry no session ID ("TODO: miss session") | MageServer.java | A bridge must enforce its own auth |
| X8 | Java 8 target, H2 1.4.197 pin | pom.xml | Harder to embed in a modern JVM toolchain |
| X9 | One Java class per card (32,854 files) | Mage.Sets | Slow full builds. A card's behavior is not queryable as data. |

### 8.2 Forge

| # | Bottleneck | Evidence | Impact on IT use |
|---|---|---|---|
| F1 | Networking lives in `forge-gui` and is modeled as a remote GUI (`IGuiGame`), not a service | ProtocolMethod, RemoteClientGuiGame | Not reusable as a game-service API. Wrap the engine, not the network layer. |
| F2 | Java serialization on the wire, even with an allowlist | WireClassFilter | Do not expose a Forge host port beyond localhost |
| F3 | `sim` CLI starts the JVM and loads the card database on every run | SimulateMatch | Fixed startup cost per batch. Use a long-lived process. |
| F4 | Single-threaded game loop, `GameCopier` deep copies for MC | GameCopier (707 lines) | Run parallel games in separate threads or processes |
| F5 | Scripts are checked only at run time | AbilityFactory | A broken script surfaces mid-game. Record failures per card. |
| F6 | AI quality varies by card (`AI:RemoveDeck`) and archetype | CardAiHints | Win rates are biased toward what the AI pilots well. They must be labeled and filtered. |
| F7 | `sim` output is meant for people to read **(unverified: no JSON output flag found)** | SimulateMatch | Parsing log text is fragile. Add a structured output mode. |

### 8.3 Intimidation-Tactics

| # | Bottleneck | Impact |
|---|---|---|
| I1 | Static-only deploy, no backend | The engine must be an optional local sidecar |
| I2 | Browser to `localhost` calls need CORS and a token | Same constraint as the existing optional AI providers |
| I3 | `CardRecord` keyed by Scryfall IDs | Needs the crosswalk in section 7.2 |
| I4 | Scenario simulator ignores color and acceleration (documented) | Engine results can calibrate it |
| I5 | Generator runs in a Web Worker with a single request and result | Engine jobs are long (minutes) and need progress, cancel, and resume |

---

## 9. How IT can use each engine

### 9.1 Forge: rules-scripting modularity

1. **Engine-backed deck evaluation (main value).** Export IT decks to Forge `.dck` and run `sim -d A.dck B.dck -n <N> -s <seed> -a <profile> -c <timeout>` against decks built from the bundled [standard-snapshot.json](https://github.com/Celeannora/Intimidation-Tactics/blob/6a07231/src/data/meta/standard-snapshot.json) archetypes. Report wins, losses, draws, timeouts, and a confidence interval. This fills the "deck nobody has played" gap with clearly labeled simulated evidence.
2. **Script-derived card facts.** Parse Forge scripts in a Node build step (`scripts/`) to enrich `CardRecord.secondaryTags`: `ApiType` (DealDamage, Destroy, Counter, Token, Discard, ChangeZone...), trigger modes, `DeckHas`/`DeckNeeds`, and `AI:RemoveDeck`. This is much more precise than regex over oracle text, and it improves [roles.ts](https://github.com/Celeannora/Intimidation-Tactics/blob/6a07231/src/lib/roles.ts) and [comboChainDetector.ts](https://github.com/Celeannora/Intimidation-Tactics/blob/6a07231/src/lib/analysis/comboChainDetector.ts) without running any Java in production.
3. **Tunable opponent personalities.** Map IT's scenario macros (aggro, control, combo) to Forge AI profiles (`Reckless`, `Cautious`, `Default`/`Hard`) so opponents in "matchup lab" runs play like their archetype.
4. **Calibrating the heuristics.** Use batches of engine results offline to fit `scenarioRobustnessScalar`, `scenarioConsistencyMultiplier`, and role weights in `scoringConfig.ts`, then check against the existing golden-corpus tests.

### 9.2 XMage: client-server networking

1. **Rules oracle for specific lines.** Use the `Mage.Tests` API (`addCard`, `castSpell`, `setStopAt`, `execute`, `assertLife`, in [CardTestPlayerAPIImpl](https://github.com/magefree/mage/blob/900ee9ace38d58e9cf15cb9ebc7c51fb7c285d01/Mage.Tests/src/test/java/org/mage/test/serverside/base/impl/CardTestPlayerAPIImpl.java)) behind a small runner. It can confirm that a combo IT detected actually works under full rules, including layers, replacements, and triggers. This is where XMage's explicit layer system pays off.
2. **Networked playtesting through a bridge.** A Java bridge built on `Mage.Common`'s `SessionImpl` logs into a local or community XMage server, creates a table (`roomCreateTable`, `roomJoinTable` with a `DeckCardLists` built from IT's set and collector numbers), and relays `ClientCallbackMethod` events to IT as JSON over a WebSocket. IT would then become a companion screen: live game view, deck tracking, and post-game logging into the existing [bo3.ts](https://github.com/Celeannora/Intimidation-Tactics/blob/6a07231/src/lib/bo3.ts) match records.
3. **Server-side AI matches.** XMage's table system supports AI seats ("Computer - mad"). Fully unattended AI-vs-AI tables through the public API are **(unverified)**: `TableController` branches on `isHuman()` in several places, so this needs testing. A custom runner using the test harness is the safer route.
4. **Tournament infrastructure.** Glicko ratings, Swiss and elimination tournaments, and replays could drive a "gauntlet" mode later on.

---

## 10. Refactoring strategy for Intimidation-Tactics

### 10.1 Target architecture

```mermaid
flowchart TB
  UI[React UI] --> Store[Zustand deckStore]
  Store --> EW[engineWorker.ts<br/>job queue, progress, cancel]
  EW --> Port[SimulationEngine port]
  Port --> H[HeuristicEngine<br/>existing scenarioSimulator]
  Port --> FA[ForgeSidecarEngine]
  Port --> XA[XMageOracleEngine]
  FA -- HTTP/WS JSON 127.0.0.1 + token --> FS[(forge-bridge JVM)]
  XA -- HTTP/WS JSON 127.0.0.1 + token --> XS[(xmage-bridge JVM)]
  EW --> DB[(Dexie: simulationRuns table)]
  DB --> Views[Evidence panel:<br/>Live market / Simulated / Heuristic]
```

### 10.2 Step by step

**Phase 0: Contracts (TypeScript only, no Java)**

- Add `src/lib/engine/types.ts`, modeled on `src/lib/ai/provider.ts`:

```ts
export interface SimulationEngine {
  readonly id: "heuristic" | "forge" | "xmage";
  capabilities(): Promise<EngineCapabilities>;            // version, commit, AI profiles, formats
  checkDeck(deck: EngineDeck): Promise<EngineSupport[]>;  // per-card coverage
  runMatchup(req: MatchupRequest, signal?: AbortSignal,
             onProgress?: (p: MatchupProgress) => void): Promise<SimulationRun>;
}
export interface MatchupRequest {
  deck: EngineDeck; opponent: EngineDeck;
  games: number; seed: number; aiProfile?: string; perGameTimeoutSec?: number;
  bestOf?: 1 | 3;
}
export interface SimulationRun {
  engine: string; engineVersion: string; aiProfile: string; seed: number;
  games: number; wins: number; losses: number; draws: number; timeouts: number;
  winRate: number; ci95: [number, number];
  unsupportedCards: string[]; aiPoorCards: string[];
  startedAt: string; durationMs: number;
}
```

- Add a `factory.ts` that resolves engines from user settings, the same way `src/lib/ai/factory.ts` does. Default to `heuristic` so current behavior is unchanged.
- Add Forge and XMage `.dck` writers to `deckExporter.ts`, plus `identity.ts` (section 7.2), with unit tests against fixtures (DFC, split, Alchemy, basic lands).

**Phase 1: Forge sidecar (highest value)**

- Write a small `forge-bridge` Java module that depends on `forge-game`, `forge-ai`, and `forge-core`. It loads the card database **once**, keeps a warm JVM, and serves:
  - `GET /capabilities`
  - `POST /decks/check` → per-card supported / AI-poor
  - `POST /matchups` → job id; `WS /jobs/{id}` → progress; `DELETE /jobs/{id}` → cancel
- Inside, follow the `SimulateMatch` flow (match setup, `GameRules.setSimTimeout`, seeded RNG), but return structured JSON. This fixes F3 and F7.
- Run games in parallel on a bounded pool of size `min(cores - 1, configured)`, one game per thread (F4).
- Bind to `127.0.0.1` only, require a per-launch random token, and allow CORS only for `http://localhost:5173` (F2, I2).
- Extend `Start-DeckBuilder.ps1` with an optional **E (engine)** menu item. Detect Java 17+, never download anything without explicit consent (same as the current `npm ci` rule), and stop only the process the launcher started.
- Licensing: GPL-3.0 on both sides is compatible. Keep the bridge source public. Don't ship Forge's resources inside `dist/`, since the sidecar sits next to the app, not inside it.

**Phase 2: Evidence model and UI**

- Add a Dexie table `simulationRuns` (new schema version) keyed by `deckHash + opponentId + engine + engineVersion + aiProfile + seed`, so identical runs come from cache.
- Show three evidence tracks side by side. Never blend them:
  1. **Live market**: Untapped.gg (existing Track 2)
  2. **Simulated**: engine, AI profile, N games, 95% CI, coverage warnings
  3. **Heuristic**: existing scenario robustness
- Statistics: show a Wilson 95% interval. For a ±5-point margin near 50%, you need about \( n \approx 1.96^2 \cdot 0.25 / 0.05^2 \approx 385 \) games. A ±10-point margin needs about 96 games. Default to 100 games per matchup and let users go higher.
- Gating: if `unsupportedCards.length > 0`, don't report a win rate. If AI-poor cards exceed a threshold, show a "low confidence: AI misplays N cards" banner.

**Phase 3: Script-derived tags (build time, no runtime Java)**

- Add `scripts/importForgeScripts.ts`. It reads a local Forge checkout, parses `A:`/`T:`/`S:`/`R:`/`K:`/`SVar:` lines, and writes a `forge-facts.json` keyed by `oracleId` through the crosswalk.
- Feed `ApiType` tags into `deriveSecondaryTags` and the synergy graph. Protect the change with the existing golden-corpus snapshot tests.

**Phase 4: XMage oracle and optional live bridge**

- Write an `xmage-bridge` Java module. Start with a **headless line verifier** built on the `Mage.Tests` harness: given a board state and a sequence of actions from IT's combo detector, return pass/fail plus the final state. This avoids X1–X5.
- Later, if needed, add a **live-session relay** that uses `SessionImpl` as a client, converts `ClientCallback` payloads into JSON deltas (diffing consecutive `GameView`s on the bridge side to soften X2), and enforces its own auth (X7).
- License: XMage is MIT, which is compatible with GPL-3.0 when you keep its notice.

**Phase 5: Calibration loop (offline)**

- A script under `/.hermes/` (following the repo's rule for one-off drivers) runs Forge batches across the snapshot meta and fits `scoringConfig` scalars to simulated win rates. Commit only the resulting config and a regression fixture.

### 10.3 Upstream contributions worth proposing

| Project | Proposal | Why |
|---|---|---|
| Forge | `sim --json` structured output, and a persistent "sim server" entry point | Removes F3/F7 for everyone. Small change. |
| Forge | Publish the engine modules as artifacts that work without the GUI | Makes embedding easier (F1) |
| XMage | Headless AI-vs-AI runner and CLI based on the test harness | Bulk evaluation without the GUI. Seeds for reproducible runs. |
| XMage | Add session auth to the "TODO: miss session" endpoints; a delta `GameView` channel | Security and bandwidth (X2, X7) |
| XMage | Long term: replace JBoss Remoting with Netty or WebSocket plus a versioned schema | Fixes X1, but this is a large multi-module change |

---

## 11. Risks and mitigations

| Risk | Mitigation |
|---|---|
| Simulated win rates read as real ladder results | Separate track, explicit label, engine and AI profile shown, never merged into `competitivePower` |
| AI skill bias (aggro does well, complex control and combo do poorly) | Report AI-poor cards. Use Forge's plan modules and harder profiles. Show the confidence interval. |
| Engine card coverage lags new sets | `checkDeck` before every run. Refuse to report a number when cards are missing. |
| Deserialization attack surface from Java serialization | Never expose engine ports. Bridges speak JSON only, on loopback, with a token. |
| Long jobs block the UI | Dedicated `engineWorker`, progress events, cancel through `AbortSignal`, Dexie cache |
| Engine version drift changes results | Store `engineVersion` and commit in each run's key. Invalidate the cache on upgrade. |
| Windows-only launcher | Keep the bridge a plain JAR. Add a POSIX launcher later. |

---

## 12. Bottom line

- **Forge gives IT data and throughput.** Its declarative scripts can feed IT's card-tagging pipeline at build time. Its `sim` mode, wrapped as a warm local sidecar, gives IT the outcome evidence it currently lacks for new decks.
- **XMage gives IT precision and infrastructure.** It has the most explicit rules implementation for verifying specific interactions, and a real multi-user server for networked playtesting. Its Java-only, full-snapshot networking means any IT integration should go through a JSON bridge, not a direct protocol client.
- **IT stays a static PWA.** Add the `SimulationEngine` port, the identity crosswalk, and the `.dck` exporters first. These are pure TypeScript, testable, and zero-risk. Then add engines as optional, local, clearly labeled evidence sources, keeping the project's rule that it never reports confidence it doesn't have.
