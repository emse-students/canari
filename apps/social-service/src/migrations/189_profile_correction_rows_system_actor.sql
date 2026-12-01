-- Migration 189: the bell rows of a profile-correction answer name the SYSTEM actor, not an empty one.
--
-- `profile_correction_applied` / `profile_correction_refused` were written with `"actorId" = ''` beside
-- the actor name "Canari" (internal-profile-notifications.controller.ts), so the client's generic
-- avatar built the initials "CA" from the word "Canari" (owner, 2026-12-01;
-- docs/wiki/frontend/system-actor-avatar.md). The writer now names `system` (SYSTEM_ACTOR_ID); this
-- repairs the rows already stored so an old answer wears the Canari mark too.
--
-- DATA ONLY, additive: one UPDATE of the `actorId` text of those two types, only where it is the empty
-- string. No schema change, no DDL lock; the UPDATE takes row locks on the matching rows alone (a few
-- hundred at most: one row per answered request and recipient).
--
-- IDEMPOTENT: the predicate matches only `''`, so a re-run (or a row written by the fixed writer)
-- matches nothing.
--
-- ROLLBACK. An older image reads `system` as it reads any actor id (the row is drawn by type and the
-- id only selects the avatar), so nothing needs undoing; to restore the old text exactly:
--   UPDATE post_notifications SET "actorId" = ''
--    WHERE type IN ('profile_correction_applied', 'profile_correction_refused') AND "actorId" = 'system';
--
-- LOCKS. Row locks only; lock_timeout is set all the same so the deploy fails loudly rather than queue.

SET lock_timeout = '5s';

UPDATE post_notifications
   SET "actorId" = 'system'
 WHERE type IN ('profile_correction_applied', 'profile_correction_refused')
   AND "actorId" = '';
