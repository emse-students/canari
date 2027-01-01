## P3 - Android shell: measure the new page bridge against the old one on the Mi 9T, and one push-wake reading

target: 1.12.6

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

### P3 - `canariTurn` over the port: built, waiting for its measurement

_2026-12-29: `canariTurn` is on the port in this tree (`size` and `newDocument` posted by the shell's own scripts; [mobile](../frontend/mobile.md#the-android-bridges-six-objects-became-one-origin-checked-message-port-2026-12-25)). The old interface exists only in a `CANARI_TURN_LEGACY=1` build, so the two are measured on one device. `canariDeepLink.claim`, `canariProcessExit.take` and `canariWakes` moved earlier._

**Acceptance reading, Mi 9T (nothing is left in code except deleting the loser):** build the port APK and the legacy APK of one commit, force 20 turns on each over a landscape-capable CanaReel (adb `user_rotation`). Accept the port ONLY if neither median grows: page at the new size 288.5 ms, frame ready 422.5 ms (no turn `released WITHOUT its frame`). Accepted: delete `TurnBridge`, `BuildConfig.TURN_LEGACY` and the `overPort` parameters, and this section. Refused: delete the port path and keep the interface, written to the wiki.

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
