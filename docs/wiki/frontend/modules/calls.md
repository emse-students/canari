# Calls module

**Routes**: `src/routes/calls/` (if standalone)  
**Components**: `src/lib/components/calls/`, `src/lib/composables/useCallSession.svelte.ts`  
**Service**: `src/lib/services/CallService.ts`

This page is the INDEX of the calls module: the state, the map of every decision id to the page that holds it, and where each old
section went. The mechanism lives in the `calls-*.md` pages below (condensed 2026-12-24 from one 73,000-word page; rules, codes and open
items were kept; measurements, narratives and per-alpha lists were cut). Source comments that cite
`calls.md` without an anchor resolve here.

> **STATE, 2026-12-24: IN-APP 1:1 AUDIO AND VIDEO ARE LIVE IN PRODUCTION; THE NATIVE RING AND THE GROUP MESH ARE BUILT.**
>
> - **In-app audio, peer to peer: on.** `CALLS_COMPILED = true` (`frontend/src/lib/features.ts`) since the flip PR (#2299,
>   2026-10-23); first stable `v1.5.0`. The server's `platform_config.calls_mode` (`off`, `audio`, `audio_video`) is the kill switch and
>   clients hide every call control when it says `off`; a dev build shows calls whatever the server says.
> - **Video**: `CALLS_VIDEO_ENABLED = CALLS_ENABLED` since #2711; production answers `audio_video` (read 2026-11-02).
> - **The native ring** (`CALLS_NATIVE_RING_COMPILED = true`, #2727): a closed or locked phone rings full screen.
> - **Group calls** are always open on the mesh (the `group_calls_mode` switch was removed 2026-12-27, `mesh` in production since 2026-12-14); the deploy-order history is in [the key rollover](calls-group-key-rollover.md).
> - **Never infer a store, a version or a switch from a line here**: `GET /api/version` shows the mode, `gh release list` the shipped version.
>
> History: the whole surface was held off from 0.14.15 to 1.4.x (`CALLS_ENABLED = false`) because none of it had run and App Review
> refused the `voip` mode under 2.5.4 on 2026-08-31. The plan that brought it back is [calls-revival-plan](calls-revival-plan.md).

## Where each thing is

| Topic (decision ids) | Page |
| --- | --- |
| The three findings that bind the code, the build switches, the 1:1 flow (Lot 1), media keys and F5, the block rule (WP-C7), the ICE policy decision | [calls-p2p-flow](calls-p2p-flow.md) |
| The call record: ONE writer `recordCallEnded`, typed `end_reason`, busy and glare (B15, B16) | [calls-call-record](calls-call-record.md) |
| Turning calls on in production: Q1-Q6, blockers B0-B13, the order, the production preflight P1-P10, the video opening and VID-1..8 | [calls-production-rollout](calls-production-rollout.md) |
| `minClientVersion` (Q3) and the store answers (B14) | [calls-store-answers](calls-store-answers.md) |
| The kill switch `calls_mode` (B12) and the metered TURN budget (B7) | [calls-kill-switch-and-turn-budget](calls-kill-switch-and-turn-budget.md) |
| The native ring: PushKit/CallKit, the Android full-screen ring, the five switches (WP-C5, WP-C6) | [calls-native-ring](calls-native-ring.md) |
| An answer or decline given on the ring, the iPhone PushKit visibility, the PIN-gate ring, the handover | [calls-answer-from-ring](calls-answer-from-ring.md) |
| The answer joins on its own group (1.8.4, 1.8.6, 1.8.7) | [calls-answer-group-current](calls-answer-group-current.md) |
| Answering without the app lock (option B, always on since 2026-12-26) | [calls-answer-without-app-lock](calls-answer-without-app-lock.md) |
| A network blip (CALL-WIFI), a call that never connected, the call permission (decisions (6), (7)) | [calls-resilience-and-permission](calls-resilience-and-permission.md) |
| Group calls: D-A (mesh up to 4 audio, 3 video), WP-GC1 per-sender keys, WP-GC2, WP-GC8 one device per user | [calls-group-mesh](calls-group-mesh.md) |
| Group rings and rooms: WP-GC6, WP-GC7, the ongoing group call joined, a member admitted while it rings | [calls-group-rings-and-rooms](calls-group-rings-and-rooms.md) |
| The relay legs: the call-service SFU leg, the Cloudflare relay (WP-GC3, WP-GC4) | [calls-group-relay](calls-group-relay.md) |
| The group call key follows the MLS epoch; a call is not sealed behind its own membership commit | [calls-group-key-rollover](calls-group-key-rollover.md) |
| The E2E bypass (CALL-E2E-BYPASS-MI9T), the worker report, audio quality, native lines, RNNoise | [calls-e2e-bypass-and-media-diagnostics](calls-e2e-bypass-and-media-diagnostics.md) |
| Video: VP8 behind a clear header, the camera, the iPhone screen, the quality ladder (VQ) | [calls-video](calls-video.md) |
| The call UI: screen vs bar, `--z-call`, CALL-BAR-COVERED, one screen everywhere, ringback, the incoming ring (C1), other sounds | [calls-screen-and-sounds](calls-screen-and-sounds.md) |
| The call in the background: WP-C-BG-I (iPhone), WP-C-BG-A (Android service) | [calls-background](calls-background.md) |
| A call behaves like a phone call (earpiece, proximity, audio focus), the answer's setup time | [calls-phone-like](calls-phone-like.md) |
| Architecture, signalling, endpoints, key components, the SFU's webrtc majors and the 0.20 port | [calls-reference](calls-reference.md) |
| The 2026-10-15 revival plan, the test matrix, the probes | [calls-revival-plan](calls-revival-plan.md) |

## Old section to new page

Anchors of the former single page were repointed repo-wide to these pages; a decision id is found by its name in the table above.

| Old section | Now |
| --- | --- |
| Turning calls on in production, blockers, the order, preflight, video in production | [production rollout](calls-production-rollout.md) |
| minClientVersion, the store answers | [store answers](calls-store-answers.md) |
| The call record | [call record](calls-call-record.md) |
| The native ring on the iPhone, the native ring ships in 1.5.2 | [native ring](calls-native-ring.md) |
| An answer joins on the ring's facts, a decline reaches the caller, the iPhone's answer never joined, the PIN gate, the handover | [answer from the ring](calls-answer-from-ring.md) |
| The answer joins on its own group (1.8.4, 1.8.6, 1.8.7) | [answer on its own group](calls-answer-group-current.md) |
| Answering without the app lock | [without the app lock](calls-answer-without-app-lock.md) |
| Lot 1, the user's decisions of 2026-10-18, the switches agree | [p2p flow](calls-p2p-flow.md) |
| The kill switch and the TURN budget | [kill switch](calls-kill-switch-and-turn-budget.md) |
| A network blip, never connected, the call permission | [resilience and permission](calls-resilience-and-permission.md) |
| Audio quality, the Mi 9T worker line, native lines, the Chromium bypass, RNNoise | [diagnostics](calls-e2e-bypass-and-media-diagnostics.md) |
| Group calls (mesh, server half, client half, one device per user) | [group mesh](calls-group-mesh.md) |
| Empty room, emptied room, ongoing group call, a member admitted while ringing | [rings and rooms](calls-group-rings-and-rooms.md) |
| The relay leg, the app's SFU leg, the Cloudflare leg and relay | [relay](calls-group-relay.md) |
| Video (lot 2), the iPhone and Android framing, the screen stays on, the quality ladder | [video](calls-video.md) |
| The call UI, layers, the bar, the screen, ringing, ringback, the incoming ring, other sounds | [screen and sounds](calls-screen-and-sounds.md) |
| The call in the background, WP-C-BG-I, WP-C-BG-A | [background](calls-background.md) |
| A call behaves like a phone call, "a long time on encryption" | [phone-like](calls-phone-like.md) |
| Responsibilities, architecture, signalling, flow states, CallKit, Android ring, ring-end, key components, API endpoints, the SFU majors, the 0.20 port | [reference](calls-reference.md) |
| The call key follows the epoch, not sealed behind its own commit | [key rollover](calls-group-key-rollover.md) |

## Not done in this condensation

The French plain-language page for the call surface (row 11 of the documentation overhaul) and an entry in the wiki index are
left to the overhaul's last step ([backlog](../../backlog.d/documentation-overhaul-remaining-areas.md)).
