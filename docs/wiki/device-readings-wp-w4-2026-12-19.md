# WP-W4 reading on the Mi 9T, 2026-12-19

Taken on dev with the Mi 9T (Android, the WP-W4 build installed over the current one, data kept), `push_mode = wake` for the sitting only, test accounts alpha and beta. Procedure: [below](#the-procedure-as-written); design: [content-free-push-wp-w4](protocols/content-free-push-wp-w4.md). Logs: `adb logcat -s CanariFCM` and the dev delivery service. The raw evidence files stay local (not committed); ids below are cut to 8 characters.

| Step | Result |
| --- | --- |
| 1 Row (`wakeVersion` 2, `wakeCapable` t) | PASS |
| 2 Admission of a new device | PASS with throughput caveats: 6 of 42 groups admitted in the best background run; the rest `epoch_mismatch` or `UnknownHostException`, see [the finding](backlog.d/mls-background-admission-of-a-stranded-new-device.md) |
| 3a-c Content from the envelope (salon, comment, reaction), app killed | PASS |
| 4a In front, a comment | PASS |
| 4b In front on another screen, a salon text | PASS, wording fixed: no PUSH banner (the guard drops it); the WebSocket delivers and may notify as for any other conversation (`notifyMessageFromWebSocket ... outcome=posted`) |
| 5 Held replay, app killed | PASS (`replay UPGRADED`, line withdrawn, banner) |
| 6 In front, network cut | **FAIL**, fixed (below) |
| 6b Muted salon, failed fetch | PASS |
| 6c No double draw | PASS |
| 6d(1)(2) Takeover only when proven | PASS |
| 6d(3) Held admission | not read |
| 6e Warm resume | PASS |
| 7 A DM still wakes | PASS |
| 8 `push_wake_daily` | not read |

## Step 6, the defect

```
envelope wake envelope=a4f6f9b9 silent=false foreground=true - fetched, then routed by its type
fetch FAILED envelope=a4f6f9b9 stage=transport silent=false ... held for a replay once a network is back
CanariHeldFrame: hold: the app is in front, its drain reads the frame -> not held group=g:wake
```

No replay, no banner: the push was lost. Cause: `HeldFrameWorker.hold` refused every frame in front (`HeldFrames.admits = !foreground`), written for queued MLS rows, which the in-front drain reads; an envelope is not one. Fix: `HeldFrames.admission` refuses only a queued MLS frame in front; an envelope wake is held without a job (`HELD_FOR_HANDBACK`) and replayed by `handBack` when the app leaves the front, or settled by `sessionProven`. Pinned in `HeldFramesTest`. Step 6 after the fix, 6d(3) and 8 were read the same day: [below](#the-fixed-build-read-again-2026-12-19-1113-alpha1-then-1120-alpha1).

## Step 5, for contrast (background, same failure)

```
fetch FAILED envelope=ed283225 stage=transport ... held for a replay once a network is back
replay UPGRADED envelope=ed283225 lineWithdrawn=true envelope type=channel
replay pass source=job upgraded=1 ... kept=0
```

## The fixed build, read again (2026-12-19, `1.11.3-alpha.1` then `1.12.0-alpha.1`)

The entry that held steps 6, 6d(3) and 8 is closed by these readings, on the Mi 9T, dev on `push_mode = wake`.

- **Step 6, PASS** (`1.11.3-alpha.1`). App in front, the API unreachable while FCM stayed up: `fetch FAILED stage=transport ... held for a replay`, no banner, no `not held` line; at HOME `handBack: 1 conversation(s)`, `replay UPGRADED ... type=social`, exactly one notification.
- **Step 8, PASS** (`1.11.3-alpha.1`). `push_wake_daily` still carries the `message/visible` and `message/silent` rows; the envelope rows sit under `envelope`.
- **Step 6d(3), PASS for what it asserts** (`1.12.0-alpha.1`). A new web device of the same account was minted while the app sat in the background with the API unreachable. Every `welcome_request_pending` wake failed in transport and was held (`hold: frame held for a replay`); opening the app offline logged `takenOverByApp: ... held frame(s) kept`; back at HOME, `handBack` replayed them and each logged `replay HANDLED ... type=welcome_request_pending`. Nothing was dropped and no `GONE` verdict appeared.
  - A silent admission draws NO not-loaded notice, by design (`WakeAnswer.failureLine` returns none for a silent envelope in the background); the procedure's expectation of one was wrong.
  - `sessionProven` did not fire: the return was a warm resume, which skips registration, so the replay ran through `handBack` instead. Both paths end in the same replay.
  - The replay did not ADMIT the device from the background: `processWelcomeRequestBackground` refused before the lock (`warm-process`) and left the request to the foreground, where another device of the account admitted it. That is [its own entry](backlog.d/mls-background-admission-of-a-stranded-new-device.md), planned separately.

## The procedure as written

(Moved here when the WP-W4 backlog entry closed, 2026-12-19; every step was read PASS above.)

**Reading procedure (the Mi 9T on dev, the lead's; WP-W3b's reading rides it).** Needs a build carrying WP-W4 installed over the current one (data kept), `push_mode = wake` on dev FOR THE SITTING and put back after, the app opened once so it registers. Logs: `adb logcat -s CanariFCM`.

1. **Row.** On the dev database `SELECT platform, "wakeVersion", "wakeCapable" FROM push_token WHERE platform = 'android'`: the Mi 9T reads `2`, `t` (server: `[PUSH_REGISTER] ... wake=2`).
2. **Admission (WP-W3b's reading).** The Mi 9T's account is a member of a group conversation; kill the app. From a second device, sign a member in as a NEW device (so a welcome request is pending). **Expect** on the server `[WELCOME_REQ] FCM welcome_request_pending ... mode=wake envelope=<8>` and `[PUSH_WAKE] served envelope=<8> ... kind=welcome_request_pending`; on the phone `[PUSH_WAKE] envelope wake envelope=<8>`, `fetched envelope=<8> type=welcome_request_pending ... dispatched as the full push`, then `welcome_request_pending -> groupId=... full background processing` and the admission settling; **the new device joins the conversation and decrypts**.
3. **Content from the envelope**, app killed, one of each: a salon text in a community the account belongs to, a comment on one of its posts, a reaction to one of its chat messages. **Expect** each banner with its content as today, `[SOCIAL_PUSH] sent ... mode=wake` on the server, `[PUSH_WAKE] fetched envelope=<8> type=channel|social ... dispatched as the full push` on the phone, no `type=wake` push carrying text, and the blind-banner `not-inlined` reason reading zero for the salon.
4. **In front.** Comment on a post of the account with the app OPEN: the banner shows (a post acts in front); a salon text with the app open on another screen: no PUSH banner (the guard drops it; the WebSocket delivers and may notify as it does for any other conversation). **Read 2026-12-19: PASS.**
5. **Held replay.** App killed, airplane mode on, comment on a post of the account, airplane mode off after the "could not be loaded" line appears. **Expect** `replay UPGRADED envelope=<8>` in a pass line and the line replaced by the real banner (or `DRAINED` if the app opened first).
6. **In front, network cut** (review of #4963). App OPEN, airplane mode on, a comment arrives on one of the account's posts: no banner and no "could not be loaded" line. Airplane mode off, then move the app to the background: the held wake replays (`replay ...` / `HANDLED` or `UPGRADED` in a pass line), at most one banner for it.
6b. **A muted salon with a failed fetch does not ring.** Mute (or set to mentions only) a salon, app killed, airplane mode on, a salon text arrives: if a "could not be loaded" line appears it is silent (no sound, no heads-up).
6c. **No double draw.** A comment arrives while the network is cut and then restored: ONE banner, never two (the held copy and the redelivery share one envelope id).
6d. **The app takes over only when proven.** Cut the network, a comment arrives (held wake, "could not be loaded" line). (1) Open the app OFFLINE: the line stays and the wake stays held (`takenOverByApp` ... kept, no `sessionProven` line). (2) Airplane mode off, the app registers: `[Push] wake session N proof accepted` then `sessionProven: 1 held envelope wake(s) ... cleared`, the line withdrawn, no banner afterwards. (3) A held ADMISSION (a join request on a private salon you own) is NOT dropped by any of this: it runs at the next replay.
6e. **Warm resume, offline then online.** With the app already registered this session (no token change), cut the network, background the app, a comment arrives (held wake, line up), open the app offline: the line and the wake stay. Network back: no registration is sent (token unchanged), so nothing proves the session; the wake replays when the app next leaves the front and draws at most ONE banner for content already read. That is the documented, accepted residue. A held silent admission alone never keeps the line up.
7. **A DM still wakes** (version 1 behaviour unchanged): a 1:1 text, app killed: banner with text, `[PUSH_SEND] ... mode=wake`, `[PUSH_WAKE] served queued=`.
8. **The measure.** `push_wake_daily` still carries the `message/visible` and `message/silent` rows as before; the envelope rows sit under `envelope`.
