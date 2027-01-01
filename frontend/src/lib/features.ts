/**
 * Build-time feature switches.
 *
 * A switch here is a DELIBERATE hold on a surface that already ships, never a fallback and never a
 * runtime toggle: it is a constant, so an off surface costs one branch the bundler folds away, and
 * turning it back on is a one-line commit rather than an archaeology exercise.
 *
 * Every switch MUST name three things in its doc comment: what it turns off, WHY it is off, and the
 * condition that turns it back on. A switch without a stated revival condition is dead code with a
 * nicer name, and the next reader cannot tell the difference.
 */

import { deployEnvironment } from '$lib/utils/deployEnvironment';

/**
 * Calling as the STORE BINARIES carry it: in-app calls ({@link CALLS_ENABLED}) and the call kept
 * alive in the background - the iOS `audio` background mode, the Android microphone foreground
 * service (declared in the main manifest) and the microphone purpose strings that name
 * calls. `callsCompiled.test.ts` and `androidCallServiceManifest.test.ts` assert that each of those
 * agrees with this constant.
 *
 * **NOT THE NATIVE RING (since 2026-10-21, B2').** Ringing a phone whose app is closed or in the
 * background - Android CallStyle + full-screen intent, iOS PushKit/CallKit - is
 * {@link CALLS_NATIVE_RING_COMPILED}, a fact of its own: the owner decided on 2026-10-21 that the
 * first production calls (audio 1:1) ship WITHOUT it, so the two must be able to move apart.
 *
 * **ON since the flip PR (owner, 2026-10-22: calls reach production fast; 1:1 audio, in-app).** The
 * flip moved the `audio` mode, the microphone service and the purpose strings in one commit; the
 * native ring did NOT move with it. What keeps the surface closed in production is the server's
 * kill switch (`platform_config.calls_mode`, `off` at deploy), not this constant. Video follows it
 * since 1.5.2 ({@link CALLS_VIDEO_ENABLED}), held shut by the same switch's `audio_video`.
 *
 * **Turn it off again only** together with the `audio` mode, the microphone service and the purpose
 * strings: `callsCompiled.test.ts` and `androidCallServiceManifest.test.ts` fail on a partial move.
 */
export const CALLS_COMPILED = true;

/**
 * The NATIVE RING as the store binaries carry it: a call rings a phone whose app is closed or in
 * the background - Android's CallStyle notification and its full-screen intent, iOS PushKit and
 * CallKit. Mirrored by `CALLS_ENABLED` in `CanariFirebaseMessagingService.kt` and
 * `kCanariCallsEnabled` in `canari_push.mm` (both run when no webview exists and cannot read this
 * file), and declared to the stores by the iOS `voip` background mode and Android's
 * `USE_FULL_SCREEN_INTENT`; `callsCompiled.test.ts` asserts all four agree with this constant, and
 * that it is never on while {@link CALLS_COMPILED} is off (a ring the binary could not answer).
 *
 * **ON since the owner's decision of 2026-10-30: the native incoming-call screen ships in 1.5.2**
 * (full screen, even on a locked phone). The first production calls (2026-10-22) rang an OPEN app
 * only. Turned on with the rest of WP-C5 (the Android ring's names from the phone's own copy, never
 * the payload; the full-screen permission read on Android 14+; the caller's photo) - the four
 * switches above in ONE commit. What only a phone proves - K6/K7/K8 on the Mi 9T and the iPhone -
 * is owed BEFORE the stable, and App Review answers `voip` for the first time
 * (`docs/wiki/frontend/modules/calls-native-ring.md`, "The decision and its switches").
 */
export const CALLS_NATIVE_RING_COMPILED = true;

/**
 * In-app 1:1 calling: the call buttons, the in-app ring, and the peer-to-peer WebRTC path behind
 * them ({@link import('./services/CallService').CallService}).
 *
 * **ON FOR A DEV BUILD ONLY (lot 1, 2026-10-17).** A build made for `dev.canari-emse.fr` - the dev
 * web estate and every pre-release app, which the pipelines refuse to point anywhere else - carries
 * `VITE_DEPLOY_ENVIRONMENT=development`, and that is the whole test. Production builds never set it
 * (unset MEANS production, `deployEnvironment.ts`), so a stable can only call once
 * {@link CALLS_COMPILED} is flipped (it is, since 2026-10-22). What is on is the in-app half only:
 * the invite rings an OPEN app over the chat socket; a killed or backgrounded phone is rung by the
 * native ring, which is {@link CALLS_NATIVE_RING_COMPILED}'s (on since 2026-10-30).
 *
 * The expression is `CALLS_COMPILED` alone in effect; video follows it ({@link CALLS_VIDEO_ENABLED}).
 */
export const CALLS_ENABLED = CALLS_COMPILED || deployEnvironment() === 'development';

/**
 * Video in a call: the video-call button and the camera controls inside a call.
 *
 * **FOLLOWS {@link CALLS_ENABLED} SINCE 1.5.2 (owner, 2026-10-30: 1:1 video ships in 1.5.2).** Since
 * 2026-10-20 (lot 2) the E2E transform frames video per codec - VP8's payload header in clear and
 * bound as AES-GCM additional data, the rest encrypted - and every video m-line is held to VP8, the
 * codec it frames (`utils/callVideoFrame.ts`, `utils/callVideo.ts`). H.264, which WebKit would
 * otherwise offer first, cannot be packetised once encrypted whole and is never negotiated.
 *
 * **What keeps production shut is the server, not this constant**: the video button and the camera
 * control need `platform_config.calls_mode = audio_video` (`callVideoAvailable`), and `ring` refuses
 * a video ring under `audio`. The owner opens `audio_video` only after the Tier A video readings
 * pass on the Mi 9T and the iPhone 12 (docs/wiki/frontend/modules/calls-production-rollout.md, "Turning video on in
 * production"). From 2026-10-21 to 1.5.1 it was dev only, so the first calls stable was audio only.
 *
 * **Turn it off again only** together with the camera purpose strings, which name calls exactly
 * when a production binary carries video (`callsCompiled.test.ts`).
 */
export const CALLS_VIDEO_ENABLED = CALLS_ENABLED;

/**
 * The web app's offer of the desktop client: one line in the Menu and a block in Settings, on a wide
 * screen, in a browser only (`desktop/desktopInstaller.ts`).
 *
 * **OFF** (owner, 2026-12-30: the offer waits "apres le stable du 9/01"): the desktop updater is
 * first read end to end at 1.12.6 (an installed stable taking the next stable by itself), and a client
 * offered to everyone before that would be one nobody has seen update. **Turn it on** with a one-line
 * commit once that reading passes AND the stable release carries the version-less installer aliases
 * (`desktop-stable-aliases.sh`); the lead flips it. Entry:
 * docs/wiki/backlog.d/a-desktop-app-for-windows-macos-and-linux.md.
 */
export const DESKTOP_APP_PROMO_COMPILED = false;

/**
 * Lives, client side - ONE switch for both halves of WP-L5: watching (the LIVE card at the top of
 * the feed, the full-screen viewer) and broadcasting (the composer's "Live" chip, the pre-live and
 * broadcast screens) - `components/live/`, `lib/live/`.
 *
 * **ON IN EVERY BUILD since the production flip (owner, 2026-10-30: lives in production in 1.5.2).**
 * It was dev-only from 2026-10-19 until the moderation of WP-L8 existed - a live report, the staff
 * cut, the first-live rules, the strike ladder and a reported chat line are built, server and client
 * (docs/wiki/frontend/modules/live-production.md lists what is not). The server opened in the same
 * commit (`LIVE_ENABLED=true` on both estates, `infrastructure/deploy/env-manifest.tsv`).
 *
 * **What closes lives now is the server's RUNTIME kill switch**, `platform_config.lives_mode`,
 * published by `/api/version` and moved by a global admin at `/admin/platform` without a release:
 * read this constant through `livesAvailable` (`utils/livesAvailability.ts`), never alone, for any
 * surface. This constant is what the binary CAN do; it goes off again only if a build must never
 * carry lives at all, with the server's `LIVE_ENABLED` in the same commit.
 */
export const LIVE_ENABLED = true;

/**
 * Which content-free wake-up push THIS build takes, per platform (the `wakeVersion` of its push
 * registration; owner, 2026-11-02; docs/wiki/backlog.d/push-payloads-content-free-push.md). Sent as
 * `wakeVersion` in every push registration (and `wake: true` beside it for a server that predates
 * versions), and the server writes `push_token.wakeVersion` from it - the ONLY lock since
 * 2026-12-24 (the estate's `push_mode` switch is gone), so a platform declared `0` is sent no
 * push at all. Versions are cumulative, as the server reads them (`push-mode.ts`): `1` takes an MLS
 * frame as a wake (`queuedMessageId`), `2` also takes an envelope (`envelopeId`: the `sendPushToUser`
 * pushes and the welcome request), `3` also composes a REACTION's notification itself: the woken
 * device decrypts the frame, draws "X reacted <emoji>" as a reaction (never an unread message, never
 * cached) and the server wakes it visibly for a reaction frame it names (2026-12-30, "the server sees
 * less"). A device below 3 is served by `notify-reaction` instead, so no build is ever rung twice.
 *

 * - `android: 2` - the service's `onWakePush` takes both ids (WP-W4, 2026-12-16): it fetches the
 *   envelope and routes its type, the welcome request included.
 * - `ios: 2` - the extension's `handleWake` takes both ids (WP-W5, 2026-12-19): it fetches the
 *   envelope, applies its `presentation` and draws the alert kinds; `canari_push.mm` takes a silent
 *   one. **NOT INERT: production has been in wake mode since 2026-12-14 (and there is no switch since
 *   2026-12-24) and the server tests no platform, so the first release carrying this value turns the DM, group and envelope
 *   wakes on for every iPhone at its next registration, with no further switch.** The guard is
 *   gate 9: the iPhone sitting is a `Reading owed - ` entry targeting the version, and a stable
 *   is refused while it stands (`backlog-plan.test.mjs` keeps it on the earliest tier while this
 *   value is 2 or more). A background launch of the iOS app does not register
 *   (`registrationForeground.ts`).
 *
 * A compile-time fact, honest only because the web bundle ships INSIDE the store binary
 * (`frontendDist`): the TypeScript that registers is always the build whose native code receives.
 * `pushWakeCompiled.test.ts` asserts the native handlers of every platform declared above `0` exist.
 */
export const PUSH_WAKE_DECLARED: Readonly<Record<'android' | 'ios', 0 | 1 | 2 | 3>> = {
  android: 3,
  ios: 3,
};

/**
 * The browser-wide MLS worker (docs/wiki/frontend/mls-shared-worker.md): on an engine with
 * `SharedWorker` and Web Locks, one `SharedWorker` holds the MLS state, the socket and the commits,
 * and every tab is a view over it, instead of one leader tab serving the others. Read through
 * `mlsHostCapability.ts`, never alone.
 *
 * **OFF, because the worker is built in slices and slice 1 holds only its shell** (the locks, the
 * versioned snapshot, the death proof; owner, 2026-12-06,
 * docs/wiki/decisions/owner-decisions-of-2026-12-06.md). With the MLS client still in the tabs, a
 * worker would take the state owner lock (`canari-tab-leader`) from every tab's election and leave
 * each a follower of no one - which is why the boot does not start it yet.
 *
 * **Turned on** for dev in the slice that moves the MLS client into the worker (slice 3), and for
 * production once the multi-tab readings of that page pass on dev in Chrome, Firefox and Safari -
 * the lead's to flip under the release authority (`CLAUDE.md`).
 */
export const SHARED_WORKER_MLS_COMPILED = false;

/**
 * The "Transcrire" action on voice notes, as the WEB build carries it: a small speech model that
 * runs on the device after the user's consent (`lib/transcription/`, owner decision of 2026-12-16 -
 * on the device only, never a server, never the browser's Web Speech API).
 *
 * **ON from `1.12.5-alpha.3`** (lead, 2026-12-30) so the readings are taken on it; if one fails the lead
 * flips it back to `false` before the stable. The model kit is hosted by the pipeline: it is staged into
 * the nginx image and served at `/transcription/<version>/` (`build.yml`, `Dockerfile.frontend`). The
 * switch is a bundler define read from this line (`transcriptionSwitchDefine`): off, none of the lazy
 * block, its worker or the erasure is in the build. The readings to take on the alpha: the 266 MB
 * download, a short and a long note, memory, cancel, offline, remove the model, a note deleted for
 * everyone loses its text (`docs/wiki/frontend/voice-transcription.md`, "What is left").
 */
export const VOICE_TRANSCRIPTION_COMPILED = true;
