-- Migration 046: the index behind the admin people list (S5, `GET /api/users/admin/people`).
--
-- The list is paged by keyset on (name key, id), where the name key is COALESCE("displayName", '')
-- (an unnamed account sorts first). Without an index of exactly that expression every page sorted
-- the whole table; with it a page is an index range scan that stops at its limit, at any depth, and
-- an "administrators only" or search filter is applied while walking it in order.
--
-- Purely additive and idempotent: the deploy ledger replays a file whose predecessor failed mid-run.

CREATE INDEX IF NOT EXISTS "IDX_users_name_key_id" ON users ((COALESCE("displayName", '')), id);
