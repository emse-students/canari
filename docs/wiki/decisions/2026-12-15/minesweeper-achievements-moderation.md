# A removed score or a banned player takes the derived achievements with it (owner, 2026-12-15)

1. **A removed score** revokes, in the same transaction (under the player's advisory lock), what only that win
   justified; what another surviving win still justifies stays, credited to it with its original `earnedAt`.
2. **A banned player** shows no achievement (own or public list), as no score: nothing is deleted, an unban
   restores them.
3. **An erased account** loses its rows (`account-erasure.ts`).

**Charter.** Principle 3 (a ranking, or what hangs on it, that a cheat could keep is not explainable in one
sentence) and the existing ban semantics of [minesweeper](../../frontend/modules/minesweeper.md#moderation-remove-a-score-ban-a-player-2026-10-02).
