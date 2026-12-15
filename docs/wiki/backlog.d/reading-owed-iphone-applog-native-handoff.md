## P2 - Reading owed - iPhone in-app log: the native hand-off lands the leave-screen lines

target: 1.11.0
reading-bucket: E
reading-when: next-alpha
reading-fixtures: bench iPhone 12 signed in on dev with the alpha installed
reading-procedure: in the app, tap through tabs (lines logged), press home at once, wait 10 s, then pull with `tools/ios-device/applog.mjs` WITHOUT relaunching; PASS REQUIRES the spill file (`applog-spill.jsonl`), pulled WITHOUT relaunching, to contain the `[LIFECYCLE]` line stamped at the home press; PASS = the pull's last lines include the leave-screen `[LIFECYCLE]` line stamped at the press (read from the spill file the tool merges), then relaunch and pull again: the same lines appear ONCE each, the log has an `[APPLOG] native hand-off folded into the log` line and no `[APPLOG]` gap or overlap warning.

**Built** (this pull request, [mobile](../frontend/mobile.md#the-in-app-log), defect: [iphone-applog-leave-write-not-landing](iphone-applog-leave-write-not-landing.md)): a leave hands the pending lines to the native process, which appends them to `applog-spill.jsonl` under the app data directory; the next boot folds them into the ring, per session only the numbers above the highest stored one. The JS side is unit tested; the Rust file store is tested in the crate; the iOS wiring is verified by CI compile only, so whether the native append lands before the WebContent suspension is what this reading settles.
