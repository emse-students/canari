-- Migration 275: a CanaQuiz answer is ONE statement (backlog `canaquiz-a-live-quiz-anyone-can-run`,
-- docs/wiki/frontend/modules/canaquiz-load-run.md, "Third fix").
--
-- WHY. The answer path held a pooled connection (the service's pool is 10) across EIGHT round trips:
-- the unlocked settle peek, BEGIN, the advisory fence, the game read, the player read, the duplicate
-- check, the insert and COMMIT. Under a room that answers in the same second, pool capacity is
-- `10 / (trips x round trip)`, so every millisecond of network or database latency is paid eight times
-- per answer and a 100-player room queues on the POOL, not on a lock (locally, with no latency, the same
-- 100 answers take 2 ms each: the cost is the trip count, not the SQL). This function does the fence,
-- the player check, the window check and the insert in ONE call, so an answer holds a connection for
-- ONE round trip.
--
-- WHAT IT KEEPS. The shared advisory fence of `lockAnswersShared` (the key is passed in, so it is
-- byte-identical to the closers' key), taken FIRST. A call is its own transaction, the fence is released
-- at its end, and every SQL command of a volatile PL/pgSQL function takes a NEW snapshot, so the window
-- check after the fence sees a closer's commit: an answer behind a closer is refused, an answer the
-- closer waited for is counted. One answer per (game, question, player): the unique index decides.
--
-- RETURNS 'stored', 'duplicate', or 'refused' (no such live player, or the question is not the open
-- one inside its window). The service classifies a 'refused' with its full path, which reads and logs.
--
-- ADDITIVE: a function nothing calls until the new image runs; no table is read or changed. ROLLBACK:
--   DROP FUNCTION IF EXISTS canaquiz_record_answer(text, uuid, uuid, text, integer, timestamptz,
--     timestamptz, jsonb, boolean, integer, integer);

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION canaquiz_record_answer(
  p_fence text,
  p_game uuid,
  p_player uuid,
  p_user text,
  p_index integer,
  p_opened_at timestamptz,
  p_now timestamptz,
  p_answer jsonb,
  p_correct boolean,
  p_points integer,
  p_elapsed_ms integer
) RETURNS text
LANGUAGE plpgsql
AS $fn$
DECLARE
  v_player uuid;
  v_stored uuid;
BEGIN
  PERFORM pg_advisory_xact_lock_shared(hashtextextended(p_fence, 0));

  SELECT qp."id" INTO v_player
    FROM quiz_players qp
   WHERE qp."gameId" = p_game
     AND qp."removedAt" IS NULL
     AND ((p_player IS NOT NULL AND qp."id" = p_player AND qp."userId" IS NULL)
          OR (p_user IS NOT NULL AND qp."userId" = p_user));
  IF v_player IS NULL THEN
    RETURN 'refused';
  END IF;

  PERFORM 1
     FROM quiz_games g
    WHERE g."id" = p_game
      AND g."status" = 'question'
      AND g."currentIndex" = p_index
      AND g."questionOpenedAt" = p_opened_at
      AND p_now >= g."questionOpenedAt"
      AND p_now <= g."questionClosesAt";
  IF NOT FOUND THEN
    RETURN 'refused';
  END IF;

  INSERT INTO quiz_answers ("gameId", "questionIndex", "playerId", "answer", "correct", "points", "elapsedMs", "answeredAt")
  VALUES (p_game, p_index, v_player, p_answer, p_correct, p_points, p_elapsed_ms, p_now)
  ON CONFLICT ("gameId", "questionIndex", "playerId") DO NOTHING
  RETURNING "id" INTO v_stored;
  IF v_stored IS NULL THEN
    RETURN 'duplicate';
  END IF;
  RETURN 'stored';
END
$fn$;
