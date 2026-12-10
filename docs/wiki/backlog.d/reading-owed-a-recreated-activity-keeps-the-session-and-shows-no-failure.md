## P1 - Reading owed - A recreated Android activity keeps the session and draws no sign-in failure

target: 1.10.1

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
