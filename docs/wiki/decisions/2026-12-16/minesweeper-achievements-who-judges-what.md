# The server judges what it can see, the phone declares what it cannot (owner, 2026-12-16)

1. **Server-judged.** A won ranked game reaches the server with its replay; everything derived from it, from the
   ranked history and from the rankings is judged there.
2. **Declared by the phone.** What happens in a game the server never receives to the end (a mine on the second click,
   one safe cell left, the anti-cheat trap, a hundred taps on one cell, the tutorial, the old "Parametres" entry) is
   DECLARED by the phone (`POST minesweeper/achievements/declare`). The server checks that the ranked challenge named
   exists, is the caller's and was STARTED (the tutorial and OG need none); for a loss cause (the second click, one
   safe cell left, the trap) the challenge must also be neither submitted, rejected nor won. The wire carries an EVENT
   (`tutorial_done`, `cell_clicks_100`...), never an achievement id, and the answer decorates an earned secret one with
   its name and art like a submit does. An id already held answers at once (no lock, no reconcile) and the route is
   bounded per user (30 a minute). Nobody gains anything by faking these: a badge, never a rank. A declaration is
   never revoked. The anti-cheat trap event is a trade-off of its own:
   [trap](minesweeper-achievements-trap-event.md).
3. **Server-counted facts.** LOSSES are ranked challenges started and never won (an abandon counts; a refused cheat
   does not). They cover 100 / 1000 losses and 10 / 20 in a row, ordered by start; "Mine de rien" is a win right after
   10 losses in a row. Same-day counts use the PARIS day. "Le Pic du Midi" is a win verified 12:00 to 12:01 Paris.
4. **Rank achievements are events.** I'll be back, Top Gun, Il ne peut en rester qu'un and Je suis le roi du monde are
   judged at the win and kept (as "Premier de la promo" was): a later moderation act on someone else never takes
   them. Only the removal of their own score ends one.
5. **The last two.** "Mine d'or" is every tiered achievement at gold; "Any%" is every other achievement.

**Charter.** Principle 1 and 2 (nothing here touches a message), principle 7 (simplicity: one rule per source of
truth), [principes](../../../principes.md).
