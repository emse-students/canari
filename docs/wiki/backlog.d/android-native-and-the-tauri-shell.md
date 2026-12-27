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

### P3 - four more Android JavaScript bridges still answer any frame the WebView loads

_2026-12-26: `canariIme`, `canariPrivacyScreen`, `canariCamera` and `canariDeviceLock` moved onto the port
([mobile](../frontend/mobile.md#the-android-bridges-six-objects-became-one-origin-checked-message-port-2026-12-25))._

Still `addJavascriptInterface` in `MainActivity.onWebViewCreate`: `canariDeepLink`, `canariWakes`,
`canariProcessExit` and `canariTurn` (not an open hole: the WebView loads only the embedded frontend).
Each returns a value to a SYNCHRONOUS caller, so each needs the Promise form the shim has and its callers
made async: `deepLinkClaims.ts` (`claim`), `wakeSession.ts` (`begin`, `proven`), `appLog.ts`
(`take`, read at boot before the marker is set). `canariTurn` runs in the draw hold across a turn.

**Reading owed (the lead, on the Mi 9T, procedures):**

1. Install the alpha carrying this change. Open a chat, tap the composer: the keyboard rises with the
   animated inset (`canariIme.pageReady` fires on load); `adb logcat -s MainActivity` shows
   `status bar shown for a new page` once per load and no `page bridge message refused`.
2. Open a referent space (privacy screen): a screenshot is refused and the app switcher shows no content; leave
   it: the screenshot works again (`canariPrivacyScreen.set`).
3. Open the camera in CanaReels: the volume keys are the shutter, and logcat shows `camera armed by the page`,
   then `camera disarmed` on leaving (`canariCamera.set`).
4. Ring the phone with a call-only unlock (locked, then unlocked): logcat shows `canariDeviceLock: asked`
   then `locked=... resumed=...`, and the app's `[CALL_UNLOCK] device lock (Android)` line follows within a
   frame; no `ERROR ... canariDeviceLock is absent`.
5. For `canariTurn` before it moves: time `canariTurn.size` round trips in a held turn (logcat `turn N:
   the page is at the new size after X ms`) and keep the median in the wiki; accept the port only if it does
   not lengthen the held draw.

