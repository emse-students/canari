## Reading owed - every notice kind becomes seen and leaves the shade, on both phones (2026-11-30)

target: 1.10.1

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
