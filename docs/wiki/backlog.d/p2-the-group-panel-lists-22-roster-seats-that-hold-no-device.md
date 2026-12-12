## P2 - Reading owed - The group panel lists 22 roster seats that hold no device (18 are departed people, 4 are a join that never completed; counted on production 2026-11-14)

target: 1.10.1
reading-bucket: C
reading-also: D
reading-when: now
reading-fixtures: a dev group with a member whose device row is removed (dev-only reversible write, allowlist), web seat + Mi 9T
reading-procedure: Only what is left of the 2026-12-11 procedure: the Mi 9T look of the dimmed row and the "En cours d'ajout" badge of a fresh Add awaiting its Welcome (the live client promoted the pending rows before the web badge could be seen).

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: restored; the lead takes this reading on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-11-22: moved to 1.8.0 when 1.7.3 shipped._

_2026-11-20: moved to 1.7.3 when 1.7.2 shipped._

**Decided by the owner, 2026-11-19:** a seat whose user holds no active device in the group is SHOWN
GREYED with "aucun appareil actif" (Paraglide), never hidden and never removed: the person may come back,
and the panel shows the truth (principle 2 of the [charter](../../principes.md)). Both populations below
take the same display; nothing is deleted ([decisions](../decisions/owner-decisions-of-2026-11-19.md)).

_2026-11-17: moved to 1.7.1 by the owner's 2026-11-17 scope cut ([decisions](../decisions/owner-decisions-of-2026-11-17.md))._

**What is built:** the pre-038 link seats the group panel would list as members (found 2026-10-25; the group panel reads `user-members` and drops only `awaitingAdmission` seats)

**Counted on production 2026-11-14, read-only: 22, not 0.** 22 roster seats (of 770 not awaiting)
hold no `active` or admitted device of their user in their group, 18 of them no device row at all;
18 users, 18 groups, 21 of the 22 joined before 2026-10-24 and one in November. Only 3 of the 22
belong to a user with an active device elsewhere: most are people whose devices are all gone (the
orphan passes revoked hundreds), not link seats from before 038. So the backfill this entry names
would be the wrong repair for most of them: separate the two populations first (a seat whose user
has no device anywhere is a departed device, not a link seat), then decide.

**The 22 split, 2026-11-14 (read-only):** of the 770 seats not awaiting (0 are flagged
awaiting today), 22 hold no active device of their user in their group:

| Population | Seats | Users | What it is |
| --- | --- | --- | --- |
| No `dm_device_group_memberships` row at all in the group, and the user holds NO KeyPackage device anywhere | 18 | 16 | a departed person's seat (17 joined before 2026-10-24, 1 on 2026-11-01); 11 of the 18 sit in 2-member conversations |
| A row exists, all `pending`, none kicked; the user holds a device | 4 | 1-2 | pending rows from 2026-10-14 (3 of the 4 seats belong to a user with an active device in other groups) |

Neither is a pre-038 link seat of a user who still has devices: the 18 are people with no device left
(the orphan passes revoked hundreds), so a backfill would add devices to nobody; the 4 are pending rows,
a join that never completed. Dev has 0 of 14. The repair, if any (drop the 18
roster seats, or leave them), is the owner's decision; nothing was written.

**Triage 2026-11-14 - the reading is DONE, the finding is the entry.** The count the reading asked for read 22, not 0, and the split above shows the repair the old text named (a backfill of devices) is wrong for both populations. What is left is a decision and a fix, not a measurement: (1) the 18 seats of people with no device anywhere are departed seats the group panel (`user-members`, which drops only `awaitingAdmission`) still lists as members - drop them from the panel's list, or reap the seats, owner's call on which (nothing was written); (2) the 4 pending rows from 2026-10-14 are a join that never completed - find why before touching them. Read-only first step: the same split on every estate, then the panel's own filter.

**The owner's decision and what was done (2026-11-15 to 2026-11-17).** The owner (asked twice; the
first answer had not been written here): *delete the departed seats in production - "au pire ils
seront reinvites"*; a departed seat in a 1:1 takes its conversation with it; the 4 pending rows are
explained before anything touches them. Carried out:

- **2026-11-15:** 7 departed seats deleted.
- **2026-11-17:** of the 18, only 8 departed seats were left - the 7 above, and 2 people had come back
  (a device again). 6 of them were 1:1 conversations and 1 an empty named group: all 7 tombstoned
  through the product's own tombstone path (the MLS-safe path a deletion by a member takes), rehearsed
  on dev first, the rows backed up and the ids held in an allowlist, one transaction. The last one, a
  1:1 whose other seat is a pending further device, was tombstoned the same day by the owner's own
  session. **Departed seats left: 0.** The backups and the ids are in the private operations folder,
  never here.

**What is left: the panel, not the data.** 6 seats remain that hold no device without being
departed people (a user with a device elsewhere, or a pending join). The proposal, open: the group
panel shows such a member muted with "aucun appareil actif" (a `hasDevice` flag on the
`user-members` answer), and nothing reaps a seat automatically - a person with no device in a
conversation may still come back to it. The 4 pending rows of 2026-10-14 are still to be explained.

_2026-12-02: the panel half is BUILT (merged, #4374): `user-members` answers `hasDevice` (an `active` `dm_device_group_memberships` row of the user in the group), `fetchGroupRosterView` carries the seats without one beside the roster, and the panel greys them with "Aucun appareil actif" (`data-member-no-device`), never hidden, remove control kept. A server older than the field mutes nobody. No migration, nothing deleted. **Known edge, by the decision's letter:** a person just added, whose device has not yet opened its Welcome, also reads "no active device" until it does - true, since nothing can be delivered to them yet. **Still owed:** the 4 pending rows of 2026-10-14 explained (a read on production, then the cause); a reading on the next alpha (a departed seat greyed on the bench)._

_2026-12-02, after review: the field is `deviceState: 'active' | 'joining' | 'none'`, not a boolean. A `pending` `dm_device_group_memberships` row that is not kicked is a device whose Welcome is not opened yet (`addGroupMember` and `registerDevice` insert it, `sendWelcome` and `activateDeviceMembership` promote it): that seat is `joining`, labelled "En cours d'ajout" and NOT muted, so a fresh Add never reads "no device" (the previous line's "known edge" is withdrawn). Only `none` (no row, or only kicked ones) is muted, name and avatar dimmed with the muted text token, the remove control left at full contrast and linked to the badge by `aria-describedby`. User ids are compared without case; the log counts admitted seats only. **Staleness:** no frame tells another client that a peer's device opened its Welcome, so the roster is re-read (fresh) whenever a side panel opens, on selection, and after the member's own Add, admission or Remove - never on a timer; a panel left open shows the state of its opening. **Principle 1 (your messages are yours):** co-members can now infer that a member has no working device in this conversation; it is the state of a seat in a group they already share, nothing about other conversations, and the person stays listed and addable._

_2026-12-02, the 4 pending rows EXPLAINED (read-only production read, one `BEGIN READ ONLY ... ROLLBACK`, aggregates only):_ **they no longer exist, and the mechanism that removed them is the designed one.** `STALE_PENDING_INVITATION_MS` (14 days, `retention.constants.ts`) deletes a `pending` device row whose Welcome never opened; today production holds 22 `pending` rows in all, the oldest from 2026-11-20, none kicked, none older than 14 days, so a row of 2026-10-14 was reaped on or before 2026-10-28. They were rows the flow `addGroupMember` / `registerDevice` writes (a device enrolled in a group, `pending`, until `sendWelcome` / `activateDeviceMembership` promotes it); they stayed pending because that device never opened the Welcome in 14 days, and nothing kicked them (`kickedAt` empty). Today's population of "a seat with device rows, none active" is 4 seats / 4 users / 3 groups, every row created between 2026-11-23 and 2026-12-02, so each is a live Add still waiting for its Welcome (in the panel: `joining`), and 7 of the 8 device rows belong to a device that holds an `active` row in other groups and still has its KeyPackage (a device that is alive and simply has not opened this group yet). A seat with NO device row at all: 0 on production today (the `none` state of the panel is empty there). Nothing to repair, nothing written; what stays is the panel's reading on the next alpha.

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. Dev, the latest pre-release: build a group with a test account whose device holds no active row in it (a seat with no device row, e.g. a device removed from the group); production holds 0 such seats today, so dev needs this fixture. Open the group panel on the web and on the Mi 9T.
2. PASS: that member is dimmed with "Aucun appareil actif" (`data-member-no-device`), still listed, the remove control kept at full contrast.
3. A fresh Add whose Welcome is not opened yet reads "En cours d'ajout" and is NOT dimmed; once the device opens the Welcome and the panel is reopened the seat reads normal.
4. A server older than the field mutes nobody (dev serves the new one): no seat dimmed on an unrelated group.

**Taken on dev, 2026-12-12.** Web taken on dev: a member whose device row was removed shows `data-member-no-device`, stays listed, the remove control stays enabled; a two-member control group shows no badge; the API lists the pending rows as joining. Verdicts: [device-readings-1-10-1-web-fixtures-2](../device-readings-1-10-1-web-fixtures-2.md).
