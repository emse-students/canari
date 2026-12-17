# Minesweeper keys: A digs, Z flags, on the cell under the mouse (owner request 2026-12-17, lead's choice)

Why: a click on a laptop touchpad is tiresome (owner, 2026-12-17). The lead chose the keys; the owner confirms them in use.
Charter: principle 7 (simplicity): two keys, no setting.

- **Target.** The cell under the MOUSE pointer, resolved at key time from the last pointer position (`elementFromPoint`), so a zoom
  or a scroll under a still mouse is right. No mouse over the grid, or a touch pointer last: nothing happens.
- **Keys.** `e.key` read case-insensitively (the letter printed on the keycap, so the same two keys on AZERTY and QWERTY): `A` digs,
  `Z` flags or unflags, always, whatever `flagPrimary` says. Ignored: a repeat, ctrl/alt/meta, a default already prevented, a text
  field, the mode modal, the settings panel, a pan or a press in progress, a finished game.
- **Same actions as the click.** The game routes the key to `digWithSeedIfNeeded`, `flag` and the cell-tap count its click uses (first
  move and challenge, chord and auto-flag, haptics, animations); a `Z` before the first move digs, as a right click does. The
  tutorial grid routes to its own `act`, and `Z` on a number does nothing (a click would chord). One helper, `lib/minesweeper/controls.ts`.
- **Anti-cheat.** `keydown` was already in `INPUT_EVENTS`: a trusted key witnesses the dig; a key has no pointer shape, so the
  teleport and centred rules never see it (tested on a 300-dig game); a script-dispatched keydown is untrusted and still counts as
  unwitnessed. The pace and the rest of the judging read the move log, unchanged: a key does not make faster play legal. A game
  played by keys has no trusted press, so `dominantPointer` is null and `pointerType` is not sent: the honest existing value, the DTO
  already makes it optional, no server change.
- **Shown** where the controls are explained (the first-choice panel and the settings panel), only when `playedByTouch()` is false.
