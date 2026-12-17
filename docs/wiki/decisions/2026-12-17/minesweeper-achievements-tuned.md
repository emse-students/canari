# Minesweeper achievements: three thresholds tuned, "Super 8" added, "Top Gun" caught up (owner, 2026-12-17)

The achievements are on dev only, so nothing here changes a shipped badge.

1. **"Enjoy ton ban" (secret): under 90 s becomes under 120 s.** The fewest moves among 662 ranked wins is 327, and the
   anti-cheat refuses a pace above 3.5 moves a second, so under 90 s allows at most 315 moves: no honest game reaches it,
   and it kept "Any%" (every other achievement) out of reach. The fastest win so far is 145 s; 120 s allows 420 moves.
   The anti-cheat itself is unchanged. The one constant is `BAN_UNDER_MS`.
2. **"Super 8" (id `super8`, secret, kind `win`): win a ranked game whose board holds a safe cell showing 8.** Judged by
   the server from the replayed board (`observeAchievementMove` sets `hasEight` once the mines are placed), stored as the
   nullable `minesweeper_scores."hasEight"` (migration 221; NULL = a score written before, never earns it). It follows
   `midi` and `ban`: name and art live in `minesweeper.achievements.texts.ts` / `.art.ts` only, the client learns the
   name once earned and counts it among the locked secrets before. It enters "Any%" through the catalogue. The catalogue
   is now 36 (27 public, 9 secret).
3. **"Gamble !": tiers 1 / 5 / 10 become 1 / 5 / 15 guesses.** A row at gold held with 10 to 14 guesses is no longer
   justified: the next real reconcile (a win, a declaration, a score removal) deletes it, with a warning in the log and
   NO announcement (revocations are never announced). The silent catch-up on a read inserts only, so until the player's
   next game the gold badge may still show; a "Mine d'or" row built on it goes the same way.
4. **"Top Gun" is given to the players already in the top 10.** It is an EVENT (a moment), awarded at the win, so the
   players who were in the top 10 before the achievements shipped have none. Migration 221 inserts, once and without any
   push or banner, a `topgun` row for each non-banned player whose best time is in the top 10 (`RANK()`, so ties share a
   place exactly as the live award's "fewer than 10 strictly faster"), credited to that best score (the earliest on a
   tie) and dated by it: removing the score revokes the badge as for a live one. Idempotent (primary key, `ON CONFLICT DO
   NOTHING`), no clock. **Why SQL in a migration and not in `reconcile`:** a reconcile re-derives on every read, so
   "in the top 10 now" would give Top Gun to every later climber without the winning moment, and would re-grant what a
   moderator's removal revoked; the ledger runs a migration exactly once, which is the one moment to replay. The review
   cohort (accounts ranked apart) is not visible to SQL; it holds no real player.

**Charter.** Principle 3 (no pressure: an unreachable badge is noise) and principle 5 (community: a shared ranking).
