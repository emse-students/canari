## Reading owed - a school-mail notice on the Mi 9T goes when the mail is read elsewhere, within one wake-up (2026-12-01)

target: 1.10.1

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

**Built and JVM-tested, never seen on a device** ([a notice goes when its mail is read](../mail-client-transport.md#a-notice-goes-when-its-mail-is-read-2026-12-01)). On `1.8.4-alpha.8` the owner read two test mails in the school webmail and both notices stayed in the shade: nothing ever cancelled a mail notice. The native watch now keeps the ids it shows in `mail_watch/shown_<id>.json` and rechecks exactly those, in one `SearchRequest` (`inid:"2" item:{...}`), at the start of every run and at every wake-up that reports a change.

**What to read, on the Mi 9T** (a build carrying this change, the mail switch on with "remember" ticked, the app in the background; only `dumpsys notification` for `fr.emse.canari` and the Canari pid's logcat - never a body or a subject):

1. **The reading itself**: send one mail to the account; its notice shows. Read that mail in the school webmail. Within ONE wake-up (the logcat's next `the mailbox changed` line) the logcat says `recheck: checked 1, cancelled 1 (...) read, deleted or moved - summary cancelled`, and the notice and the group summary (`tag=canari_mail_group`) are gone from `dumpsys notification`. No `ERROR: recheck` line (that would mean Partage refused the `item:{...}` query form).
2. **One of two**: send two mails, read one in the webmail. Only its notice goes; the line says `summary kept`, and the other notice and the summary stay without re-alerting or re-sorting.
3. **Across a restart**: send one mail, kill the app from Recents, read the mail in the webmail, then let the watch restart (open the app once). The run's start line says `cancelled 1` and the notice goes.
4. **Dismissed and tapped**: swipe one notice away - the logcat says `notice(s) dismissed by the reader left the list`; tap another - `tapped by the reader`. The next wake's recheck no longer names either id.
5. **No lone summary after a reboot** (the review of #4338, M1): send two mails and leave them unread, reboot the phone, send a third mail, read only the third in the webmail. The logcat says `the shown list is of an earlier boot` at the first read after the reboot, the recheck says `summary cancelled`, and `dumpsys notification` holds no `tag=canari_mail_group` record.
6. **A deleted mail**: send one mail, DELETE it in the webmail (not only read it). The recheck says `cancelled 1` and the notice goes; no `ERROR: recheck` line - Partage's answer to `item:{<deleted id>}` is not a fault, and the next mail's notice is still taken down when read.
7. **No lone summary after a block**: send two mails and leave them unread, turn the app's notifications off in Android's settings, then on again; send a third mail and read only it in the webmail. The logcat says `the app's notifications blocked: ... shown list file(s) dropped` at the block, and the recheck says `summary cancelled`. Same with the "Mail" channel set to off instead.
8. **Optional - a soft reboot**: with two unread mails listed, `adb shell stop && adb shell start` (a `system_server` restart, root only), then a third mail read in the webmail. Whether `the shown list is of an earlier boot` shows (`BOOT_COUNT` moved) is unverified; a lone summary here names it.

**What closes it**: items 1 to 7 pass on the Mi 9T. A failure names the item.

**2026-12-01, `1.8.5-alpha.3`, Mi 9T (the lead, about 21:52 UTC): items 1, 2 and 6 PASS.** Item 1: logcat `recheck: checked 1, cancelled 1 ... summary cancelled`. Item 2: `checked 2, cancelled 1 ... summary kept`. Item 6 (a deleted mail): `checked 1, cancelled 1 ... summary cancelled`, no `ERROR: recheck`. **Still owed:** items 3, 4, 5 and 7 (they need mail sent to, and read or deleted in the webmail of, the owner's account, or a reboot, or the app's notifications toggled in Android's settings) and the optional item 8. The phones lane could not send mail to the account and read none; at its start the watch ran clean (`recheck: no notice shown - nothing asked`, `delta: 0 above the cursor`).

**2026-12-06, `1.9.0-alpha.6`, Mi 9T (the owner's mail session): items 1, 2 and 6 PASS.** Mail 11690 read in the webmail: at 23:23:40 the recheck reported `checked 2, cancelled 1 (11690) ... summary kept` and 11691 stayed (items 1 and 2). 11691 deleted in the webmail: at 23:24:01 `cancelled 1 (11691) ... summary cancelled`, no `ERROR: recheck` (item 6). The line now says `group summary kept|cancelled` ([why](../mail-client-transport.md#a-notice-goes-when-its-mail-is-read-2026-12-01)). **Still owed:** items 3, 4, 5, 7 and 8.
