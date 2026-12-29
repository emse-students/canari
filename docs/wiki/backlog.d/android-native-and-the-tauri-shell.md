## P2 - Android native and the Tauri shell: bridges, quick replies, notices, custom tabs and vendored plugins

target: 1.12.5

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

### P3 - `canariTurn` still answers any frame the WebView loads

_2026-12-28: `canariWakes` (`begin` and `proven`) moved onto the port as Promise requests, the page awaiting
the begin before it registers ([mobile](../frontend/mobile.md#the-android-bridges-six-objects-became-one-origin-checked-message-port-2026-12-25)).
`canariDeepLink.claim` and `canariProcessExit.take` moved on 2026-12-27._

Only `canariTurn` is still `addJavascriptInterface` in `MainActivity.onWebViewCreate` (not an open hole: the
WebView loads only the embedded frontend; it runs in the draw hold across a turn). It moves only if a Mi 9T
measurement says the port does not lengthen the held draw, so nothing is buildable without the device.

**Read on the Mi 9T, `1.12.5-alpha.2`, 2026-12-29 (the deep-link claim, the process exit and the shade redraw passed and are deleted):**

1. The wake proof over the port is half read. Opened unlocked and online, logcat shows `canariWakes.begin: session=N holdSeq=M`
   then `canariWakes.proven: ... -> true` (three sessions), with no `page bridge call refused`. NOT taken: a HELD visible envelope
   wake (the two envelope wakes staged, a DM text and a chat reaction, were fetched and drawn at once, so `sessionProven` cleared
   0 held wakes) and the two negative cases (opened at the PIN gate or offline: `-> false`, or no proof sent). Needs a wake that
   cannot be fetched, for example a push arriving while the phone has no route to dev.
2. `canariTurn` baseline measured, for the port to be compared with (20 forced turns over a landscape-capable CanaReel, adb
   `user_rotation`): `the page is at the new size` after a median 288.5 ms (267-328), `the page's frame ... is ready` after a median
   422.5 ms (365-474), no `released WITHOUT its frame` ([screen-orientation](../frontend/screen-orientation.md#a-turn-shows-no-stale-frame-2026-11-15)).
   What is left: move `canariTurn` onto the port and accept it only if both medians do not grow.
