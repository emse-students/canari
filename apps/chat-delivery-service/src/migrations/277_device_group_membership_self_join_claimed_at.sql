-- A FURTHER DEVICE THAT WAS TOLD TO LET ITSELF IN (D1 self-join) HOLDS THAT DOOR ON ITS SEAT.
--
-- When a `welcome_request` with `selfJoinIfNobody` is answered "join by yourself", the server
-- withdraws the stored ask but left the seat `pending`, which `GET mls/invitations/pending` kept
-- serving: a member connecting in that window built an Add while the device built its external
-- commit on the same epoch. The epoch gate takes one and the loser rebuilds - a race that heals.
-- This column is the durable fact that closes it: while set, the seat is in no pending list and the
-- commit gate refuses an Add of it (`admit_redundant`).
--
-- NULL on every existing row. Written only by the one-door answer, cleared by every writer that
-- moves the seat past the wait and by the device's next ask that takes another door. Inert while
-- `FURTHER_DEVICE_SELF_JOIN_OPEN` is `false`.
-- The table is read by every membership check: give up rather than queue behind a long transaction
-- (an ALTER takes ACCESS EXCLUSIVE), and fail the deploy loudly. Safe to re-run.
SET lock_timeout = '5s';

ALTER TABLE dm_device_group_memberships
  ADD COLUMN IF NOT EXISTS "selfJoinClaimedAt" timestamptz;
