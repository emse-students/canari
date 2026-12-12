## Reading owed - The admin queue badges and notices, owed on both phones (a reading for 1.7.1; owner, 2026-11-18)

target: 1.10.1
reading-bucket: D
reading-when: now
reading-fixtures: Mi 9T account with a TEMPORARY global admin grant, W5 as MODERATE-one-BDE account, iPhone account holding the global role, a filing web seat
reading-procedure: Steps 1-3 on the Mi 9T with the temporary grant, then step 4/5 with a MODERATE-one-BDE-only account (a second account reports a post in that BDE); PASS = badge rises with no reload, a report outside its spaces moves nothing, no push, no corrections badge. Revoke the grants afterwards.

_2026-12-12: owner rule (b) ([decisions](../decisions/2026-12-12/readings-the-owner-counts-as-done.md)): the iPhone dashboard half (a web screen) is dropped; the Mi 9T half stays._

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: restored; the lead takes this reading on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._

_2026-11-27: moved to 1.8.3 when 1.8.2 shipped._

_2026-11-25: moved to 1.8.2 when 1.8.1 shipped._

_2026-11-22: moved to 1.8.0 when 1.7.3 shipped._

_2026-11-20: moved to 1.7.2 when 1.7.1 shipped._

_2026-11-20: moved to 1.7.3 when 1.7.2 shipped._

_2026-11-19, sitting [S9](../device-verification.md#the-phone-readings-of-2026-11-19-s9-171-alpha3) on `1.7.1-alpha.3`: **only the static counts were read, on the Mi 9T.** The agenda queue's `2` showed on the queue row, the dashboard's Administration row and the dashboard tab ("2 en attente"), with no corrections or reports badge while those queues were empty. Steps 1-5 need a second client filing items and were not taken._

Built: a count of pending items on the Administration row of the dashboard, on the dashboard place of
the bottom bar and the sidebar, and on each admin queue's row (profile corrections, moderation
reports, agenda), from `GET /api/moderation/admin-queues`; and a bell row plus a push to every global
admin when a profile correction is filed or a subject no notice still covers is reported, cleared for
every admin once one handles it
([admin](../frontend/modules/admin.md#pending-counts-and-the-admin-notices-owner-2026-11-18)).

The reading that closes it, on a `1.7.1` pre-release, the Mi 9T and the iPhone 12 each signed in as a
global admin of dev, a test account filing the items:

1. A test account files a profile correction: the admin phone rings a push reading "Demande de
   correction de profil" (no name), its tap opens `/admin/profile-corrections`; the bell shows the
   row; the dashboard tab, the dashboard's Administration row and the queue's row show `1`.
2. The other admin phone applies (or refuses) it: on the first phone, left open on the dashboard, the
   badges drop within a few seconds with no action on that phone (the `admin.queues.changed` frame,
   no timer); the bell row is gone at its next load. Then background the first phone, file and
   answer another correction from the second, and bring the first back: its badges are right on
   return. On a computer, with two tabs of the web app open, the badges move in BOTH tabs.
3. A test account reports a post twice from two accounts: ONE push and ONE bell row; dismissing both
   reports clears them.
4. A test account reports a post in a BDE moderator's space while that moderator's phone is open:
   its moderation badge rises without a reload; a report outside its spaces moves nothing on it.
5. A BDE moderator account (no global admin) sees the moderation badge for its own spaces' reports
   only, no push, and no corrections badge.

_2026-11-19, sitting [S10](../device-verification.md#the-phone-readings-of-2026-11-19-s10-171-alpha3) on `1.7.1-alpha.3`: **steps 1, 2 and 3 PASSED; steps 4 and 5 are owed.** Steps 4 and 5 need a test account that moderates one space and is not a global admin. None of the four has that role. The reading needs one granted on dev for its duration. Details are in the sitting. The page open on `/admin/profile-corrections` does not take in a new correction until "Rafraîchir" is pressed (the badges do). Pushes already on a lock screen stay there, as [admin](../frontend/modules/admin.md#pending-counts-and-the-admin-notices-owner-2026-11-18) states._

**2026-11-30, `1.8.4-alpha.6` (Mi 9T): NOT taken, the bench phone is not an admin.** The owner account on the Mi 9T answers `[dashboard] probes settled {"mayOpenAdmin":false,"isReviewer":false,"n":1}` and its dashboard has no Administration row, so none of steps 1 to 5 can be read on it (it is a Bureau member of the test association "Club d'Echecs Fictif" only). The reading needs a global admin account of dev on the phone, or the phone's account granted the admin role on dev for the sitting.

**2026-12-02, `1.8.5-alpha.5` on dev, web (the dashboard dot means NEW, migrations 192 and 193), [sitting](../device-verification.md#the-web-and-dev-readings-of-2026-12-02-185-alpha5-migrations-192-and-193-the-dashboard-dot-the-mail-relay-tag-the-minesweeper-lesson-at-a-130-percent-zoom): PASS on the web, the phones stay owed.** The dot of the dashboard place lights for the unseen agenda items and reports only (`6 en attente` with 2 + 4 pending, none seen), `POST /api/moderation/admin-queues/:queue/seen` marks what it is given and the dot follows on the same account's open page with no reload (the `admin.queues.changed` frame), a marker survives a reload, a report filed afterwards relights it (`1 en attente`) while the counts on the hub rows stay the whole queue, and an item leaving its queue (a dismissed report: both markers; validated, reopened and deleted events and reports, in a rolled-back transaction) takes its markers with it. Past 50 pending reports the page draws and marks 50 (`saw moderation: 50 listed, 50 newly seen`), the dot stays lit for the rest and one handled report lets the next one be drawn. A member with no tier gets `{counts: {}}`, a moderator with no agenda gets no agenda key, and both get a 403 for a queue they cannot open. The phones' half (steps 1 to 5 on the two phones with a global admin of dev, and the second phone dropping its dot without being opened) is unchanged.

**2026-12-02, `1.8.5-alpha.5` (web, #4361 "the dot means new")** ([readings](../device-verification.md#the-phone-readings-of-2026-12-02-morning-185-alpha5-video-metadata-the-admin-dot-the-solved-minesweeper-summary-the-iphone-push)): viewing the agenda page and the reports tab puts the dashboard dot out while the counts stay; a report filed while the tab is open relights it within 3 s and the list marks it on "Rafraichir"; the seen state is per account and shared by two sessions of one account. **Not read, and why**: the dot on the Mi 9T (its account is no global admin) and on the iPhone 12 (alpha.3 predates #4361), the non-validator case (no such account on the bench), and a moved event date relighting it.


_2026-12-03, `1.8.5-alpha.6` on the iPhone 12 ([sitting](../device-verification.md#the-iphone-readings-of-2026-12-03-185-alpha3-after-a-night-then-testflight-185-alpha6-the-overnight-send-the-video-metadata-the-admin-dot-a-push)): the account holds the global role (Administration, "8 pending", agenda 2 and reports 6) and the dashboard tab drew no dot once the queues had been seen, with the counts kept on the rows. The relight on a new report while the app is open was not taken._

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. Seat a bench phone (Mi 9T) on a dev account granted the global admin role for the sitting (revoked after, reversible, dev only); the iPhone 12 likewise on the account that already holds it. Re-read steps 1 and 2 above with a web seat filing the correction.
2. Step 4 and 5: grant a test account MODERATE in one dev BDE only (no global role) on the Mi 9T; a second account reports a post in that BDE's space. PASS: the moderation badge rises with no reload, a report outside its spaces moves nothing, no push, no corrections badge.
3. Relight on the iPhone 12 (app open on the dashboard): a web seat files a report; PASS: the dot relights within a few seconds and the counts stay on the rows.
4. Revoke the grants, write the sitting into device-verification, delete the entry.
