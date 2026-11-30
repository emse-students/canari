### Added - the next start of the Android app says how the last process ended

`ApplicationExitInfo` is read at start (Android 11+) and one `[PROCESS_EXIT]` line (reason, importance, status, instant; a warning only when the death accuses something) reaches the in-app log, so the `[APPLOG] ended while on screen` line can finally name a cause ([mobile](docs/wiki/frontend/mobile.md#how-the-last-process-ended-is-written-at-the-next-start)).
