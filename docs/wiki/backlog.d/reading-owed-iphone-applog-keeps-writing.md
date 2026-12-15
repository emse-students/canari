## P2 - Reading owed - iPhone in-app log keeps writing after a failed write

target: 1.10.3
reading-bucket: E
reading-when: next-alpha
reading-fixtures: bench iPhone 12 signed in on dev with the alpha installed
reading-procedure: use the app normally for 30 minutes including a long video pick and publish, then pull the in-app log (`tools/ios-device/applog.mjs`) after a home press; PASS = the log holds lines up to the last minute of use (no stop), and any `[APPLOG] the in-app log is no longer written to disk` line is followed by `written to disk again`.

**Built** (this pull request, [mobile](../frontend/mobile.md#the-in-app-log)): a failed write on screen no longer ends the ring's writer for the session. The cause of the 2026-12-15 stall (ring stopped at 07:57:56) is read from the code and the evidence, not reproduced on the phone, so the reading is what confirms it; a write that never settles is the other candidate and is not covered.
