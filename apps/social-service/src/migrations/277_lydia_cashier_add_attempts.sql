-- Migration 277: what Canari was about to add at Lydia, kept until the add is recorded (backlog
-- "a Lydia cashier add binds the person and not the number"; review of the read-before-add).
--
-- WHY. A new cashier add reads the number first and refuses one that already holds a right. When
-- `business/addcashier` takes effect but no cashier row follows (no answer from Lydia, or the record
-- failed), the retry of the same number would read the rights Canari itself granted and be refused for
-- ever. This table is the durable fact "Canari sent an add for this number on this Business": it is
-- written BEFORE the add is sent and AFTER the read when the read is on (`LYDIA_CASHIER_PRECHECK`), so
-- a number the read found held never has a row. `readDone` says whether that read ran: only a row
-- written after a read that showed nothing held lets a retry OF THE SAME MEMBER skip the read, so a
-- row written while the switch was off never does. The row goes when the number is recorded, when Lydia
-- refused it (nothing changed), with the account (erasure), or after 30 days (the daily sweep).
--
-- THE NUMBER IS SEALED like `lydia_cashiers."phoneSealed"` (never stored in clear, never logged).
--
-- ADDITIVE: one new table, no row of another table touched.
--
-- ROLLING DEPLOY. An older image never names the table. An older core with this social image never
-- writes an attempt, and behaves as before. A NEWER core with an OLDER social image gets a 404 on the
-- attempt route: the add is not sent and core says `[LYDIA-CASHIER-ATTEMPT-ROUTE-MISSING]` at ERROR,
-- until social-service is rolled too.
--
-- ROLLBACK: `DROP TABLE IF EXISTS lydia_cashier_add_attempts;` (a lost row only makes one retry
-- answer 409 "this number already holds rights", removed from the Lydia console).
--
-- Idempotent for CD: IF NOT EXISTS.

SET lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS lydia_cashier_add_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "associationId" uuid NOT NULL REFERENCES associations(id) ON DELETE CASCADE,
  "vendorToken" character varying(256) NOT NULL,
  "userId" character varying NOT NULL,
  "phoneSealed" text NOT NULL,
  "claimToken" uuid NOT NULL,
  "readDone" boolean NOT NULL DEFAULT false,
  "attemptedAt" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS lydia_cashier_add_attempts_business
  ON lydia_cashier_add_attempts ("associationId", "vendorToken");
