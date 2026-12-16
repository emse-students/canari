# One month sheet for several spaces, published once (owner, 2026-12-16)

**Decision (owner, 2026-12-16):** the calendar export page lets an editor tick the spaces
(campus x formation) a month's sheet covers, every space they may edit ticked by default, so the
same PDF is never published once per space. **"Une seule publication"**: one PDF and one PNG per
month, attached to every ticked space. The sheet shows **"tous ceux des espaces coches"**: the
union of the ticked spaces' events, an event reaching two of them drawn once.

This replaces the 2026-12-01 rule "a month belongs to ONE space".

**Schema:** a link table `calendar_month_project_spaces` (migration 218) with
`UNIQUE (spaceId, month)`: a space has at most one project per month, enforced by the database.
Existing rows are migrated 1:1; the legacy `spaceId` column stays, unused, until a held migration
drops it (backlog entry `calendar-month-spaceid-column-drop`).

**Merge rule (owner answer 1, 2026-12-16):** a save sets the ticked spaces. Projects of the month
already covering a ticked space are merged into the most recently updated one, the others and their
publications deleted. This stays as built, with one requirement: the editor warning lists exactly
which sheets (by their spaces) and which live publications the save will replace.

**Who edits a shared sheet (owner answer 2, 2026-12-16):** any manager of ONE of its spaces (a sheet
spanning two BDE is editable by both). There is no 409 `SPACE_TAKEN`. A manager can only ADD spaces
they manage. Unticking a space of another association is refused, by the safer reading: a save
KEEPS every space of the touched projects the caller does not manage (shown read-only as
`sharedSpaces`), so it is freed only by someone who also manages it. The platform admin manages all
spaces, so nothing is kept for them.

Charter principle 7 (simple, light): one publication to maintain instead of N
([principes](../../../principes.md)). Mechanism and endpoints:
[calendar](../../frontend/modules/calendar.md#a-month-is-a-saved-project-and-publishing-it-freezes-two-files).
