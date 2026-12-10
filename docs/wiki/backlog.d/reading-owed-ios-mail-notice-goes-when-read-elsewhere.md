## Reading owed - an iPhone school-mail notice goes when the mail is read elsewhere (2026-12-05)

target: 1.10.1

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

**Built, tested against `FakeZimbra`, compiled in CI, never seen on a device** ([iOS: the same list and recheck, in the page](../mail-client-transport.md#a-notice-goes-when-its-mail-is-read-2026-12-01)). The page's watcher now lists the ids of the notices it posts in `mail_watch/page_shown_<id>.json` (before posting) and rechecks exactly those, in one `SearchRequest` (`inid:"2" item:{...}`, Android's query), before every read of the delta: a run's start, each wake that reports a change, each background refresh. A listed mail no longer unread in the inbox has its notice removed through the plugin's `removeActive`, by the id it was posted under.

**What to read, on the bench iPhone** (a build carrying this change, the mail switch on with "remember" ticked; only Canari's own log lines through `pymobiledevice3 syslog live` - never a body or a subject):

1. **In the foreground, another tab on screen**: send one mail to the test account; its notice shows. Read that mail in the school webmail. At the next wake the log says `recheck: checked 1, 1 (...) read, deleted or moved - 1 notice(s) taken down`, and the notice leaves the Notification Center. No `ERROR: recheck` line.
2. **In the background**: send one mail, leave the app, wait for its notice (a `background refresh: done` line); read the mail in the webmail; bring the app back on screen. The run's start rechecks and the notice goes.
3. **A flood**: send six mails at once; ONE "6 nouveaux mails" notice shows. Read five in the webmail: it stays. Read the sixth: it goes.
4. **The switch off**: with one notice shown, turn the mail notifications switch off. The notice goes (`the shown list goes: 1 notice(s) taken down`).
5. **The Canari sign-out**: with one notice shown, sign out of Canari. The notice goes (`the mail client ended: 1 shown notice(s) taken down`).

**The background refresh's cost**: with anything listed, each `BGAppRefreshTask` run sends ONE more SOAP round trip (the recheck's search) before the delta. Read in item 2 that the run still ends `background refresh: done` within the system's budget.

**What closes it**: items 1, 3, 4 and 5 pass; item 2 when the system grants a background refresh in the window (it is best effort, and its absence is not a failure of this change).
