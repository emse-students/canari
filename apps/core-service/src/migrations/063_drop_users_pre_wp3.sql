-- canari:hold-for-owner - DROPs: the table `users_pre_wp3` and the user rows it holds (owner decision 2027-01-02).
--
-- Migration 063: drop `users_pre_wp3`, the copy of the accounts' profile columns (campus, cursus, posts,
-- promo, formation, MiConnect uuid) taken before the WP3 profile backfill rewrote them in `users`
-- (`infrastructure/authentik/backfill-canari-profiles.sh`). No code reads it, no entity maps it and no
-- migration creates it: it exists only on the estates where it was made by hand, and it was the one
-- difference left between them and a fresh database (docs/wiki/infrastructure/migration-baseline.md).
--
-- WHAT IS LOST. Those rows, for good. The lead takes an encrypted backup of the table before any deploy
-- that carries this file.
--
-- ROLLBACK floor: none. No image names the table; restoring it is restoring that backup.
--
-- LOCKS: ACCESS EXCLUSIVE on a table nothing reads. IDEMPOTENT: a no-op where the table does not exist.

SET lock_timeout = '5s';

DROP TABLE IF EXISTS public.users_pre_wp3;
