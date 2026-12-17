## P2 - Android native and the Tauri shell: bridges, quick replies, notices, custom tabs and vendored plugins

target: 1.11.1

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

### P3 - a quick reply whose process died before its decision: the line no native path can resolve

The spinner half is built (`InFlightReplyStore`: the handler records the reply before it enqueues it
and clears it after its decision; the next process start decides every record left, from the
delivered log, [mobile](../frontend/mobile.md)).

What is left: a reply not seen delivered whose entry is ABSENT from `outbox_pending.ndjson` when the
handler looks (the app's outbox adopted it, or `store_outbox_mirror` in `push.rs` erased it, since it
rewrites the mirror whole and without the native outbox lock) is re-posted as pending and logged at
WARN, and no native drain will ever deliver that id and clear the line. The same in-flight record
would let the app clear the line when it adopts or drops an entry: the page side of it is not built.
### P3 - Android lint crashes on the Gradle build script, and no CI gate runs Android lint (found 2026-10-20)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

**Re-read 2026-11-11: unchanged** - still no CI job runs Android lint, and `checkReleaseBuilds = false` is still the release gate's workaround.
`./gradlew :app:lintUniversalDebug` (in `frontend/src-tauri/gen/android`) crashes inside Android lint's `UastGradleVisitor.visitBuildScript` on `main` as well, so it is not a regression of one branch. Nothing in CI runs Android lint, which is why nobody saw it. Owed: find which build-script construct the visitor cannot read (or the lint version that fixes it), then decide whether lint belongs in a gate.

**What is known (2026-10-21, not reproduced).** `frontend/src-tauri/gen/android/app/build.gradle.kts` already carries a comment on its `lint {}` block naming the same family of crash (`KotlinScriptUClass` / `findFirCompiledSymbol`, an Android Gradle Plugin bug) and works around it for the RELEASE gate only (`checkReleaseBuilds = false`); an explicit `lintUniversalDebug` still reaches the analyzer. The pins are AGP `9.0.1` (`buildSrc/build.gradle.kts`) and Gradle `9.9.0` (re-read 2026-11-11; it was `9.1.0`); the lint version is AGP's own. **Why it was not reproduced:** the Android SDK is present on the dev box, but a bare `./gradlew` stops at `settings.gradle` line 11 (`tauri.settings.gradle` does not exist), so reproducing needs the project generated by the Tauri Android tooling and the Rust Android targets first. **What is needed:** (1) generate the project, run `./gradlew :app:lintUniversalDebug --stacktrace` and keep the full trace: the frame under `UastGradleVisitor.visitBuildScript` names the construct; (2) bisect the root `build.gradle.kts` and `app/build.gradle.kts` (the `run { ... }` cargo-registry block in the root script is the likeliest non-declarative construct); (3) try a newer AGP patch release. Nothing in CI runs Android lint, so no gate is affected meanwhile.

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

