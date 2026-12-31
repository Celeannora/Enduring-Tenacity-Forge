# forge-bridge

A small local HTTP bridge that lets the deck builder ask the
[Forge](https://github.com/Card-Forge/forge) rules engine to check decks and
play AI-vs-AI matchups. It implements protocol v1 from
[`docs/engine-protocol.md`](../../docs/engine-protocol.md).

## Running

`Start Enduring Tenacity.cmd` installs and starts it for you. To run it by hand (Forge
2.0.16 extracted to `<forge>`, Java 17), start it from inside the Forge folder
so Forge finds its `res/` data:

```
cd <forge>
java -Xmx3g -Djava.awt.headless=true \
  -cp "forge-gui-desktop-2.0.16-jar-with-dependencies.jar;<repo>/bridges/forge-bridge/dist/forge-bridge.jar" \
  etf.bridge.Main --port 17280
```

(Use `:` instead of `;` on Linux/macOS.) Options: `--allow-origin <origin>`
(repeatable), `--session-file <path>`, `--parent-pid <pid>` (exit when that
process ends). Set `ETF_ENGINE_TOKEN` to fix the token.

The bridge listens on 127.0.0.1 only, rejects foreign Host and Origin headers,
requires the bearer token on every endpoint except `GET /v1/session`, limits
request bodies to 256 KiB and runs one job at a time (queue of 8).

`etf.bridge.Extract <archive.tar.bz2> <dest>` unpacks the Forge release using
the bundled commons-compress, so setup needs no `tar` or 7-Zip.

## Give-away (donation) decks

Stock Forge plays "target opponent gains control of target permanent you
control" badly: it never casts some drawback permanents, it declines every
triggered give-away, and it hands a gift over the moment it can. Two pieces fix
that, and neither names a card:

- `npm run engine:forge-ai-hints -- <forge>` adds the AI markers that card
  scripts are missing, working only from each script's abilities (rules in
  `src/lib/engine/forgeAiHints.ts`). It rewrites `res/cardsfolder/cardsfolder.zip`
  and keeps the original as `cardsfolder.zip.orig`; `--restore` puts it back,
  `--dry-run` only lists the changes. Setup runs it for you. Restart the bridge
  afterwards.
- `DonationAi` in the bridge lets a triggered give-away choose its targets,
  keeps a "choose one that hasn't been chosen" permanent until one harmless
  mode is left, lets a free give-away with a payoff hand over a spare
  noncreature token, and will not cast a permanent that loses the game unless
  a way to pass it on is in hand or in play, nor a second one while the first
  is ticking and no donor is in play yet.

## Optional sacrifices and searches through exile

Two more stock-AI faults kept whole decks from being piloted, whatever the
cards:

- Forge adds an optional "sacrifice a permanent" cost (bargain and similar)
  whenever it can be paid, then refuses the spell if it dislikes every
  sacrifice, so the spell is never cast. `PilotAi` drops the optional cost when
  nothing is worth sacrificing, and the hints tool gives bargain cards a
  sacrifice preference (a token, else a cheap noncreature permanent).
- A search that exiles the card and then casts it or puts it into hand was
  treated as removal: the AI took its own worst card, and only in its second
  main phase. The hints tool marks these searches, and `PilotAi` picks the card
  that completes a give-away, otherwise the card the deck runs the most copies
  of, limited to what the search can cast for free when that is on offer.

`PilotAi` sits in the player controller the bridge gives both seats, so the
opponent's deck gets the same corrections.

## Lands that enter tapped unless life is paid

Stock Forge decides whether to pay the life while the land is still on its way
to the battlefield, when nothing can be cast with it yet, so it almost never
pays and such decks play their first turns a step behind. `LandAi` pays the life
exactly when the untapped land lets a spell in hand be cast this turn that could
not be cast without it (keeping at least 3 life), and re-runs Forge's land
planner with those lands counted as untapped so the right land is led with. The
rule reads the replacement effect and mana costs only, never a card name, and
applies to both seats.

## Match reviews

Each matchup job records a turn-by-turn review of the first `reviewGames`
games (default 100, at most 200). A `GameLog` observer copies Forge's own log
entries (land drops, spells cast, combat, damage, life changes, cards moving
zones) and takes a snapshot of both boards at the start of every turn. Player
names become `You` and `Opponent`, phase and mana noise is skipped, and each
game is capped at 600 events. Your side's snapshot also lists the cards in your
hand (`handCards`, up to 30), which the app's deck feedback uses; the
opponent's hand is never sent. The app shows these under Test, then "Review
games". See `docs/engine-protocol.md` for the schema.

The bridge exits on its own when the process that started it (the launcher)
goes away, so closing the launcher also stops Java.

## Building

```
bridges/forge-bridge/build.sh <forge-dir> <commons-compress-1.24.0.jar>
```

This compiles against the released Forge jar and writes `dist/forge-bridge.jar`
(committed, so users never need a JDK).

## License

Forge is licensed under GPL-3.0. The bridge runs Forge as a separate local
process and is distributed under GPL-3.0 as well. commons-compress is
Apache-2.0.
