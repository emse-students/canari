-- Migration 061: the iPhone's periodic mail check (owner, 2026-11-29; iOS path A of
-- docs/wiki/mail-client-transport.md, "As built - lot 4c").
--
-- 1. `push_token."mailCheck"`: whether this device asked for the periodic SILENT push that wakes it
--    to check the school mailbox ITSELF (the switch "Notifications de nouveaux mails", iPhone only).
--    A boolean on the registration row and nothing else: no address, no mail data. On the row, so it
--    dies with it - a session end, a revocation, an account erasure, an `Unregistered` prune - with no
--    second deletion path to forget. A re-registration's upsert does not name it, so it survives a
--    token rotation of the same row; a NEW row starts false and the device states it again.
-- 2. `mail_check_round`: ONE row holding the last SLOT of that push a replica claimed (a round is cut
--    into one-minute slots, each waking the tenth of the iPhones whose device id hashes to it). The
--    claim is a compare-and-set on it (`claimMailCheckSlot`), so two replicas - a deploy's overlap -
--    never send one slot twice. Durable, so a restart inside a slot does not send it again either.
--
-- Additive: a column with a constant default (no table rewrite since PostgreSQL 11), a partial index,
-- a new table. Idempotent: IF NOT EXISTS, ON CONFLICT DO NOTHING. lock_timeout: the ALTER takes
-- push_token's ACCESS EXCLUSIVE lock for an instant; give up after five seconds rather than queue
-- behind a long transaction - the deploy then fails loudly and a re-run is safe.
SET lock_timeout = '5s';

BEGIN;

ALTER TABLE push_token
  ADD COLUMN IF NOT EXISTS "mailCheck" boolean NOT NULL DEFAULT false;

-- The scheduler's one read: the iPhones subscribed. Partial, so it holds only them.
CREATE INDEX IF NOT EXISTS "IDX_push_token_mail_check"
  ON push_token ("userId", "deviceId")
  WHERE "mailCheck" AND platform = 'ios';

CREATE TABLE IF NOT EXISTS mail_check_round (
  id smallint PRIMARY KEY,
  slot bigint NOT NULL
);

INSERT INTO mail_check_round (id, slot) VALUES (1, 0) ON CONFLICT (id) DO NOTHING;

COMMIT;
