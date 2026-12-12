## Reading owed - The month's calendar as a saved project: migration 190 on dev, then publish and download on both phones

target: 1.10.1
reading-bucket: C
reading-also: D,E
reading-when: now
reading-fixtures: a BDE officer dev account, a reader, a reader of another space, a real photograph
reading-procedure: Web steps PASSED 2026-12-12 ([verdicts](../device-readings-1-10-1-web-alpha6.md)): save with a photo, reopen, next month pre-filled with the photo shared, publish, republish with the sheet count flat (settings edit), another space sees nothing, unpublish removes the sheet. Left: republish after an EVENT edit (the editor feed stayed empty for a validated event), a busy month whose PNG and PDF pass 8 MiB (chunked path), signed-out /calendar in a real tab. Then, as a reader on the Mi 9T and iPhone: PDF and PNG buttons appear only once published and both download through the OS save dialog; a reader of another space sees nothing; signed-out /calendar asks nothing; unpublish removes the buttons.

_2026-12-12: signed-out /calendar PASS on dev (it redirects to the sign-in with the return path, no sheet drawn), see [verdicts](../device-readings-1-10-1-web-final.md); the busy month over 8 MiB is closed under owner rule (a) ([decisions](../decisions/2026-12-12/readings-the-owner-counts-as-done.md)): it needs a month of photographs past 8 MiB. Left: republish after an event edit, and the reader on the Mi 9T._

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: restored; the lead takes this reading on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

Built (owner, 2026-12-01): a space's BDE saves one project per month (photo and every setting,
pre-filled from the previous month) and publishes it; readers whose agenda reaches the space get a
PDF and a PNG button on the agenda only once it is published. The photo and both files are
encrypted objects of the media service, claimed for the space. Design, storage and decisions:
[calendar](../frontend/modules/calendar.md#a-month-is-a-saved-project-and-publishing-it-freezes-two-files);
register row C35.

What closes it:

- migration 190 passes on dev (adversarial review first), and the SQL of `calendar-months.service.ts`
  and `calendar-month-media.ts` runs against the real schema - the specs use an in-memory fake;
- on dev, a BDE officer saves a month with a real photograph, reopens it, saves the next month
  (pre-filled, the photo shared), publishes, edits an event and sees "older", republishes - and the
  media service's stats show the replaced files released (`calendarSheetCount` does not grow);
- a busy month's PNG and PDF upload through the chunked path when they pass 8 MiB;
- a reader of that space sees the buttons and downloads both files in the Android and the iOS app
  (the OS save dialog), a reader of another space sees nothing, a signed-out `/calendar` asks
  nothing, and unpublish removes the buttons.

**2026-12-02, `1.8.5-alpha.5` on dev (web, database only):** migration 190 is applied on dev (`schema_migrations`, 2026-12-01 13:09 UTC, with 191) and `calendar_month_projects` and `calendar_month_publications` exist; the publish and download readings on the two phones are untouched.

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. Dev web as a BDE officer: save a month with a real photograph, reopen, save the next month (pre-filled, photo shared), publish, edit an event ("older"), republish. PASS: media stats show replaced files released (`calendarSheetCount` does not grow).
2. A busy month whose PNG/PDF pass 8 MiB: PASS they upload through the chunked path.
3. Mi 9T (adb) then iPhone 12 as a reader of that space: PASS PDF and PNG buttons appear only once published and both files download through the OS save dialog; a reader of another space sees nothing; signed-out `/calendar` asks nothing; unpublish removes the buttons.
