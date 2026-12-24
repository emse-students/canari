# Calls: turning them on in production (audio 1:1, then video)

Part of the [calls module](calls.md). The flip happened (audio 2026-10-23 in `1.5.0`, video opened 2026-11-02); this page keeps the
blocker list's rules, the owner's answers, the preflight that still reads the production server, the store answers and the mixed-version
rules. The kill switch itself is [calls-kill-switch-and-turn-budget](calls-kill-switch-and-turn-budget.md).

## The decision (owner, 2026-10-21) and the answers not to re-open

The first public build with calls was **AUDIO 1:1 ONLY**, kept alive in the background on Android and iPhone. The flip PR (2026-10-22)
set `CALLS_COMPILED = true`; what kept production shut was the server's `calls_mode` (`off` at deploy); an invite, the per-conversation
permission control and the sibling-status request also honour `calls_mode` client-side (`callsAvailable(serverCallsMode())`).

| # | Question | Answer |
| --- | --- | --- |
| Q1 | Does the first release ring a closed or backgrounded app? | **No** at the time; the native ring came later ([native ring](calls-native-ring.md)). A call rings an app that is OPEN and is KEPT in the background |
| Q2 | A server-side kill switch before the flip? | **Yes**, a hard blocker (B12) |
| Q3 | `minClientVersion` raised to the first calls stable once both stores serve it? | **Yes** |
| Q4 | The iPhone `audio` mode is app-wide: may reels and voice messages keep playing locked? | **Accepted** |
| Q5 | Privacy-policy and register wording (#2013) | merged (#2183), no human review owed (2026-10-24) |
| Q6 | An audio rate for `CALL_RELAY_KBPS_PER_DEVICE` as a stopgap? | **No.** B7 was fixed first; the production budget variable is left alone |

## The blockers (B0-B16), as rules that still hold

| # | Rule | Held by |
|---|---|---|
| B0 | **No video in the audio-only stable.** The flag only hid buttons, so `CallService` holds it at every boundary: an invite with `hasVideo` rings as audio (`incomingHasVideo`), `startCall`/`acceptCall` never ask for video, `cameraOn` refuses, a peer's video m-line is answered `recvonly`, decrypted (so the E2E path check still judges it) and never shown. `inactive` is not taken: the path check's treatment of a negotiated m-line carrying nothing is unmeasured on a phone | `features.test.ts`; `CallService.p2p.test.ts` ("an audio-only build", "judges the peer's HIDDEN video"). **Owed on a phone**: a receiver transform whose track has NO SINK still fed frames on WebKit (CALL-L1 row 13) |
| B1, B2 | The native ring was out of the first release (Q1); its design is the [native ring](calls-native-ring.md). Both rings must announce the media kind (a `hasVideo` invite must not read as audio, and an audio-only build must announce audio) | `callsCompiled.test.ts` |
| B2' | **Two facts, not one**: `CALLS_COMPILED` (in-app calls and background: `audio`, the microphone service, the purpose strings) and `CALLS_NATIVE_RING_COMPILED` (`voip`, `kCanariCallsEnabled`, Kotlin `CALLS_ENABLED`, `USE_FULL_SCREEN_INTENT`), each set asserted. **The iOS FCM alert is GENERIC**: title "Canari", body "Appel entrant"/"Incoming call" from `push_token.locale` (`incomingCallAlertBody`); caller and conversation names are removed from the iOS data and APNs keys too (FCM merges `data` into the payload), pinned in `calls.service.spec.ts`. The notification extension's `call_ring` case KEEPS the server wording and only files it (thread, deep link without `acceptCall`, `canariCallId`, time-sensitive); the APNs request carries `apns-expiration` (+60 s, bounds store-and-forward only: a delivered banner stays until removed) and `apns-collapse-id` (the callId); `call_ring_end` removes the banner by `canariCallId` and so does app activation | `callsCompiled.test.ts`, `calls.service.spec.ts` |
| B3, B4 | One key per direction + AAD on every frame, the key-mismatch toast (F5); the call key's log fingerprint is a SHA-256 per direction (`send_fp`/`recv_fp`, `utils/callKeys.ts`), never bytes of the key | built (#2176); [p2p flow](calls-p2p-flow.md) |
| B5 | **F4, say who sees what**: each party learns the other's IP only after the callee answers; Cloudflare sees every ANSWERED call (IPs, time) and its TURN relays some (IPs, time, volume, never audio). Register rows C21 + the TURN processor and the `/legal/privacy` paragraphs change TOGETHER | done (#2176, #2183) |
| B6 | A call report (`[CALL_REPORT]`), without which a failing production call is found by hand | built (#2176) |
| B7 | The TURN budget counts only what relays, at what it costs ([budget and meter](calls-kill-switch-and-turn-budget.md)) | built (#2180) |
| B8, B9 | Background on Android and iPhone ([background](calls-background.md)); the app-wide `audio` side effect accepted (Q4) | readings in the page |
| B10 | The hardware readings of the audio path (CALL-L1 rows 0-12; Tier B audio cells K1, K9, K12, K6 of [the matrix](calls-revival-plan.md#7-the-test-matrix)): bar is `PASS`, never `PASS-DIRTY`. Cellular and campus Wi-Fi cannot be read (no SIM on the bench) | the board |
| B11 | CALL-PAIR-STALL and CALL-LATE-RING needed the dev `call-service` log of that minute and the iPhone's exported log BEFORE any cause is named | diagnosis, then a fix or a refutation |
| B12 | **A kill that is not two store releases** (`platform_config.calls_mode`, enforced at `initiate`/`ring`/`room-token`): merged and its `off` read refusing a ring BEFORE the first alpha with the flip | [kill switch](calls-kill-switch-and-turn-budget.md) |
| B13 | The production server preflight (below) | every line read |
| B14 | [The store answers](calls-store-answers.md) | the owner's clicks |
| B15, B16 | One writer for a call's final row with a typed reason, and a typed busy answer | [call record](calls-call-record.md) |

## The order (kept for the next flip of anything)

1. Code, every piece dev-only, none flips anything, each its own draft PR.
2. Pre-releases and readings: each piece reaches the bench through an ordinary `vX.Y.Z-alpha.N` (dev + testers). **The App Review video
   and the Play video are recorded FROM these runs**, never staged afterwards.
3. The production preflight (B13), read-only.
4. **THE FLIP, ONE COMMIT, ONE PR**, merged only when the blockers say so, `calls_mode` still `off` at deploy. It moved: `CALLS_COMPILED
   = true` (`features.test.ts`); `audio` in `UIBackgroundModes` and the microphone purpose string naming calls
   (`callsCompiled.test.ts`); the microphone foreground service from `src/calls/` into `src/main/AndroidManifest.xml`, gradle no longer
   merging it on `VITE_DEPLOY_ENVIRONMENT` (`androidCallServiceManifest.test.ts`, `android.yml`'s built-manifest step); `ios.yml`'s
   pre-release `audio` patch deleted. It did NOT move the native ring's four constants or `CALLS_VIDEO_ENABLED`.
5. `vX.Y.Z-alpha.1` with the flip (dev and testers; **Beta App Review**: an external TestFlight group reviews the declared modes, so keep
   the flip to internal testers or have the notes ready, [mobile](../mobile.md#where-the-submission-stands-and-what-each-half-is-waiting-on)).
6. The stable ships that alpha; then `calls_mode` to `on` (`audio`), the owner's action at `/admin/platform`, **opened as soon as
   production deploys, NOT after the stores publish**: the App Review build talks to PRODUCTION, so a reviewer meeting `off` finds a
   declared `audio` mode whose feature refuses, the 2.5.4 refusal of 2026-08-31 again. Production web deploys only once both store jobs
   are green, so before that moment no production client has calls compiled and the mode may open without exposing anything.
7. After both stores serve it: `minClientVersion` raised to it (Q3), the first week's `[ring]`, `session end` and TURN usage read on
   production.

## The production server preflight

Production HAS Cloudflare TURN (the `canari-calls` key carried 0 bytes in the 30 days to 2026-10-16). Every line READS; none writes
production (P5 mints a 60 s credential nobody uses). It runs once, after the release carrying the kill switch and meter has deployed
production and before the flip's stable is tagged; its outcome is a row of the readings pages. **The host's address, SSH alias,
database and Redis credentials and the Cloudflare values are in the private operations notes**, never here: commands use `<prod-host>`
and read every secret from the environment, never an argument. With `calls_mode = off`, `ice-servers` refuses (403 `CALLS_DISABLED`)
and `[TURN-METER]` is silent, so P5 and P6 are read straight from Cloudflare and P7 in the review window once the mode opens.

| # | What must be true | How it is read | `PASS` when |
| --- | --- | --- | --- |
| P1 | Migration 014 (core-service `014_platform_config_calls_mode.sql`) applied, the switch reads `off` | `PROD_PG=$(docker ps --filter label=com.docker.compose.project=canari-prod --filter label=com.docker.compose.service=postgres --format '{{.Names}}')`, then `docker exec "$PROD_PG" sh -c 'psql -At -U "$POSTGRES_USER" -d auth_db -c "SELECT filename, applied_at FROM schema_migrations WHERE filename LIKE '"'"'%014_platform_config_calls_mode.sql'"'"'; SELECT calls_mode, min_client_version FROM platform_config WHERE id = 1; SELECT conname FROM pg_constraint WHERE conname = '"'"'CHK_platform_config_calls_mode'"'"';"'` | one ledger row, `off`, the constraint present; a missing row 1 is a defect, not an `off` (`utils/calls-mode.ts` logs it at error) |
| P2 | The switch as clients see it, and the floor | `curl -s https://canari.emse.fr/api/version` (public) | `calls.mode` `off`; `version` the deployed stable; `minClientVersion` raised only AFTER both stores serve the calls stable (Q3) |
| P3 | Every calls secret reached the containers | the deploy job log: `gh run view <run-id> --log \| grep 'is not set'` (`render-env.sh` warns for a `warn` key) | no line for `CLOUDFLARE_CALLS_API_TOKEN`, `CLOUDFLARE_TURN_KEY_ID`, `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_TURN_ANALYTICS_TOKEN`, `FIREBASE_SERVICE_ACCOUNT_JSON`; `CALL_ROOM_SECRET` and `JWT_SECRET` are `required` (a green deploy proves them). Names only, never `env` with values |
| P4 | `call-service` runs the release's image and is healthy | `docker ps --filter label=com.docker.compose.project=canari-prod --filter label=com.docker.compose.service=call-service --format '{{.Image}} {{.Status}}'` (the compose healthcheck is `curl -f localhost:3004/api/health`, not reachable from outside) | the image tag is the deployed stable, `Up ... (healthy)`; `docker logs --since 24h <that container> 2>&1 \| grep -c ERROR` explained line by line, never skipped |
| P5 | The TURN key mints credentials | from the workstation, `curl -s -X POST "https://rtc.live.cloudflare.com/v1/turn/keys/$CLOUDFLARE_TURN_KEY_ID/credentials/generate-ice-servers" -H "Authorization: Bearer $CLOUDFLARE_CALLS_API_TOKEN" -H 'Content-Type: application/json' -d '{"ttl": 60}'` (the call `calls.service.ts` makes; the one line that is not a pure read: it mints a 60 s credential nobody uses, which relays nothing and costs nothing) | 201 with `turn:` URLs over UDP 3478, TCP and `turns:` 443; the key id is the `canari-calls` key named in the private notes |
| P6 | The meter is readable with the production token | from the workstation, POST to `https://api.cloudflare.com/client/v4/graphql` with `Authorization: Bearer $CLOUDFLARE_TURN_ANALYTICS_TOKEN`: the `settings` query and one day of `callsTurnUsageAdaptiveGroups` (`sum { egressBytes }`) under `viewer.accounts(filter: { accountTag: $CLOUDFLARE_ACCOUNT_ID })`, the queries `turn-usage-meter.service.ts` builds | `enabled: true`, the per-date query answers with no `errors` (it closes the "per-date query unexercised" line of B7 on production), the month's egress is the known baseline (0 bytes to 2026-10-16) or explained |
| P7 | `ice-servers` answers end to end through the switch and the meter | in the review window (mode `audio`), from a signed-in session's DevTools (the access token stays in memory, so not `curl`) | 200 with the `turn:` URLs of P5, no `turn.status: 'unavailable'`, the hour's `[TURN-METER]` line reads `x/y GB` at `log` level |
| P8 | `/api/calls/` reaches chat-delivery and `/api/call` upgrades to call-service | (a) `curl -si` the `ice-servers` URL with no session; (b) the same on `/api/call` with the WebSocket upgrade headers; (c) in the review window the `101` of `wss://.../api/call` | (a) and (b) answer the `auth_request` 401, never the SPA or a 404 (proves host nginx, edge and container nginx all route the prefix: `Dockerfile.frontend`, `location /api/calls/` and `location /api/call`); (c) a `101`, the socket held across an idle minute (CALL-L1 row 0 on the production path: **the production path differs from dev's**, so the dev reading does not answer for it) |
| P9 | No call state left over | `docker exec <prod redis> redis-cli --scan --pattern 'call:*' \| wc -l` and the same with `--pattern 'turn:*'` (the Redis container name found as P1 finds Postgres') | `call:*` 0 with calls off (a non-zero count is a room created while the switch was open: who opened it?); `turn:metered:*` only, and no `turn:usage:<this month>` |
| P10 | Push for the call paths | the `chat-delivery-service` boot lines (`grep -i firebase`) | Firebase initialised (it serves `call_ring` and `call_ring_end`); the APNs VoIP key is a separate ring concern |

No UDP from the host is needed (1:1 is peer to peer, the host carries signalling only,
[realtime-media-feasibility](../../infrastructure/realtime-media-feasibility.md#8-what-works-with-no-port-opened-by-the-dsi-measured-2026-10-16));
nothing is asked of the DSI. The list does not read the privacy wording (B5), the store forms (B14) or any hardware reading.

## Turning video on in production

**The decision (owner, 2026-10-30).** 1:1 VIDEO ships in 1.5.2; production opens (`calls_mode = audio_video`, the owner's action at
`/admin/platform`) only after the Tier A video readings pass on the Mi 9T AND the iPhone 12. **Where it stands (read 2026-11-02)**:
production answers `audio_video` with `minClientVersion` `1.5.1`: video is OPEN (the switch was flipped before the VID readings), and
neither decided condition below is on record, so the readings are a check of what is live, folded into the bench campaign.

**What moved, in one commit**: `CALLS_VIDEO_ENABLED = CALLS_ENABLED` (it was development-only; `features.test.ts` asserts the expression
and the value on a dev and a production build); the camera purpose string names video calls and the microphone one "audio and video
calls" (`Info.plist`, `fr.lproj`, `en.lproj`, `project.yml`; `callsCompiled.test.ts` requires the camera string exactly when a STORE
binary carries video); **no** Android change (`CAMERA` is declared; no `camera` foreground-service type, because
`installBackgroundHandler` turns the camera OFF when the app leaves the screen, which now reads `canari:foreground` too since the
Android WebView never fires `visibilitychange`; `androidCallServiceManifest.test.ts` asserts no `FOREGROUND_SERVICE_CAMERA`); **no**
server change (`ring` refuses a ring declaring video under `audio` with 403 `CALLS_VIDEO_DISABLED`, `calls.service.spec.ts`).

**The client's two locks are unchanged**: the video button and the in-call camera-on control need `callVideoAvailable(serverCallsMode())`
(the build AND `audio_video`). The server judges only the ring's DECLARED `hasVideo`: an invite carrying `hasVideo` from a modified
client is answered with the camera by a 1.5.2 callee whatever the mode (the camera-off control stays on screen while it runs).

### A 1.5.x audio-only client against a 1.5.2 client with video

- **1.5.2 calls 1.5.1 with video**: the ring is allowed; 1.5.1 rings it as AUDIO (`invite ... asks for video - this build is audio
  only, it rings as audio`), answers without a camera and the video m-line `recvonly`; the 1.5.2 caller sends its camera and sees the
  peer's avatar.
- **1.5.1 calls 1.5.2, or the 1.5.2 side turns its camera on mid-call**: the renegotiated m-line is answered `recvonly`, its frames are
  DECRYPTED and never shown (`the peer sends video - this build is audio only, it is received and not shown`).
- **The audio is unchanged IF the engine feeds a receiver transform whose track has no sink.** If not, 1.5.1's E2E path check reads
  video packets with no frame as media AROUND the transform and ENDS the call (`CallE2eBypassedError`); pinned in the unit suite,
  **unproven on WebKit and Android System WebView** (CALL-L1 row 13). 1.5.1 cannot be changed; only a reading or the floor answers.
- **What the 1.5.2 user is not told**: the peer does not see them (no capability is exchanged). Accepted until the floor rises; not a
  defect.

**DECIDED (2026-10-30), not to be re-opened: `audio_video` opens only when ONE of these holds** - `minClientVersion` raised to 1.5.2
once BOTH stores serve it; or VID-6 (CALL-L1 row 13) reads `PASS` against a 1.5.1 STORE build as the audio-only side, on the iPhone AND
the Mi 9T. Either way VID-1..5, 7 and 8 pass first.

### The readings owed (a 1.5.2 pre-release, both phones, both logs read, `PASS` never `PASS-DIRTY`)

| # | Reading | Expected |
| --- | --- | --- |
| VID-1 | **K2 for video**: a 1:1 video call E4<->E1, E6<->E1, E6<->E4 (Mi 9T app, desktop Chrome, iPhone app), each side dialling once | `video ... VP8`, ~30 fps, freezes 0, `not-vp8=0`, `decrypt-failed=0` both ways, `E2E proven`; the iPhone lists VP8 and has `setCodecPreferences` (else the camera stays off, said) |
| VID-2 | **K3**: an audio call, then the camera on (renegotiation), each phone the side turning it on | the picture appears, audio uninterrupted, the new m-line's path check conclusive |
| VID-3 | Camera switch front/back on each phone | `replaceTrack` on the same sender; the back camera not mirrored; a failing switch turns the camera OFF, said, never a frozen picture |
| VID-4 | Mute video (off then on) on each phone | the peer sees the avatar (`remote track muted`) then the picture; the camera light goes out while off |
| VID-5 | Background / foreground mid video call | `backgrounded - camera off until the app returns (audio continues)`, the voice still carried, `foregrounded - camera on again` |
| VID-6 | **Mixed versions** (CALL-L1 row 13): a 1.5.2 build with its camera on against a 1.5.1 STORE build, once per phone on the 1.5.1 side | 1.5.1 shows no video and the call passes 30 s; no `CallE2eBypassedError` (or the floor raised instead) |
| VID-7 | The quality ladder ([video](calls-video.md)) | the climb to 720p and the drop under throttle; the phone cost per rung recorded |
| VID-8 | The camera prompt on a fresh iPhone install | the system prompt shows the new `NSCameraUsageDescription` naming video calls |

**The reading of `1.6.3-alpha.2` (2026-11-02, dev, `audio_video`; Mi 9T and iPhone 12, one video call answered on the native ring, held
3 min)**: VID-1, VID-2, VID-3, VID-4 and the hang-up PASS; not run: VID-5, VID-6, VID-7's throttle, VID-8, and the iPhone dialling the
Mi 9T. **One finding that bound the code**: CallKit announced the call as AUDIO and the answer joined with the camera OFF
(`CanariReportVoipCall` set `hasVideo = NO`, "audio only until the video lot decides how the native ring announces video"); since
2026-11-02 both rings carry the media kind ([native ring](calls-native-ring.md)). A first answer left unattended on the locked phone did
NOT join (CallKit showed "00:38" while the app never took the call: the accepted behaviour, the join waits on the unlock and the app,
[answer from the ring](calls-answer-from-ring.md)).

**The texts (2026-10-30, the owner delegated the legal texts)**: `/legal/privacy` ("Appels audio et video") and register row C21 changed
together: the picture E2E like the sound, the camera only inside a call and off in the background, nothing recorded, `hasVideo` read at
the ring and passed in the push but never stored, the video figures of `[CALL_REPORT]`.
