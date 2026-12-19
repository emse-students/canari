# Wake-mode push, token and lifecycle checks

Purpose: checks of the content-free wake path, the push token, and what survives an OS kill, a network gap or a restart. Commands are in [driving](device-driving.md).

Each check lists its devices, preconditions, steps, the expected result and what a failure looks like. "Owed" names where the check was last recorded as unread ([readings owed](device-readings-owed.md)).

## Content-free push (wake mode)

1. Content-free push (wake mode) on the Mi 9T.
2. Dev with `push_mode = wake` set in `platform_config` (read back; `/api/version` does not report it); app killed with `am kill`; send a 1:1 text, a group text and a salon text from a web seat.
3. Expected: `adb logcat -s CanariFCM` shows `onMessageReceived type=wake`, `[PUSH_WAKE] fetched ... dispatched as the full push`, `decryptProto: success`; server `[PUSH_SEND] ... mode=wake:1`, `[PUSH_WAKE] served`; a salon push stays `mode=full` on `[SOCIAL_PUSH]`.
4. Offline case: airplane mode within about 700 ms of the send gives `[PUSH_WAKE] fetch FAILED ... stage=transport` and a "not loaded" notification (timing is hard, 4 attempts).
5. Restore `push_mode = full` after.

## Wake path under network refusal

**Devices / needs:** Mi 9T on dev with `push_mode=wake`, app in background, peer DM from a web seat.

1. Start the on-phone trigger (`logcat -T 1 -e "onMessageReceived: type=wake" -m 1` then `cmd connectivity airplane-mode enable`).
2. Send the DM. Expected: `[PUSH_WAKE] no response (phase=...)` or `fetch FAILED`, `hold: frame held`, then after the network returns `replay pass source=job upgraded=1 ... stoppedAt=none`, the line drawn once. Variant: open the app first, expect `takenOverByApp`, `drained=1`, no line. For Battery/Data Saver add the OS setting above and expect the job to run only at the next push (battery) or on Data Saver off (`source=data-saver`).
   - Restore battery, airplane, Data Saver, metered flag afterwards.

## CFP-W3. Envelope wake and the push token row after migration 046

**Devices / needs:** Mi 9T on dev, a release carrying 046, `push_mode = wake`.

1. Run `SELECT platform, "wakeVersion", count(*) FROM push_token GROUP BY 1, 2` and `SELECT count(*) FROM push_envelope`: the Mi 9T row reads 1 and there are ZERO envelopes.
2. The envelope wake itself (a salon message, a comment or a chat reaction drawn from the envelope; a repeat fetch draws ONE notification) is the WP-W4 reading, owed now that Android declares wake version 2 (built 2026-12-16); its procedure is in [the entry](backlog.d/push-payloads-1-10-4-internal-pushes-and-android-wakes.md).

## Seed mirror labelled by account

**Devices / needs:** iPhone 12 then Mi 9T, two test accounts A and B in one community with salons S and T, a second device for B. Keep T free of joins (a join rotates the salon session).

1. Sign in A, let community sync settle, sign out, sign in B for the FIRST time: after B's first sync, T's current session is labelled A and B (opening a salon mirrors nothing; the page mirrors a seed when it RECEIVES or MINTS one).
2. On the OTHER phone holding ONE account, updated over a pre-label build, with a throwaway account: delete the account in Settings: page line says `(alone on the install: true)`, Rust says `K of unknown writer removed` and `0 of unknown writer left`. A signed-out account keeps its parked MLS state and counts as "on the install". Log must never show at ERROR `[GRAINE_PUSH] seed ... carries no writer account`.
   - Related per-account wipe lines: `[REVOKED-LOCAL] ... mirrored Graine seeds: N seed entry(ies) removed ... (alone on the install: false)` and `[GRAINE_MIRROR] the account's seeds in the app's copy: N removed, M kept for another writer, 0 of unknown writer removed, ...`.

**Status:** only step 5 is still owed (steps 2, 4 and the push half of 6 were deleted, not stageable on the bench).

## Check S - an iPhone obtains a push token

**Devices / needs:** iPhone 12 via TestFlight. Preconditions: build 0.14.8 or later, signed in, a QUIET window (a push to main restarts every container and destroys the logs).

1. Install, sign in, foreground the app once (`didBecomeActive` triggers it).
2. From the dev machine query production: `SELECT platform, count(*) FROM push_token GROUP BY platform` through the host's postgres container, and grep the chat-delivery container log (`--since 30m`) for `PUSH_UNAVAILABLE`.
3. PASS = an `ios` row exists; then kill the app and send a message from another device: the alert must arrive (row proves registration, not delivery). Neither answer arriving = the build did not reach the phone (check the installed version first). Reason names verified in `canari_push.mm` and the PushNotificationService test.

**Fails when:** `[PUSH_UNAVAILABLE] ... platform=ios reason=<r>` where r is `no-apns-token` (look at entitlements, provisioning, notification permission), `fcm-token-fetch-failed` (APNs answered, FCM refused), `apns-registration-refused`, `app-delegate-absent`, or plain `no-token` meaning the APNs hook did not install (ask for `[CanariPush] APNs token hook installed on ...`).

**Status:** OWED, the re-run after the 2026-08-28 delegate-proxy fix was not read in this section (only the failing half is recorded).

## One background Welcome on the Mi 9T

1. One background Welcome on the Mi 9T (route `POST /mls/push/send-welcome-and-commit`).
2. Setup: Mi 9T killed (swiped away, NOT force-stopped), member of a group; the PROCESS must be cold (a warm process answers `prepare refused reason=warm-process` by design).
3. A new device of another member must send a `welcome_request`, which happens only when its own external join FAILS for a reason other than `NotAGroupMember` (no GroupInfo, stale base, unreachable server; `requestReAdd` / `sendWelcomeRequest` in `recovery.ts`); a healthy new login does not send it.
4. Phone logcat: `processWelcomeRequestBackground: Welcome staged ... baseEpoch=N` then `...accepted at base N - Welcome sent - staged Add merged`; none of `REFUSED`, `OUTCOME UNKNOWN`, `ACCEPTED AND NOT HELD`.
5. Server (chat-delivery): `[BG_WELCOME][bg-wlc-...] START ... baseEpoch=N`, `commit accepted -> activeEpoch=N+1`, `DONE`, no `REJECT`.
6. Newcomer opens the group and reads the next message.
7. Variant A (app opened mid round trip): phone logs `stage left in mls.bin (left-to-foreground)` or `already settled by the foreground`; foreground logs `background stage of group=... found in the loaded state`, WebView `[COMMIT] settling 1 staged commit(s) by resubmission` + `accepted - merged`; no `ACCEPTED AND NOT HELD`, no `is ABSENT from the state this foreground keeps`, no `ERASES`.
8. Variant B (phone STALE): `REFUSED epoch_mismatch: built on base N, the group is at M`, server 409, then the newcomer's next ask logs `already refused as stale from this mls.bin -> not answered`.
9. (Log strings verified in BackgroundWelcomeAnswer.kt, CanariFirebaseMessagingService.kt, storage.rs; `already refused as stale` and `is ABSENT` not re-grepped: [unchecked].)

## Morning birthday notice

1. Morning birthday notice reading: the job runs at minute 13 of every hour and does nothing before 08:00 Paris; set the celebrant's birthday to today (visibility followers, `dateSetAt` at least two days back because a date counts from the next Paris day), the reader following it, app backgrounded; read at 08:15 Paris or later: one shade row on `canari_social` "C'est l'anniversaire de ...", bell row, and with `Anniversaires` off no push; delete the fixture row after.

## Android notification state reading (Mi 9T)

1. Read the dev device row before; revoke `POST_NOTIFICATIONS`, reopen the app: `off` within 12 s, no unlock; grant back: `on`; switch the messages channel off in system channel settings: `channel-off`, `messages=none`; back on: `on`, `messages=high`.

## Messages through an OS kill and catch-up

1. Two seats in one DM; send a burst (12 to 14 texts 400-570 ms apart) from the web while killing the phone app between two of them (`ios.mjs terminate` or `am force-stop`), relaunch with no PIN prompt; expected every text once, in order, with edits, deletes and reactions kept, from `[PENDING] boot pull issued` and `Fetched N pending messages`.
2. Offline catch-up: phone Wi-Fi and data off, 36 texts 300 ms apart, radios back: all once, in order, from ONE `Fetched 36 pending messages`.
3. Log strings that must be absent: `[DB] POISON ROW`, `[PENDING] A PARKED MUTATION`, `Rows of applied frames`.

## Community resume after a socket gap

1. Phone on the communities screen, drop the radio (Wi-Fi and data off, or Home on iPhone), join the account to a community from a web seat, return: expect `[WORKSPACE-LOAD] live stream back after a gap - re-listing the communities` and `GET /api/channels/workspaces/user/me`, and the new community in the rail.
2. A plain cold start must NOT log "after a gap".

## See also

[Index of device verification](device-verification.md), [bench rules](device-bench.md), [driving the phones](device-driving.md).
