## P2 - Reading owed - iPhone in-app log: the leave-screen write completes before suspension

target: 1.11.0
reading-bucket: E
reading-when: next-alpha
reading-fixtures: bench iPhone 12 signed in on dev with the alpha installed
reading-procedure: in the app, do something that logs (open a conversation, scroll the feed), press home at once, then pull the in-app log with `tools/ios-device/applog.mjs`; PASS = the lines up to the home press are on disk (the pull's last line is from before the press), and the next launch logs no `the previous session ended while on screen` warning.

**Built** (this pull request, [mobile](../frontend/mobile.md#the-in-app-log)): on iOS the leave-screen log write runs under a background task (`holdWhileLeaving`), begun before the write and ended when it settles. The 2026-12-15 loss (ring ending at 07:57:56 on the iPhone, 12 minutes of lines) is explained by batching plus the suspension cutting that write, read on a live Mi 9T and from the boot line; the native side is verified by CI compile only, so whether the hold keeps the WebContent process alive long enough is what the reading settles. A failed on-screen write also no longer ends the writer (a separate real defect, not the cause).
