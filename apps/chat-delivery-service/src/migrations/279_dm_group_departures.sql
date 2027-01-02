-- A SELF-LEAVE WHOSE `memberLeft` NOTICE MAY HAVE BEEN LOST (RM-8, owner 2027-01-02).
--
-- A leave made while the link is down cannot send its signed notice later: the leave drops the state
-- that would encrypt it. This table is the server-side fact every remaining member draws the "X left"
-- line from, under the notice's own message id (so a member who did receive it draws nothing twice).
-- Written by `removeGroupMember` for a self-removal only; deleted with the group and the account.
--
-- Plainly additive: a new table nothing else reads. Safe to re-run.
CREATE TABLE IF NOT EXISTS "dm_group_departures" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "groupId" uuid NOT NULL,
  "userId" character varying(255) NOT NULL,
  "noticeId" uuid NOT NULL,
  "leftAt" TIMESTAMP NOT NULL DEFAULT now(),
  CONSTRAINT "PK_dm_group_departures" PRIMARY KEY ("id"),
  CONSTRAINT "UQ_dm_group_departures_notice" UNIQUE ("groupId", "noticeId")
);
