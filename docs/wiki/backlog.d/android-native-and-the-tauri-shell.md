## P2 - Android native and the Tauri shell: bridges, quick replies, notices, custom tabs and vendored plugins

target: 1.11.0

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

### New-device notices: a local notification for a phone whose WebView is alive in the background


Owner, 2026-11-19 ([decisions](../decisions/owner-decisions-of-2026-11-19.md)): yes, a phone whose WebView
is alive in the background also raises a LOCAL notification for a new device, disabled in one gesture,
with its own notification category and Paraglide strings. Not built: it is not a small change (checked
2026-12-13). It needs a dedicated Android channel declared in `CanariApplication.ensureChannels` with
localized `notif_new_device_*` resources, the iOS counterpart, tap routing, the one-gesture switch, and
Kotlin tests; today the native engine posts the notice on the shared messages channel.

The two other answers are DONE and need nothing: a device first seen in a tree this device just joined is
not announced (`isNewToItsOwner`, pinned by the "fresh install joins a group" and "old web device re-added
on a young device" cases of `deviceNotices.svelte.test.ts`), and 7 days stays the bound of a contact's
line. The notices ship in every stable since `1.5.0`
([mls-protocol](../protocols/mls-protocol.md#new-device-notices-decided-by-the-user-2026-10-22-refined-the-same-day));
their phone readings are a row of [the readings owed](../plan.md#readings-owed).

### P2 - the other native entry points of a push still answer a bare boolean, so Kotlin cannot say why one failed


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

The Welcome join answers `joined` / `failed:<cause>:<prospect>` since 2026-11-28, and a killed app's Rust lines now reach logcat ([mobile](../frontend/mobile.md#the-rust-half-of-a-push-in-a-killed-android-app-logs-184)). The other `Java_fr_emse_canari_*` entry points of `lib.rs` that answer a plain boolean leave their Kotlin caller with a bare "failed" and the cause only in the Rust line: give each the same closed, typed answer (a contract file read by the Rust and the Kotlin tests, as `libs/contracts/background-join-answer.cases.json` is), so a failure is a named case logged at its own level and "the state already holds it" is never an error. Origin: the 2026-11-17 reading ([device-verification](../device-verification.md#the-phone-readings-of-2026-11-17-170-alpha9-both-phones-and-the-rig)).

### P2 - A recreated Android activity still logs destroyed-WebView calls (session is kept)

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

_2026-12-13: the guard the 2026-12-11 FAIL asked for is already on main, at the vendored wry client, not in the generated `TauriActivity.kt` (regenerated by the tauri CLI, so an edit there would be erased): `RustWebViewClient.doUpdateVisitedHistory` returns early on `isDestroyed` and logs once (#4756, in `1.10.1-alpha.5`, [mobile](../frontend/mobile.md#a-recreated-activity-replayed-the-consumed-sign-in-callback-2026-12-07)). Nothing is left to build: the entry now only owes its reading on the Mi 9T, on an alpha at or after `1.10.1-alpha.5` (the FAIL above was read on alpha.3)._

### P3 - `frontend/` holds three Cargo lockfiles that one `mls-core` bump must all move: one workspace


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-11-22: moved to 1.8.0 when 1.7.3 shipped._

_2026-11-20: moved to 1.7.2 when 1.7.1 shipped._

_2026-11-20: moved to 1.7.3 when 1.7.2 shipped._

_2026-11-17: moved to 1.7.1 by the owner's 2026-11-17 scope cut ([decisions](../decisions/owner-decisions-of-2026-11-17.md))._

`mls-wasm` and `src-tauri` carry committed locks and depend on `mls-core` by path, so Dependabot's single pull request (against `mls-core/Cargo.toml`) is incomplete by construction. **BUILT 2026-10-19 (WP-RUST-LOCK-AUTOMERGE), owed what only a live run can show:** `cargo-lock-refresh.sh` completes it on a new branch opened by the `canari-auto-merge` App, and `arm-auto-merge.yml` arms only that, against a closed allowlist ([cicd](../cicd.md#a-dependabot-cargo-bump-that-is-incomplete-by-construction-is-completed-and-merged-wp-rust-lock-automerge-2026-10-18), with the threat model). **Owed:** the first real run on a Dependabot `mls-core` pull request (or a dispatch while one is open), read end to end - the refresh pull request opened, ARMED (the one unmeasured fact: that the API resolves the App's commits to `canari-auto-merge[bot]`; if not, it is refused, the safe direction), and merged on `CI passed`. **The structural remedy is still not done:** one cargo workspace with ONE `Cargo.lock` for `frontend/`, which restructures a Tauri build this workstation can only compile.

**Re-triaged 2026-11-14 (owner: every owed reading is read or deleted, never left waiting).** The live run is no longer owed as a reading: no Dependabot `mls-core` pull request has opened in four weeks (every cargo one named `call-service` or `chat-gateway`), nothing can provoke one, `cargo-lock-refresh.test.sh` pins the refresh and its refusals against a stateful fake `gh`, and the one unmeasured fact (the App's commits resolved to `canari-auto-merge[bot]`) fails toward a refusal. What stays open is the structural remedy above: one cargo workspace with ONE `Cargo.lock` for `frontend/`.

### P3 - a quick reply whose process died before its decision leaves its banner spinning


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-11-22: moved to 1.8.0 when 1.7.3 shipped._

Residual of #3912 (round-10 review, 2026-11-21, Android). A quick reply from a conversation banner is
decided in the process that received the action: its drain, then either the success (cancel and
watermark) or the re-post as pending, which is what ends the spinner Android draws on the banner
after a `RemoteInput`. Every path of a LIVE process ends in one or the other
([social-service](../services/social-service.md)). A process killed between the enqueue and that
decision ends neither: the banner keeps its spinner and has lost its Reply and Mark-read actions,
until something else re-posts or cancels it. The reply itself is not lost - it stays in
`outbox_pending.ndjson`, which the retry worker or the app drains - and its later delivery finds no
pending line to clear, since none was posted.

What resolving it needs: a fresh process cannot learn from memory which banner is mid-reply, so it
needs a durable fact. Either the handler writes "reply `id` in flight for conversation `g`" before
the enqueue and clears it after the decision, and a fresh process (the drain, or the app's start)
that finds such a record re-posts that banner from the shade - pending if the entry is still queued,
cancelled if `outbox_sent` lists it; or the shade read in a fresh process recognises a banner whose
last post carries the reply action's in-flight state. The first is deterministic and testable on
the JVM; the second depends on what SystemUI keeps of a `RemoteInput` history. Closed by a test that
kills the handler between the enqueue and the decision and asserts the next process ends the spinner.

A second pending line no native path can resolve (round-11 review, S3): a reply not seen delivered
whose entry is ABSENT from `outbox_pending.ndjson` when the handler looks. The app's outbox may have
adopted it, or `store_outbox_mirror` (`push.rs`) may have ERASED it, since it rewrites the mirror
whole and without the native outbox lock. The handler cannot tell the two apart. It re-posts the
reply as pending and logs that at WARN, and from then on no native drain will ever deliver that id
and clear the line. The same durable "in flight" record would close it: the app, adopting or
dropping an entry, would clear the line by that record.

### P3 - Android: a conversation shortcut published by a message in flight at sign-out outlives the erase


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Found 2026-11-29 while re-checking #4185 (the share sheet after a sign-out,
its entry (entry deleted 2026-12-12)).
`ConversationShortcuts.push` does not re-check, after publishing, that the account it published for is
still the signed-in one. A message being handled while the user signs out can therefore publish ONE
shortcut after the sign-out erased them all (`conversation shortcuts erased`), and the next account
sees it in the share sheet until its own sign-out.

**What closes it:** the push re-reads the account AFTER publishing and removes what it just published
when the account changed (or the push and the erase run under one lock), with a Kotlin unit test that
interleaves a push and the erase and asserts no shortcut of the old account survives.

### P3 - Android lint crashes on the Gradle build script, and no CI gate runs Android lint (found 2026-10-20)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

**Re-read 2026-11-11: unchanged** - still no CI job runs Android lint, and `checkReleaseBuilds = false` is still the release gate's workaround.
`./gradlew :app:lintUniversalDebug` (in `frontend/src-tauri/gen/android`) crashes inside Android lint's `UastGradleVisitor.visitBuildScript` on `main` as well, so it is not a regression of one branch. Nothing in CI runs Android lint, which is why nobody saw it. Owed: find which build-script construct the visitor cannot read (or the lint version that fixes it), then decide whether lint belongs in a gate.

**What is known (2026-10-21, not reproduced).** `frontend/src-tauri/gen/android/app/build.gradle.kts` already carries a comment on its `lint {}` block naming the same family of crash (`KotlinScriptUClass` / `findFirCompiledSymbol`, an Android Gradle Plugin bug) and works around it for the RELEASE gate only (`checkReleaseBuilds = false`); an explicit `lintUniversalDebug` still reaches the analyzer. The pins are AGP `9.0.1` (`buildSrc/build.gradle.kts`) and Gradle `9.9.0` (re-read 2026-11-11; it was `9.1.0`); the lint version is AGP's own. **Why it was not reproduced:** the Android SDK is present on the dev box, but a bare `./gradlew` stops at `settings.gradle` line 11 (`tauri.settings.gradle` does not exist), so reproducing needs the project generated by the Tauri Android tooling and the Rust Android targets first. **What is needed:** (1) generate the project, run `./gradlew :app:lintUniversalDebug --stacktrace` and keep the full trace: the frame under `UastGradleVisitor.visitBuildScript` names the construct; (2) bisect the root `build.gradle.kts` and `app/build.gradle.kts` (the `run { ... }` cargo-registry block in the root script is the likeliest non-declarative construct); (3) try a newer AGP patch release. Nothing in CI runs Android lint, so no gate is affected meanwhile.

### P3 - Custom Tabs pick a provider when the default browser has none


Seen on the Mi 9T reading of `1.10.2-alpha.1` (2026-12-13): `tauri-plugin-customtabs` hands its intent to the OS default browser. On that phone the default is the LineageOS browser (`org.lineageos.jelly`), which has no Custom Tabs service, so the sign-in, sign-out and payer pages open in the external browser instead of an in-app tab. Chrome is installed but is not the default.

Not broken, only not in-app: the return still works through the `fr.emse.canari://` deep link.

**To build:** choose a Custom Tabs provider explicitly. `CustomTabsClient.getPackageName` with the default browser first, then any provider that answers the `CustomTabsService` intent; the chosen package is set on the intent. When none exists, open the external browser with a log line that accuses (a fallback is a signal, never a path).

**Reading, once built:** on the Mi 9T, the sign-in page opens in a tab inside Canari.

**Reading of 2026-12-13 (`1.10.2-alpha.2`, Mi 9T): FAILED, the pin never happens** ([record](../device-verification.md#the-mi-9t-readings-of-2026-12-13-1102-alpha2-a-new-groups-name-reaches-a-closed-phone-the-custom-tab-provider)). Sign-out and "Se connecter" both opened the identity-provider page in `org.lineageos.jelly` (it took window focus), and `CustomTabsPlugin` logged `openCustomTab: default=org.lineageos.jelly providers=[]` then `ERROR openCustomTab: no Custom Tabs provider installed ... falling back to the external browser`; no "custom tab pinned to" line at any point. Chrome (`com.android.chrome`) is installed and `cmd package query-services -a android.support.customtabs.action.CustomTabsService` lists its `CustomTabsConnectionService`, but `cmd package query-activities` for an https BROWSABLE VIEW lists ONLY Jelly: Chrome has no https VIEW activity that resolves on this phone, so `customTabsIntent`'s `.filter { it in viewHandlers }` (the service package must also handle an https VIEW) empties the list. The manifest `<queries>` are merged (`dumpsys package` shows both intents), so visibility is not the cause. **Fix built (PR 4818):** the VIEW resolution is now a preference, never a filter that empties the list: the providers that also resolve an https VIEW first, else all the providers, in the same order (default if a provider, Chrome stable, beta, dev, the others); the log names the rule. JVM tests: a provider is chosen with no VIEW handler, the intersection is preferred when non-empty (mutation-checked). **Reading, once built (still owed): on the next alpha, `Se connecter` opens the page in a tab inside Canari and `CustomTabsPlugin` logs `custom tab pinned to ...`.**

### P3 - the Android JavaScript bridges answer any frame the WebView loads (review of WP-C-BG-A, 2026-10-19; re-read 2026-11-11)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

`MainActivity` registers six bridges with `addJavascriptInterface`: `canariTheme`, `canariGestures`,
`canariBack`, `canariAudio`, `canariOrientation` and `canariCall`. Any frame the WebView loads can
reach them, not only the app's origin. `WebViewCompat.addWebMessageListener` takes an origin allowlist
and would bound them to the app's own origin.

Today the WebView loads only the embedded frontend, and each method does no more than the app itself
could. So this is hardening, not an open hole. The six move together.

The rest of the entry this came from (a call surviving the app leaving the screen, WP-C-BG-A #2162 and
WP-C-BG-I #2164, `v1.3.1`) is built. Its readings are a row of
[the readings owed](../plan.md#readings-owed).

### P3 - the vendored websocket plugin: four upstream behaviours found by the review of #2167


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_Opened 2026-11-13._

All four are upstream behaviour kept by the vendored copy (`frontend/src-tauri/patches/tauri-plugin-websocket/src/lib.rs`), none introduced by the happy-eyeballs patch.

- **`send` holds the global `ConnectionManager` mutex across `write.send(...).await`.** A stalled send (a dead peer, a full buffer) blocks every other `send`, and the registration in `connect`, until it resolves. Fix: release the lock before awaiting (take or clone the writer out first).
- **Frames can reach the Channel before the page calls `addListener`, and are dropped.** `connect` returns the id, then the page registers its listener (`TauriMlsService`, `this.ws.addListener`) while the read task is already running. So even an ON-TIME socket can lose the gateway's `pending_welcome_notify` drain (`apps/chat-gateway/src/handlers.rs`, which deletes the key once the send succeeded), not only a late one ([mobile](../frontend/mobile.md)). Fix direction: buffer frames until the first listener exists.
- **The writer is removed only on `Message::Close`.** A read error, or a page reload during or after `connect`, leaves a registered writer and a live socket for the life of the process. Fix: remove the writer when the read stream ends for any reason, and when the window is destroyed.
- **The `every address failed` WARN is reported twice**: once by `happy_eyeballs.rs` (`[WS-NET] ... could not connect`) and once by the caller that logs the rejection with its reconnect decision. Keep the one that carries the decision.

### P3 - Read which owner the stray `[TAURI] Couldn't find callback id` lines name


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

The 1.9.2 log of the owner's Mi 9T holds 20 of them, one new id each, on a page that never reloaded,
mostly right after entering /mail. The cause is not established from source (see
[mobile](../frontend/mobile.md#the-seven-lines-of-the-192-log-owners-mi-9t-2026-12-09)); the audit
line added next to each warning carries the id's age and the frames that registered it.

**Owed (lead, on the bench Mi 9T with a mailbox, or from the owner's next log):** enter /mail a few
times and read the `[TAURI] callback N was registered ... ms ago by ...` lines. Seconds old: a
channel unregistered while native still sends, so fix its close and make the native side drop
answers to it. Milliseconds old: a command answered twice, so find it. Delete this entry once the
line is gone or its owner fixed.

### P3 - what the keyboard readings of 2026-11-14 left open: the composer steps 12 CSS px down one frame before every close


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-11-22: moved to 1.8.0 when 1.7.3 shipped._

Read on the owner's Pixel 6a (Android 17, 60 Hz), Canari `1.6.12`, screen-recorded and read frame by
frame ([the keyboard motion](../frontend/keyboard-and-send-motion.md)). Of the four findings of that
session, three are closed: the photo DM that landed on older messages
([the flag is only ever the reader's](../frontend/modules/chat.md#the-flag-is-only-ever-the-readers-2026-11-21)),
the short DM's history spinner and double jump, and the short DM sitting at the top (both
[a short thread sits at the bottom](../frontend/modules/chat.md#a-short-thread-sits-at-the-bottom-and-asks-for-its-past-at-entry-2026-11-14)).

**What is left.** In every DM, one frame after Back and before the keyboard moves, the composer moves
30-32 physical px (12 CSS px at 2.625) down: the footer's resting `0.75rem` changing as the keyboard
state flips, ahead of the layout. Small, seen in all five DMs. Read on `1.6.12`, which resizes the
WebView for the keyboard; **the Android app has not resized it since #3556**, so the first thing to
establish is whether the step is still there on a `1.7.x` build (the Mi 9T 90 px reading of
2026-11-14 found the padding change in the SAME frame as the resize, [chat](../frontend/modules/chat.md#a-picture-keeps-its-height-when-the-keyboard-opens-2026-11-13)).
