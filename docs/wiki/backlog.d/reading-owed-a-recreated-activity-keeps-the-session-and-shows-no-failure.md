## P2 - A recreated Android activity still logs destroyed-WebView calls (session is kept)

target: 1.10.1
reading-bucket: D
reading-when: now
reading-fixtures: Mi 9T signed in on dev on the feed
reading-procedure: `adb logcat -c`, `adb shell settings put system font_scale 1.3` (then 0.85), `adb shell wm density <v>` then `wm density reset`; PASS = after each the app is back signed in with NO sign-in failure screen, at most one "message from a destroyed WebView dropped" and no cr_AwContents destroyed-WebView stack. Restore font_scale 1.0 and density.

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

**Read on the Mi 9T, 1.10.1-alpha.3, 2026-12-11: FAIL on the log criteria.** The session half passes (same pid, back on the feed, signed in, no sign-in failure screen after font_scale 1.3/1.0 and wm density 500/reset). Each recreation logged 4-5 `Ipc: message from a destroyed WebView dropped` lines (limit: one) and 3-4 `cr_AwContents: Application attempted to call on a destroyed WebView` stacks (limit: none), all from `AppPlugin.updateCallback <- AppPlugin.onWebViewHistoryChanged <- TauriActivity.onWebViewHistoryChanged <- RustWebViewClient.doUpdateVisitedHistory`.

**To build:** guard `onWebViewHistoryChanged`/`updateCallback` against a destroyed WebView and log the dropped call once per recreation.

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

**Built** (this pull request, [mobile](../frontend/mobile.md#a-recreated-activity-replayed-the-consumed-sign-in-callback-2026-12-07)):
the launch-URL claim is now scoped to the PROCESS (a native bridge, not `sessionStorage`), a callback
page reached with a spent state and a saved identity leaves quietly, and the vendored wry drops a
message from a destroyed WebView with a log line.

**The reading, on the Mi 9T with the build installed (dev, signed in).**

1. With Canari open on a page, change the system text size (Settings > Display > Text size). The app
   recreates: it must come back signed in, on the app's start screen or the chat (the
   replay is no longer acted on, so nothing navigates it away), with NO "Echec de la connexion" screen.
2. Same with the display size (density). (Dark mode is not part of it: `uiMode` is in the manifest
   `configChanges`, so it never recreates the activity.)
3. `adb logcat` during step 1: at most one `message from a destroyed WebView dropped` line from `Ipc`,
   and no `cr_AwContents ... destroyed WebView` stack.
4. Restore text size and display size to default.

Closes when all of these hold; delete this entry the day they do.

**Procedure for the lead (2026-12-10: the bench, the web and dev; nothing here needs the owner's hand).**

1. Mi 9T: `adb install -r` the current dev alpha, sign in on dev and open the feed.
2. `adb logcat -c`, then `adb shell settings put system font_scale 1.3` (then 0.85) and `adb shell wm density <value>` then `wm density reset`.
3. PASS: after each change the app comes back signed in, no "Echec de la connexion" screen, logcat holds at most one `message from a destroyed WebView dropped` line and no `cr_AwContents` destroyed-WebView stack.
4. Restore `font_scale 1.0` and the density.
