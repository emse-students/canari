-- Migration 035: the record of a moderator's erasure of a bio (owner decision 16, 2026-11-15; lead, 2026-11-30).
--
-- A bio is ERASED by the platform admin or a BDE moderator of the person's spaces, never rewritten
-- (docs/wiki/moderation-authority.md, decision 16). The erasure is RECORDED and RECOVERABLE: this row
-- holds who erased (the actor's id and role - a platform admin, or a BDE moderator), why (a reason is
-- REQUIRED) and THE ERASED TEXT, so a wrongful erasure can be put back by hand (charter, principle 2:
-- the essential is never lost). It is also the row the moderation journal adopts
-- (docs/wiki/backlog.d/p2-every-moderation-act-is-journaled-for-its-peers.md).
--
-- Written in the SAME transaction as `users.bio = NULL`. Nothing is written when the bio was already empty.
--
-- RETENTION: the ERASED TEXT is kept 90 days, then blanked (`erasedBio` = '') by the core sweep
-- (`BioErasureRetentionService`); the accountability row (actor, role, reason, date) lives as long as the
-- ACCOUNT. The text is personal data the person wrote, so it also goes WITH the account
-- (`bio_erasures_target` in erasure-policy.ts); where the erased account was the moderator, the row is the
-- target's history and keeps it without the actor's id (`bio_erasures_actor`).
--
-- No foreign keys, like `profile_changes` (009): `users.id` is the OIDC subject, and an account's
-- deletion is handled by the erasure statements, not by a cascade.
--
-- ADDITIVE ONLY: a new table; a release that predates it never reads it, so a rollback is safe.
--
-- Idempotent: the deploy ledger replays a file whose predecessor failed mid-run.

CREATE TABLE IF NOT EXISTS bio_erasures (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    "targetUserId"  VARCHAR(255) NOT NULL,
    "actorUserId"   VARCHAR(255) NOT NULL,
    "actorRole"     VARCHAR(32)  NOT NULL,
    "erasedBio"     TEXT         NOT NULL,
    "reason"        TEXT         NOT NULL,
    "erasedAt"      TIMESTAMPTZ  NOT NULL DEFAULT now(),
    CONSTRAINT "CHK_bio_erasures_actor_role" CHECK ("actorRole" IN ('platform-admin', 'bde-moderator'))
);

CREATE INDEX IF NOT EXISTS "IDX_bio_erasures_target_at" ON bio_erasures ("targetUserId", "erasedAt");
