# Minesweeper achievements are shown on the player's profile, earned ones only (owner, 2026-12-15)

1. **Visible to others.** The achievements a player has earned appear on their Minesweeper profile, to every
   signed-in member (the same audience as the ranking and the "Démineur #n" badge).
2. **Earned only, nothing about losses.** The list holds what was won, never a count of defeats, a streak or
   a "not yet". The only trace of what is missing is the count of locked SECRET ones
   ([secret achievements](minesweeper-achievements-secret-ones.md)).

**Charter.** Principle 3, "ton attention n'est pas à vendre" ([principes](../../../principes.md)): a profile that
lists only what a player did well gives no reason to come back out of fear of losing something. Principle 1 (your
messages are yours) is untouched: no message is involved.

**Applied.** `GET minesweeper/users/:userId/achievements`, [minesweeper](../../frontend/modules/minesweeper.md#achievements-owner-2026-12-15).
