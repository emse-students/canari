## P3 - Reading owed - A start command pending at a Recents swipe resumes the mail watch (`ResumeLost`)

target: 1.10.1

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

Read on the Mi 9T, `1.9.0-alpha.5`, 2026-12-06 ([sitting](../device-verification.md#the-readings-of-2026-12-06-190-alpha5-100900005-native-sqlite-354-the-boot-pull-the-mention-list-a-swipe-from-recents-the-media-sessions)): after three swipes from Recents every new process logged `Resume in OFF (armed=true, suspended=false) -> EnterForeground` and the native run restarted, so the property of #4507 holds. What was not produced is the line that names its other branch, `PageGone in OFF ... -> ResumeLost` ([mechanism](../mail-client-transport.md)): it needs a start command still pending when the process is killed.

**The reading that deletes this entry**: kill the process with a start command pending (swipe at once after a hand-over), then read `PageGone in OFF ... -> ResumeLost` and the native run restarting, with a copy sealed.
