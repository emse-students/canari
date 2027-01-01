-- WHEN A FURTHER DEVICE OF A MEMBER LAST ASKED FOR ITS ADMISSION, written by that ask and by nothing else.
--
-- The hourly stranded report (`reportStrandedDeviceMemberships`) counts a `pending` seat with no
-- Welcome, no kick and no admission as a seat that was "never added". A further device of a member
-- waiting for one of that member's devices to come online wears the very same footprint, so the
-- count could not be read as defects. The device already knows which it is (its served tree holds
-- a leaf of its account and none of its own) and says so on the ask it puts (`selfJoinIfNobody`);
-- this column keeps the last such ask per seat so the report can count the waiting apart.
--
-- NULL on every existing row and on any seat that never sent such an ask: those stay in the report.
-- Cleared by every writer that moves the seat past the wait (promotion, admission, demotion), as
-- `skippedReason` is.
-- The table is read by every membership check: give up rather than queue behind a long transaction
-- (an ALTER takes ACCESS EXCLUSIVE), and fail the deploy loudly. Safe to re-run.
SET lock_timeout = '5s';

ALTER TABLE dm_device_group_memberships
  ADD COLUMN IF NOT EXISTS "furtherDeviceAskedAt" timestamptz;
