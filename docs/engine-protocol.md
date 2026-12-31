# Engine Bridge Protocol, v1

This is the wire contract between the Enduring-Tenacity-Forge web app (the
**client**) and an optional local rules-engine **bridge** (`forge-bridge`,
`xmage-bridge`). The client-side implementation is in `src/lib/engine/`. The
validators in `src/lib/engine/protocol.ts` are the source of truth for the
limits below. If this document and the validators disagree, the validators win
and this document is wrong.

## 1. Transport and security

| Rule | Requirement |
|---|---|
| Bind address | Bridges **must** bind to loopback only (`127.0.0.1` or `::1`). The client refuses any base URL whose host is not `127.0.0.1`, `localhost`, or `[::1]`. |
| Scheme | `http:` on loopback. No TLS required on loopback. |
| Auth | Every request carries `Authorization: Bearer <token>`. The token is random, at least 32 bytes of entropy, and generated per bridge launch. Missing or wrong token → `401`. |
| CORS | Echo `Access-Control-Allow-Origin` only for allowlisted origins (default `http://localhost:5173`). Any other `Origin` → `403`. Preflight must allow `Authorization, Content-Type` and `GET, POST, DELETE`. |
| Encoding | `application/json; charset=utf-8` only. Never Java serialization. |
| Request size | Bodies over **256 KiB** → `413`. |
| Response size | The client discards responses over **16 MiB**. |
| Versioning | Paths are prefixed with `/v1`. Breaking changes require `/v2`. |

## 2. Shared types

```jsonc
// EngineCardRef: how the client names a card to an engine
{
  "oracleId": "string (1..64)",        // client's canonical identity (Scryfall oracle_id)
  "name": "string (1..200)",           // Scryfall full name, e.g. "Fire // Ice"
  "forgeName": "string (1..200)",      // Forge card-db name (split: "A // B"; DFC/adventure: front face)
  "forgeScript": "string (1..200)",    // predicted cardsfolder file, e.g. "f/fire_ice.txt" (hint only)
  "forgeEdition": "string (0..16)",    // Forge edition code, "" when unknown
  "xmageSet": "string (0..16)",        // XMage set code, "" when unknown
  "xmageNumber": "string (0..16)"      // collector number, "" when unknown
}

// EngineDeck
{
  "name": "string (0..200)",
  "main": [ { "quantity": 1..99, "card": EngineCardRef } ],   // 1..250 entries
  "side": [ { "quantity": 1..99, "card": EngineCardRef } ]    // 0..250 entries
}
```

## 3. Endpoints

### `GET /v1/session` (bundled bridges)

The bundled `forge-bridge` started by `Start Enduring Tenacity.cmd` exposes this one
unauthenticated endpoint so the app can pick up the per-launch token without
the user copying it. It is safe because of the rules in section 1: the bridge
answers only on loopback, rejects any `Host` other than
`127.0.0.1:<port>` / `localhost:<port>` (which blocks DNS rebinding), and
rejects any `Origin` that is not allowlisted. A web page on another origin
therefore cannot read the token. Local processes could already read it from
the session file.

```jsonc
200 {
  "protocol": 1,
  "engine": "forge" | "xmage",
  "state": "loading" | "ready" | "failed",   // card database still loading → "loading"
  "message": "string (0..500)",
  "token": "string (16..128, [A-Za-z0-9_-])"
}
```

While `state` is `"loading"`, every authenticated endpoint returns `503 busy`
with `Retry-After`.

### `GET /v1/capabilities`

```jsonc
200 {
  "protocol": 1,
  "engine": "forge" | "xmage",
  "engineVersion": "string (1..64)",
  "engineCommit": "string (0..64)",
  "bridgeVersion": "string (1..64)",
  "aiProfiles": ["string (1..64)"],          // 0..32 entries, e.g. ["Default","Reckless","Cautious"]
  "formats": ["string (1..64)"],             // 0..64 entries
  "features": { "deckCheck": bool, "matchups": bool, "lineVerify": bool,
                "earlyStop": bool,               // optional: honours `earlyStop` on matchups
                "enginePool": bool },            // optional: GET/POST /v1/pool exist
  "limits": { "maxGamesPerJob": 1..100000, "maxConcurrentJobs": 1..64 }
}
```

`maxConcurrentJobs` is the number of engines ready when capabilities were
read. With `enginePool` the client reads the live count from `/v1/pool`
instead, since engines keep loading after the first call.

### `GET /v1/pool`, `POST /v1/pool` (bridges with `enginePool`)

Forge keeps game state in process-wide statics (its random generator among
them), so two games cannot safely share one JVM. The bundled bridge runs each
extra engine as a worker process: the same jar started with `--worker`, bound
to its own loopback port with its own random token, which `/v1/session` never
returns. The main bridge is engine 1 and hands each job to the next free
engine. A worker that exits, or that reports no progress for the per-game time
limit plus 90 seconds, is killed and replaced, and its job is retried once on
another engine.

`POST` takes `{ "engines": 1..max }`; new engines take several seconds each to
load their card database. Both methods return:

```jsonc
200 {
  "engines": 1..max,        // engines asked for
  "ready": 0..max,          // engines accepting jobs
  "starting": 0..max,       // engines still loading
  "max": 1..64,             // the bridge's cap (logical cores, at most 16)
  "recommended": 1..max,    // every core up to 4 cores, one left free above that, within memory
  "cores": int, "memoryMb": int, "perEngineMb": int   // perEngineMb is each worker's -Xmx
}
```

A graphics card does not help: Forge's rules engine and AI are ordinary Java
code on the processor, so speed scales with cores and memory only.

### `POST /v1/decks/check`

Request: `{ "deck": EngineDeck }`

```jsonc
200 {
  "cards": [                                  // one entry per distinct oracleId in the request
    {
      "oracleId": "string",
      "supported": bool,                      // false: card missing or failed to load
      "aiPlayable": "yes" | "poor" | "unknown",   // Forge: AI:RemoveDeck → "poor"
      "reason": "string (0..500)"             // optional, human-readable
    }
  ]
}
```

### `POST /v1/matchups`

Request:

```jsonc
{
  "deck": EngineDeck,
  "opponent": EngineDeck,
  "games": 1..limits.maxGamesPerJob,
  "seed": 0..4294967295,                      // uint32; same seed + same inputs = same results
  "aiProfile": "string (1..64)",              // for both seats unless opponentAiProfile is set
  "opponentAiProfile": "string (1..64)",      // optional
  "perGameTimeoutSec": 10..3600,              // optional, default 120; a game past it is a timeout
  "earlyStop": bool,                          // optional, default false; see below
  "format": "string (1..64)",                 // optional, e.g. "Standard"
  "reviewGames": 0..20,                       // optional, default 10: games that carry a turn-by-turn review
  "bestOf": 1                                 // v1 supports single games only
}
```

Response: `202 { "jobId": "string (1..64, [A-Za-z0-9_-])" }`

With `earlyStop: true` the bridge may end the job before `games` once the
matchup is clearly lopsided: at least 16 decided games, with the 95% Wilson
interval of wins / (wins + losses) entirely above 60% or entirely below 40%.
The result then has `games` below the request, `stoppedEarly: true` and
`gamesRequested` equal to the requested count. `progress.gamesTotal` stays at
the requested count. Clients accept a short result only when they asked for
early stopping.

A game that passes `perGameTimeoutSec` is ended as a draw inside the engine,
then its thread is interrupted and, if it still runs, stopped, so it cannot keep
running alongside the next game.

### `GET /v1/jobs/{jobId}`

```jsonc
200 {
  "jobId": "string",
  "status": "queued" | "running" | "done" | "cancelled" | "failed",
  "progress": { "gamesCompleted": 0..games, "gamesTotal": games },
  "result": SimulationRunWire,     // present if and only if status == "done"
  "error": { "code": ErrorCode, "message": "string (0..2000)" }  // present if and only if status == "failed"
}
```

`SimulationRunWire`:

```jsonc
{
  "engine": "forge" | "xmage",
  "engineVersion": "string",
  "aiProfile": "string",
  "seed": uint32,
  "games": int,                 // == wins + losses + draws + timeouts
  "wins": int, "losses": int, "draws": int, "timeouts": int,   // all >= 0, from "deck"'s perspective
  "unsupportedCards": ["oracleId"],     // 0..500
  "aiPoorCards": ["oracleId"],          // 0..500
  "durationMs": int >= 0,
  "stoppedEarly": true,                  // optional, only with earlyStop
  "gamesRequested": int >= games,        // present when stoppedEarly
  "gameRecords": [                      // optional, 0..games entries
    { "game": 1..games, "outcome": "win"|"loss"|"draw"|"timeout", "turns": 0..1000, "onPlay": bool,
      "review": GameReview }            // optional, see below
  ]
}
```

`GameReview` is an optional, bounded record of one game, written from the
deck's point of view. Player names are replaced with `You` (the tested deck)
and `Opponent`; engine card ids are removed.

```jsonc
{
  "pregame": [ReviewEvent],              // mulligan decisions
  "turns": [{                            // 0..1000
    "turn": 1..1000,                     // game turn; both players' turns count
    "active": "you" | "opponent",
    "title": "string (0..400)",
    "start": ReviewBoard,                // optional: public board at the start of the turn
    "events": [ReviewEvent]
  }],
  "end": ReviewBoard,                    // optional: board when the game ended
  "truncated": bool                      // true when the bridge hit its event cap
}
ReviewEvent = { "type": string (1..32), "text": "string (1..400)", "card": "string (1..200)" /* optional */ }
ReviewBoard = { "you": ReviewSide, "opponent": ReviewSide }   // both optional
ReviewSide  = { "life": int, "hand": int, "library": int, "lands": int, "creatures": int, "graveyard": int,
                "handCards": ["string (1..200)"] /* optional, at most 30; sent for "you" only */ }
```

`handCards` lists the names of the cards in your hand. The app's deck feedback
uses it to spot cards that sat in hand while castable, cards still stuck in hand
when a game was lost, and games with land screw or flood. Older bridges omit
it; the feedback then works from cast events alone.

Known event types are `game_outcome`, `turn`, `mulligan`, `zone_change`,
`player_control`, `damage`, `life`, `land`, `discard`, `combat`,
`information`, `stack_resolve`, `stack_add` and `effect_replaced`; the client
maps anything else to `other`. A game has at most 600 events in total. A review
that fails validation is dropped on its own: the game's counts are still used.

The client **recomputes** every derived number (win rate, interval) from the
raw counts. It never trusts a bridge-supplied rate.

**Win-rate definition:** \( \text{winRate} = \frac{wins}{wins + losses} \).
Draws and timeouts are reported separately and left out of the rate. The 95%
interval is Wilson's score interval over the same denominator.

### `DELETE /v1/jobs/{jobId}`

`200 { "jobId": "string", "status": "cancelled" | "done" | "failed" }`. This
is idempotent: cancelling a finished job returns its final status.

## 4. Errors

Every non-2xx response has this body:

```jsonc
{ "error": { "code": ErrorCode, "message": "string (0..2000)" } }
```

`ErrorCode` is one of: `unauthorized` (401), `forbidden_origin` (403),
`bad_request` (400), `not_found` (404), `payload_too_large` (413), `busy` (429,
which may include a `Retry-After` header), `unsupported` (501), `internal` (500).

## 5. Client behaviour summary

- Calls `capabilities` before the first job and caches it for the session.
- With `enginePool`, asks `/v1/pool` for the engine count chosen under Test
  speed (Auto uses `recommended`) and runs up to `ready` matchups at once.
  Results are kept in opponent order and the first failure cancels the rest.
- Calls `decks/check` before `matchups`. If any card is unsupported, it does not
  start the job (results would be withheld anyway).
- Polls `jobs/{id}` with backoff (250 ms, then up to 2 s). Cancelling the
  caller's `AbortSignal` sends `DELETE /v1/jobs/{id}` (best effort) and rejects
  with an `AbortError`.
- Treats every response as untrusted. Validation failure gives an
  `EngineProtocolError`, and nothing is stored.
