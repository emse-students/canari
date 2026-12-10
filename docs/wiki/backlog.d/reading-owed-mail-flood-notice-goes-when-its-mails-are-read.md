## Reading owed - the Android mail flood notice goes once its mails are read elsewhere (2026-12-05)

target: 1.10.1

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

**Built and JVM-tested, never seen on a device** ([the flood notice is one group on the list](../mail-client-transport.md#a-notice-goes-when-its-mail-is-read-2026-12-01)). Beyond five new mails at once the native watch posts ONE notice, "N nouveaux mails" (`canari_mail_summary`); its mails' ids are now kept on the shown list as one `flood` group, rechecked with the single notices, and the flood notice is cancelled once none of them is still unread in the inbox.

**What to read, on the Mi 9T** (a build carrying this change, the mail switch on with "remember" ticked, the app in the background; only `dumpsys notification` for `fr.emse.canari` and the Canari pid's logcat):

1. Send six mails at once to the test account: ONE flood notice shows (`summary of 6 new mails posted (listed=true)`).
2. Read five of them in the school webmail: the notice stays (`recheck: checked 6, cancelled 5`, no flood line).
3. Read the sixth: the logcat says `the flood notice of 6 cancelled: none of its mails is unread in the inbox`, and `dumpsys notification` holds no `tag=canari_mail_summary` record.
4. Again six mails, then swipe the flood notice away: `the flood notice dismissed by the reader: its 6 mail(s) left the list`, and the next recheck no longer names them.

**What closes it**: items 1 to 4 pass on the Mi 9T.

**2026-12-06, `1.9.0-alpha.6`, Mi 9T (the owner's mail session): items 1, 2 and 3 PASS.** Item 1: Wi-Fi off, 6 mails sent, Wi-Fi on; then `delta: 6 above the cursor`, `6 new mails - one summary notice`, `summary of 6 new mails posted`. Item 2: five read, the notice stayed. Item 3: the sixth read and the notice went; the line is the `MailShownNotices` one, now `the flood notice cancelled: none of its mails is unread in the inbox (it stood for N still listed, the last ones read)` (N is what the list still held, not the original 6), beside the recheck line that says `group summary cancelled`. **Still owed:** item 4.
