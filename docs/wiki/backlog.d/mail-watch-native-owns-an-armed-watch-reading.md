## Reading owed - The Mi 9T reading of the native watcher owning an armed mail watch is owed

target: 1.10.1

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

Built 2026-11-30: on Android a backgrounded page never watches. With "remember" ticked and the
switch on, the page arms the sealed copy and hands the watch to the native watcher at once, which
runs it with the app open and in the background alike; with "remember" unticked the page watches on
screen only and the switch's hint says background alerts need "remember"
([mail-client-transport](../mail-client-transport.md#android-the-sealed-copy-decides-who-watches-184-alpha6)).
Measured on 1.8.4-alpha.6: a page watch in the background hung on its delta until the app returned.

**Closing reading (Mi 9T).** Switch on, "remember" ticked, app open: `the watch is handed to the
native watcher`, then `Resume in OFF` and `native run N started`, and no page `watching for new mail`.
HOME: nothing changes hands (no `stop:`, no `claim`). From another mailbox send one mail: one
notification within seconds, the app in the background. Back to the foreground: the native run is
not stopped and the same mail is NOT notified again. On the Mail tab, a new mail posts nothing
(`the Mail tab is on screen, nothing posted`). Then sign in with "remember" unticked: the hint says
alerts come only while Canari is open, the page watches on screen (`claim`, `watching for new mail`)
and stops at HOME.
Throughout, `adb logcat -s MailWatchService MailWatchBridge NativeMailWatcher`: no double
`startForegroundService(Resume)` (one `Resume in OFF` per hand-over or return on screen, never two
back to back) and no foreground-service timeout (`ForegroundServiceDidNotStartInTimeException` or
`did not then call Service.startForeground`). Force-stop then reopen: `the native watch resumes` once.
