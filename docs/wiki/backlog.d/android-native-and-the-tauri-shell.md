## P2 - Android native and the Tauri shell: bridges, quick replies, notices, custom tabs and vendored plugins

target: 1.12.5

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

### P3 - a quick reply adopted by the app: the shade is not read yet (built 2026-12-27)

Built: the page calls `release_native_reply` when it adopts or finds sent a native text line, and the
native side drops the in-flight record and the pending line under one lock
([mobile](../frontend/mobile.md), "Android quick reply"). The mirror-lock question of this entry is
settled there (the write already merges under the lock; nothing to preserve).

**This does not gate a stable (it is no `Reading owed - ` entry, gate 9 never sees it):** both orders of the
race are pinned by the JVM and vitest tests, so the code is proven; what is left is a confirmation that the
shade redraws, taken when the alpha is on the phone and an overlap happens to be staged, never waited for.
Target `1.12.5` stays.

**Reading (the lead, on the Mi 9T, with the alpha carrying this):** type a quick reply from the
shade with the app open in the background at the PIN gate or with its mirror read stalled, so the
handler logs `not seen delivered and absent from the mirror ... re-posted as pending`; open the app:
logcat shows `quickReplyTakenByApp` and `adopted: reply id=... taken over by the app`, and the banner
loses the "not sent yet" line while keeping the peer's lines. Hard to stage (the handler and the page
must overlap); if it cannot be staged in one session, delete this entry on the next alpha that ships
the code, the JVM and vitest tests pinning each order.

### P3 - `canariTurn` still answers any frame the WebView loads

_2026-12-28: `canariWakes` (`begin` and `proven`) moved onto the port as Promise requests, the page awaiting
the begin before it registers ([mobile](../frontend/mobile.md#the-android-bridges-six-objects-became-one-origin-checked-message-port-2026-12-25)).
`canariDeepLink.claim` and `canariProcessExit.take` moved on 2026-12-27._

Only `canariTurn` is still `addJavascriptInterface` in `MainActivity.onWebViewCreate` (not an open hole: the
WebView loads only the embedded frontend; it runs in the draw hold across a turn). It moves only if a Mi 9T
measurement says the port does not lengthen the held draw, so nothing is buildable without the device.

**Reading owed (the lead, on the Mi 9T, procedures):**

1. Install the alpha carrying this change. Kill the app from a share intent or notification, then tap a
   notification for a chat from the background: the app opens that chat once (logcat `deep-link claim: first
   sight`, never twice for one tap). Change the text size so the activity is recreated: no replay of the
   launch link (`deep-link claim: already acted on in this process, refused`). At the next cold start after a
   swipe-away the log carries one `[APPLOG] the previous session's process ended in the background` line, not
   an "ended while on screen" accusation, and no `page bridge call refused`.
2. The wake proof over the port: with a held visible envelope wake (the app killed, a push arrived, then
   opened unlocked and online), logcat shows `canariWakes.begin: session=N holdSeq=M` BEFORE the registration
   request and `canariWakes.proven: ... -> true`, and the held wake settles; opened at the PIN gate or
   offline it stays held (`-> false`, or no proof sent). No `page bridge call refused` for `canariWakes`.
3. For `canariTurn` before it moves: time `canariTurn.size` round trips in a held turn (logcat `turn N:
   the page is at the new size after X ms`) and keep the median in the wiki; accept the port only if it does
   not lengthen the held draw.
