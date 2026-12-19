## P1 - Push payloads: the internal pushes and the Android envelope wakes

target: 1.12.0

### P1 - content-free push, step 2: the internal pushes (`sendPushToUser`: salons, social, forms, the call ring)

_2026-12-14: split per step from [slice E1](p1-sealed-community-state-slice-e.md) (owner, step 2 follows G6 once the measure holds)._

**Step 2, the internal pushes** (`sendPushToUser`: salons, social, forms, the call ring): the SERVER half
  is BUILT (WP-W3, 2026-11-07: migration 046 `push_envelope`, `sendPushToUser` stores and wakes,
  `GET /mls/push/wake?envelopeId=`), inert until a client declares `wakeVersion` 2, and **the Android
  client declaration is BUILT too (WP-W4, 2026-12-16, below)**. What remains is the iOS declaration
  (WP-W5, [its entry](push-payloads-1-10-5-ios-wakes-and-wakecapable.md)), the Mi 9T reading below, and the
  readings that follow it ([design](../protocols/content-free-push.md)).


It starts once [G6](push-payloads-content-free-push.md#p1---content-free-push-the-7-day-production-measure-of-wake-g6) holds; the client declaration is [WP-W4](push-payloads-1-10-4-internal-pushes-and-android-wakes.md#p1---push-payloads-wp-w4-android-envelope-wakes-wakeversion-2).

### P1 - push payloads, WP-W4: Android envelope wakes, `wakeVersion: 2`


_2026-12-14: split from [the push payloads entry](push-payloads-content-free-push.md#p1---push-payloads-carry-nothing-for-google-and-apple-owner-recorded-2026-11-01-decided-and-built-2026-11-02-switch-off-raised-from-p2-on-2026-11-10-by-principle-1-of-the-charter) (owner replan): its steps W4, W5, W3c and W7 move out of `1.10.3`. Design: [content-free-push](../protocols/content-free-push.md)._

**BUILT 2026-12-16 (draft PR), switch untouched, nothing server-side changed; only the Mi 9T sitting below is owed.** What was owed before any version-2 token exists with the switch on, and where it stands: `onWakePush` handles `envelopeId`, fetches the envelope and routes the `push` answer into `dispatchPush` (done, every type of `WakeAnswer.ENVELOPE_TYPES`); the `welcome_request_pending` branch (`processWelcomeRequestBackground`, a full background admission) runs from that wake path in its `WakeOrder` turn (pinned in `WakeAnswerTest`); `PUSH_WAKE_DECLARED.android = 2` (the registration sends `wakeVersion: 2` and `wake: true`). A held envelope is replayed, the account is bound at arrival, and the device report counts nothing for an envelope, so what `push_wake_daily` counts is unchanged ([as built](../protocols/content-free-push-wp-w4.md)).

**READ 2026-12-19 on the Mi 9T ([readings](../device-readings-wp-w4-2026-12-19.md)): steps 1, 3, 4, 5, 6b, 6c, 6d(1)(2), 6e and 7 PASS; step 2 PASS with throughput caveats (its finding is [its own entry](mls-background-admission-of-a-stranded-new-device.md)); step 6 FAILED (an envelope wake whose fetch failed in front was refused by the hold and lost), fixed in the same week by `HeldFrames.admission`. Step 6 after the fix, 6d(3) and step 8 were read PASS the same day ([readings](../device-readings-wp-w4-2026-12-19.md#the-fixed-build-read-again-2026-12-19-1113-alpha1-then-1120-alpha1)).**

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

Not read until then, so the stable that ships this build owes the sitting first (it is part of this entry, which a stable's gate 9 does not see: the lead keeps the sitting before cutting).
