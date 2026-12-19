# Minesweeper medals: the owner's decisions on the mock-up of 2026-12-17

Owner, 2026-12-17 evening, on the medals mock-up (artifact `7CnEfBjaGxnUmxJHUR93mW`, source in the owner's scratch
`badges-proposal`, not kept in the repository). The mock-up reorganises how the achievements are shown; **this decision builds nothing by itself**: the build
is built in 1.12.1, see [the medals](../../frontend/modules/minesweeper.md#the-medals-owner-2026-12-19) (the 37 drawings were approved by the owner on 2026-12-19). Charter: principle 3 (nothing here brings anyone back: a medal is shown, never chased), principle 6
(kindness: the person chooses what the others see).

## What is decided

1. **The profile shows a strip of five medals ("A" in the mock-up).** They are chosen by the person; by default the five
   RAREST they hold. The person may mask any of them.
2. **The shelf is a grid, on the person's own view.** It lists everything earned and, there only, what is still to earn.
3. **Progress is greyed only on one's own shelf.** Another member sees earned medals only: no greyed card, no "not yet" (the
   rule of [the player profile](minesweeper-player-profile.md) stands).
4. **Rarity is shown in a medal's sheet** (the share of players who hold it), not on the shelf tile.
5. **Rings**: a navy ring for a single-level medal, a violet ring for the secrets. Tiered medals keep their level colours.
6. **The achievements of defeats ARE shown to other players** (they are funny, and earned). The numbers - games lost, games
   played, win rate - stay the player's own. This reverses the filter of the first draft of the player profile.
7. **The italic reference line under a medal's title in its sheet is dropped** (owner, 2026-12-18: not useful - the mock-up
   showed e.g. "Flash McQueen, Cars" under "Ka-tchow !"). The sheet shows the name, the condition and the rarity, and no
   citation. The shipped app never had that line or its field or messages (checked: no string, no catalogue field), so there is
   nothing to delete in code; the build must not add it.

## What was open, and is built

The 37 drawings (King George III for "You'll be back"), the strip's server-side storage and the sheet: all in [the medals](../../frontend/modules/minesweeper.md#the-medals-owner-2026-12-19). None of it changes what the server judges.
