## Reading owed - Product grids: the shared size columns, built - what is still owed is a reading on dev

target: 1.10.1
reading-bucket: C
reading-when: now
reading-fixtures: a dev form editor account
reading-procedure: A form editor with two priced grids gets one SHARED COLUMN SET; PASS (a) = the editor offers to attach the other grids and editing a size in one is followed by the others; the published form as a reader draws the same sizes in every grid. Part (b), a 1.7.x app, may be dropped: record that no older APK is on the bench.

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: kept as a reading the lead takes on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._

_2026-11-27: moved to 1.8.3 when 1.8.2 shipped._

_2026-11-25: moved to 1.8.2 when 1.8.1 shipped._

Built (owner, 2026-11-21: "shared size columns for product grids", launch now): a form's priced
grids may name a SHARED COLUMN SET, so the sizes of a shop are typed once and every grid that uses
them follows ([forms](../frontend/modules/forms.md#product-grids-may-share-their-columns-owner-2026-11-21)).
No migration, no data rewrite.

Read PARTIAL on dev 2026-11-30. Left (LEAD): (a) on dev web, the editor offers to attach the other grids; (b) a 1.7.x app draws the same grids (needs an older build; may be dropped if none is installable).

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. On dev web, open a form editor holding two priced grids and give them one SHARED COLUMN SET.
2. PASS (a): the editor offers to attach the other grids to the shared set, and editing a size in one grid is followed by the others.
3. Open the published form as a reader. PASS: every grid draws the same sizes.
4. (b) A 1.7.x app drawing the same grids needs an older build: take it only if an older APK can be installed on a bench device without losing the enrolled account, otherwise record that it could not be taken.
