-- Migration 255: SEATS PER ANSWER AND AN EARLY-BIRD PRICE (G-SEATS, G-DATEPRICE; owner, 2026-12-25;
-- docs/wiki/frontend/modules/forms-seats-earlybird-instalments.md). (251 to 254 are held by other changes: a gap is harmless.)
--
-- `forms."maxSeatsPerAnswer"`: how many seats ONE answer may take (1 = today's form, the default every existing form keeps).
-- `forms."earlyBirdEndsAt"` / `forms."earlyBirdPercent"`: an early-bird discount on the whole answer total until an instant;
--   both or neither (CHECK).
-- `submissions."seats"`: the seats THIS answer takes (default 1: every existing answer counts one, exactly as before);
--   capacity is now the SUM of seats of the rows that hold one.
-- `submissions."seatNames"`: the names of the OTHER guests (jsonb array, `seats - 1` of them), NULL for one seat.
-- `submissions."earlyBirdPercent"`: the discount APPLIED to this answer, frozen when it was sent (judged on the database
--   clock); NULL when none applied. A resume or a late payment reads this, never the form.
--
-- ADDITIVE: new columns with constant defaults (no table rewrite on PostgreSQL 11+), CHECKs that hold on every existing row;
-- no existing row read or changed. Idempotent for CD.
--
-- ROLLBACK. An older image never reads them (it counts rows, which equal seats while no answer takes more than one):
--   ALTER TABLE submissions DROP CONSTRAINT IF EXISTS submissions_seats_chk;
--   ALTER TABLE forms DROP CONSTRAINT IF EXISTS forms_seats_early_bird_chk;
--   ALTER TABLE submissions DROP COLUMN IF EXISTS "earlyBirdPercent", DROP COLUMN IF EXISTS "seatNames", DROP COLUMN IF EXISTS "seats";
--   ALTER TABLE forms DROP COLUMN IF EXISTS "earlyBirdPercent", DROP COLUMN IF EXISTS "earlyBirdEndsAt", DROP COLUMN IF EXISTS "maxSeatsPerAnswer";

SET lock_timeout = '5s';

BEGIN;

ALTER TABLE forms ADD COLUMN IF NOT EXISTS "maxSeatsPerAnswer" smallint NOT NULL DEFAULT '1';
ALTER TABLE forms ADD COLUMN IF NOT EXISTS "earlyBirdEndsAt" timestamptz;
ALTER TABLE forms ADD COLUMN IF NOT EXISTS "earlyBirdPercent" smallint;
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS "seats" smallint NOT NULL DEFAULT '1';
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS "seatNames" jsonb;
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS "earlyBirdPercent" smallint;

ALTER TABLE forms DROP CONSTRAINT IF EXISTS forms_seats_early_bird_chk;
ALTER TABLE forms ADD CONSTRAINT forms_seats_early_bird_chk CHECK (
  "maxSeatsPerAnswer" BETWEEN 1 AND 10
  AND (("earlyBirdEndsAt" IS NULL) = ("earlyBirdPercent" IS NULL))
  AND ("earlyBirdPercent" IS NULL OR "earlyBirdPercent" BETWEEN 1 AND 90)
);

ALTER TABLE submissions DROP CONSTRAINT IF EXISTS submissions_seats_chk;
ALTER TABLE submissions ADD CONSTRAINT submissions_seats_chk CHECK (
  "seats" BETWEEN 1 AND 10
  AND ("earlyBirdPercent" IS NULL OR "earlyBirdPercent" BETWEEN 1 AND 90)
  AND ("seatNames" IS NULL OR (jsonb_typeof("seatNames") = 'array' AND jsonb_array_length("seatNames") = "seats" - 1))
);

COMMIT;
