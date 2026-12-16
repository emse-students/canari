# One month sheet for several spaces, published once (owner, 2026-12-16)

**Decision (owner, 2026-12-16):** the calendar export page lets an editor tick the spaces
(campus x formation) a month's sheet covers, every space they may edit ticked by default, so the
same PDF is never published once per space. **"Une seule publication"**: one PDF and one PNG per
month, attached to every ticked space. The sheet shows **"tous ceux des espaces coches"**: the
union of the ticked spaces' events, an event reaching two of them drawn once.

This replaces the 2026-12-01 rule "a month belongs to ONE space".

**Schema:** a link table `calendar_month_project_spaces` (migration 217) with
`UNIQUE (spaceId, month)`: a space has at most one project per month, enforced by the database.
Existing rows are migrated 1:1; the legacy `spaceId` column stays, unused, until a held migration
drops it (backlog entry `calendar-month-spaceid-column-drop`).

**Merge rule:** a save sets exactly the ticked spaces. Projects of the month already covering a
ticked space are merged into the most recently updated one, the others and their publications
deleted; the editor says how many before the save. A BDE cannot merge or shrink a project covering
a space it does not manage (409 `SPACE_TAKEN`); the platform admin can.

Charter principle 7 (simple, light): one publication to maintain instead of N
([principes](../../../principes.md)). Mechanism and endpoints:
[calendar](../../frontend/modules/calendar.md#a-month-is-a-saved-project-and-publishing-it-freezes-two-files).
