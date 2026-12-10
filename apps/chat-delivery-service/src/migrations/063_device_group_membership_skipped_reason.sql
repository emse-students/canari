-- Migration 063: why the inviter refused a roster seat's KeyPackage (2026-12-07).
--
-- `addMembersBulk` classifies every KeyPackage it refuses, in Rust, from the openmls error VARIANT
-- (`SkippedKeyPackageReason`), but that reason lived only in the inviter's console. The hourly
-- `reportStrandedDeviceMemberships` could name a seat with no Welcome and never say whether the
-- package had expired, carried a bad signature or named another device. The inviter now reports the
-- reason after the Add (`POST mls/invitations/skipped`) and this column holds it for the seat.
--
-- Additive: one nullable column, no backfill (a seat from before is simply unclassified), nothing
-- rewritten or dropped. Idempotent: IF NOT EXISTS. Reversible: `DROP COLUMN "skippedReason"`.
-- Read only while `status = 'pending'`; cleared by the promotion and by the demotion.
SET lock_timeout = '5s';

ALTER TABLE dm_device_group_memberships
  ADD COLUMN IF NOT EXISTS "skippedReason" varchar(40);
