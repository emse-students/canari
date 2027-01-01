-- canari:hold-for-owner - DROPs: the foreign key `quiz_answers_gameId_fkey` (no data).
--
-- Migration 274: a CanaQuiz answer no longer names the game row in a foreign key (backlog
-- `canaquiz-a-live-quiz-anyone-can-run`, docs/wiki/frontend/modules/canaquiz-load-run.md).
--
-- WHY. Every INSERT into `quiz_answers` makes Postgres take `FOR KEY SHARE` on the referenced
-- `quiz_games` row, and a room's simultaneous answers (100 players answer in the same second) make many
-- holders of that ONE row lock: a MultiXact each, queued on its SLRU. The answer path of the service no
-- longer locks the game row itself (it takes a shared advisory "answer fence" instead); this constraint
-- was the last thing that still did, on every ANSWER insert. NOT covered: brainstorm ideas and votes
-- (`quiz_ideas`, `quiz_idea_votes`) still reference the game row; a follow-up if they queue too.
--
-- WHAT IS LOST, AND WHY NOTHING IS. `quiz_answers."gameId"` stays a NOT NULL column with its unique
-- index; only the constraint goes. Deleting a game still removes its answers: `quiz_answers_playerId_fkey`
-- (ON DELETE CASCADE) reaches them through `quiz_players`, whose own foreign key to the game cascades. The
-- service writes `gameId` and `playerId` from ONE checked player row, so they cannot disagree. No row is
-- touched.
--
-- ROLLBACK. Re-adding is `ALTER TABLE quiz_answers ADD CONSTRAINT "quiz_answers_gameId_fkey" FOREIGN KEY
-- ("gameId") REFERENCES quiz_games ("id") ON DELETE CASCADE;` (it scans the table to validate). The
-- service works with or without it, so no image is bound to this migration either way.
--
-- LOCKS. SHARE ROW EXCLUSIVE on `quiz_games` and ACCESS EXCLUSIVE on `quiz_answers` for a catalogue
-- change alone, released at COMMIT; the migration gives up after 5 s rather than queue a live game
-- behind it. IDEMPOTENT: `IF EXISTS`.

SET lock_timeout = '5s';

BEGIN;

ALTER TABLE quiz_answers DROP CONSTRAINT IF EXISTS "quiz_answers_gameId_fkey";

COMMIT;
