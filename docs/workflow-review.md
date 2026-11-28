# Workflow review: Home → Build → Test

This review walks the app as a new user would and checks two things at each step: whether the step does what it claims (method), and whether its options are where a user expects them (flow). Findings are ranked: **M** = the numbers or advice are wrong, **F** = the flow is confusing, **L** = layout.

Test deck: the generated "[S] Mono-Green Aggro - Counters" (60 cards, 22 Forests, avg MV 2.03).

## Step 0: Home

| # | Finding | Kind | Fix |
|---|---|---|---|
| 0.1 | The three ways to start (Generate, Scratch, Import) are clear. | ok | none |
| 0.2 | Recent decks can show several decks with the same name and no way to tell them apart except the date. | F | Show the time as well as the date when names repeat. |

## Step 1: Build

### Layout

| # | Finding | Kind | Fix |
|---|---|---|---|
| 1.1 | Deck and tools panels are unequal (about 66/34). The tools panel holds most of the decisions, so it is too narrow to read. | L | Two equal columns. |
| 1.2 | Tool tabs are ordered Add cards, Generate, Deck health. The usual path is generate first, then adjust, then check. | F | Order them Generate, Add cards, Deck health. |

### Generate

| # | Finding | Kind | Fix |
|---|---|---|---|
| 1.3 | The three numbered steps (colors, play style, current cards) are sound. | ok | none |
| 1.4 | "More options" is one 2,000-pixel list of 30+ controls with no grouping. Format sits next to AI temperature, and seed controls repeat step 3. | F | Split it into labelled groups that open separately, each with a one-line summary: Format and deck, Strategy, Budget, Fine-tune kept cards, Engine and AI. Step 3 stays the single place to choose what happens to current cards; the group only holds the seed controls. |
| 1.5 | Deck size, variants, iterations and sideboard sit in a four-column grid that is unreadable at panel width. | L | One control per row inside its group. |

### Add cards

| # | Finding | Kind | Fix |
|---|---|---|---|
| 1.6 | Search is sound: synergy is scored against the current deck. | ok | none |
| 1.7 | "Synergy ideas" defaults its format filter to **Commander** while the deck is Standard, so it suggests cards you cannot play. | M | Default to the deck's format. |
| 1.8 | The "Pre-AI Synergy Analysis" header and its paragraph are engine jargon. | F | Use a plain header: "Find cards that work with yours". |

### Deck health

This panel is 4,600 pixels tall and says the same things three times.

| # | Finding | Kind | Fix |
|---|---|---|---|
| 1.9 | "Castability" uses P(you have **drawn this card** and have enough lands). A 2-of is drawn by turn 2 only ~25% of the time, so 17 of 17 spells are flagged and told to "consider more ramp". Drawing odds come from the copy count, not the mana base; this advice is wrong. | M | Measure castability as Karsten does: given you hold the card, the chance you have the mana. Show draw odds separately as information. |
| 1.10 | A second, separate "Castability Warnings" list (mana base section) shows *only* the draw probability ("17% by T3"), under the same name. | M | Remove it; one castability check. |
| 1.11 | The castability verdict is repeated three times: the warnings list, the "Low castability (17)" list and a full table. | F | One table; flags only where something is actually wrong. |
| 1.12 | Flags should be per card where the mana base is the cause, not the land count. The real per-card problem is colored sources: a {G}{G} two-drop needs ~20 green sources. | M | Flag a card only when its colors are short of Karsten's table. Report land-drop odds once for the whole deck and compare them with the recommended land count. |
| 1.13 | Land count uses "20 + round(MV × 0.7) × 3 − ½ per ramp − ¼ per draw spell". Ramp matches any "add {"; draw matches any "draw a card", including death triggers. This deck: 18 recommended (cut 4). The generator built it with 22, so the app contradicts itself. | M | Use Karsten's 2022 regression for 60 cards: 19.59 + 1.90 × avg MV − 0.28 × (cheap draw or ramp at MV ≤ 2). Here that gives about 21 to 22. |
| 1.14 | "Color sources: Green 23 sources ⚠" shows the **required** count where you expect the actual count. It also warns a mono-green deck whose every land makes green, where the only fix is more lands. | M | Show "have / need". When every land already makes the color, say it is a land-count issue. |
| 1.15 | The message formats as `{G}}}` instead of `{G}{G}{G}`. | M | Fix the formatting. |
| 1.16 | The mana curve is drawn twice (Mana curve and Mana base). | F | Draw it once. |
| 1.17 | "Plays like: Combo (57%)" for a 30-creature, 2.0 MV aggro deck. Archetype fit gives points to role counts far **above** target (30 threats vs Combo's 10 still scores) and ignores the curve. | M | Score overshoot like undershoot and add a curve-fit term. |
| 1.18 | Game plan and Archetype and roles repeat the archetype, colors and counts. | F | One "Game plan" section. |
| 1.19 | Six sections, each always open. | F | Three categories with a verdict on each closed header: Legal?, Mana and consistency, Game plan. Open only what you need. |

## Step 2: Test

| # | Finding | Kind | Fix |
|---|---|---|---|
| 2.1 | Simulation statistics are sound: Wilson 95% intervals, evidence labels by sample size, a meta-weighted rate over the tested share, custom decks excluded. | ok | none |
| 2.2 | The card-level feedback is sound for leads. It is shrunk toward the deck's baseline, has a minimum-sample gate, keeps the deck size and labels evidence. | ok | none |
| 2.3 | Four tabs; two of them (Best-of-3 tracker and Match log) are separate logs of the same thing, saved in different places. Only one updates the deck's W/L badge. | F | One "Real matches" log. Best-of-3 detail is optional and every logged match updates the deck record. |
| 2.4 | The sideboard plan matches oracle text against phrases that never appear on cards ("fast aggression", "late game", "single target removal"). It also takes out anything containing "enters" against aggro. Its output is effectively random. | M | Rebuild it on card roles (removal, sweepers, counters, lifegain, graveyard hate, artifact/enchantment removal) and mana value. Choose the opponent from the real meta decks, typed by their own lists. |
| 2.5 | The 15+ opponent checklist is always open even when a preset (Quick check, Top 5, Full field) already picked them. | F | Show the chosen opponents as a short summary with "Change opponents". The list opens for Custom. |

## Fix order

1. Method fixes (1.7, 1.9 to 1.15, 1.17, 2.4), with tests.
2. Deck health restructure (1.11, 1.16, 1.18, 1.19).
3. Build layout and tab order (1.1, 1.2).
4. Generate options grouping (1.4, 1.5).
5. Test tabs and opponent summary (2.3, 2.5).

## Status

Every finding marked M, F or L above is fixed in this branch. Checked with unit tests (Karsten land values, castability semantics, sideboard swaps, match log) and screenshots at 1440×900 and 390×844 in `docs/ui-overhaul/`.

On the test deck, after the fixes:

- Land count recommends 23 (Karsten), and the deck has 22: "within one of the recommendation". Before, the app recommended 18.
- Castability flags 0 of 17 spells. Before, it flagged 17 of 17.
- The color check reads "22 of 23 green sources for {G}{G}{G} on turn 3. Every land already makes this color; only more lands help."
- The deck reads as Aggro. Before, it read as Combo.

## Known limitations

- Karsten's land formula is fitted to 60-card decks. Other deck sizes use the same number without scaling, clamped to 18 to 27.
- Karsten counts an MDFC land as −0.74 (untapped) or −0.38 (tapped). The app uses −0.5 for both, because it cannot tell the two apart from card data.
- The old turn-by-turn castability expansion was removed. The table shows each card's natural turn only.
- Sideboard swaps are heuristic. Cards are scored by role against the opponent's measured profile, not by simulation. Swaps need a margin of 2 points, so close calls stay in the main deck.
- "Typical X" opponents use fixed profiles for each archetype when no list is available, or when less than 80% of a list resolves to known cards.

## Follow-up: format-first generator

The Generate tab follows the order a player decides things: format, colors, play style, then cards already in the deck. Settings that depend on a choice now appear inside that choice.

1. **Choose a format.**
   - Format and Bo1/Bo3/Casual are moved out of More options.
   - Bo3 builds a sideboard and Bo1 and Casual don't, which replaces the separate checkbox.
   - Deck size only shows for formats that allow more than one size.
2. **Choose your colors.** Unchanged.
3. **Pick a play style.**
   - "Refine this style" holds speed, spell mix and the strategy packages.
   - Packages are filtered to the chosen style, with "Show all 35" for the rest. Packages you already picked always show.
4. **Cards already in your deck.**
   - "Match my deck" (formerly "Analyze current deck") sits here.
   - The seed controls are folded into "How strictly to keep them". They only appear when cards are being kept.
5. **More options** is now just Budget and Engine.
   - The AI deck plan is its own collapsible inside Engine. It stays available with the Offline engine, because its advice also applies to offline builds.
   - Variants and iterations show only for the Offline engine.
6. **Generate Deck** comes last.

Screenshots are in `docs/ui-overhaul/format-first/`.
