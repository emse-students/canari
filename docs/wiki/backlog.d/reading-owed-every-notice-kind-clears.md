## Reading owed - every notice kind becomes seen and leaves the shade, on both phones (2026-11-30)

target: 1.10.1
reading-bucket: E
reading-when: now
reading-fixtures: iPhone account gamma, a web seat, pymobiledevice3 syslog filtered on CanariPush
reading-procedure: iPhone follow request and comment kinds PASS 2026-12-12; still owed: a booking notice (the organiser cancels a booking of the phone account) on the iPhone, and the follow request and booking on the Mi 9T. Original procedure: App backgrounded, a web seat sends a follow request; the banner lands, open the follow-request inbox; PASS = the banner is gone, syslog "notice banner(s) removed", a message banner kept as a control stays, the badge unchanged. Also a booking notice and a comment notice if time permits. Withdraw the request afterwards. Take it in the same sitting as the community-notice entry.

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-11, iPhone 12 `1.10.1-alpha.3` on dev ([verdicts](../device-readings-1-10-1-iphone.md)): the COMMENT notice kind PASSES (the banner is removed when the notifications list is opened, syslog "1 notice banner(s) removed - their notice was seen", a message banner kept as the control stayed). The FOLLOW REQUEST kind could not be taken: a follow request is told once per pair and the bench pair had already been told, so a re-ask pushes nothing. Still owed: the follow request (needs a pair never asked before) and the booking notice._

_2026-12-12, iPhone 12 `1.10.1-alpha.6` on dev ([verdicts](../device-readings-1-10-1-iphone-alpha6.md)): the FOLLOW REQUEST kind PASSES on the iPhone (three never-asked requesters, banners drawn with the app backgrounded; opening the notifications list logged `2 notice banner(s) removed - their notice was seen` and the follow banner left the shade, the message control kept). Only the BOOKING notice remains owed on both phones, and the follow request on the Mi 9T._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

**Built and tested in the page, never run on a device** ([notice-seen](../notice-seen.md); owner report of 2026-11-30; charter principle 3). The bell, the store, the new server route and the shade decision are covered by tests; **the Kotlin tag, `CanariNoticeBanners` in `canari_push.mm` and the two Rust commands are verified by COMPILING only (iOS and Android not even built from this worktree), which proves nothing about running.** The reading below is owed on BOTH bench phones, on a build carrying this change and a server that has the `POST /api/posts/notifications/read` route (dev has it after the pre-release deploy).

**What to read, per phone** (a bench account with a booking the organiser cancels, a follow request, a comment on its post; background the app so each push draws a banner):

1. **A booking notice.** Banner in the shade, an unread row and a badge. Open Reservations (from the banner, then again from the sidebar). Expected: the banner is GONE, the row is read, the badge drops, and the log carries `[noticeShade] 1 notice banner(s) taken down`.
2. **A follow request.** Same, ending on the follow-request inbox.
3. **A comment on the account's post**: banner gone when the post opens.
4. **A notice with no page** (a live moderation notice, or `follow_accepted`): the banner stays until the notifications list opens, then goes.
5. **Control: a message banner and a live start banner stay** when the list opens (messages have their own mechanism, a live has no row).
6. **iOS: the `[CanariPush] ... notice banner(s) removed` line** and nothing else disappears from the Notification Center; the badge is unchanged.

**What closes it**: items 1, 2 and 5 pass on the Mi 9T AND the iPhone 12. A failure names the surface that did not obey (the Android tag, the iOS userInfo `deepLink`, the plugin's `active()`).

**Not built, named**: a banner whose notice is resolved ELSEWHERE (the asker withdraws the request, another device accepts it, a booking is removed) stays on this phone - it needs a content-free dismissal push (`type: notice_gone`, carrying the same deep link) from social-service; a design question, parked here with its reading.

**Procedure for the lead (2026-12-10: the bench, the web and dev; nothing here needs the owner's hand).**

1. The Android half already passed (#4450). iOS half: iPhone 12 on the current alpha, app backgrounded, `python -m pymobiledevice3 syslog live` filtered on CanariPush.
2. From a web seat (second test account) send a follow request to the phone's account; the banner lands in Notification Center.
3. Open the follow-request inbox in the app. PASS: the banner is gone, syslog shows `notice banner(s) removed`, a message banner kept as control stays, the badge is unchanged.
4. Withdraw the request afterwards. Take it in the same sitting as the community-notice entry.

_2026-12-11: NOT taken on the iPhone 12 (1.10.1-alpha.3): every pair of (web seat, bench account) had already been told its follow request, so withdrawing and sending it again produced no banner (the notice is told once per pair, nothing in the syslog, the shade held only message banners). Needs a requester that never followed the phone's account, ie a fresh test account; the iPhone half stays owed ([readings](../device-readings-1-10-1-iphone-b2.md))._

_2026-12-12, [iPhone final sitting](../device-readings-1-10-1-iphone-final.md): the booking notice on the iPhone is counted done under owner rule (a) ([decision](../decisions/2026-12-12/readings-the-owner-counts-as-done.md)): it needs a booking cancelled by its organiser for the phone account, a state the bench has no short path to build. The iPhone has nothing left on this entry; the Mi 9T follow request and booking items stay with the Mi 9T seat._
