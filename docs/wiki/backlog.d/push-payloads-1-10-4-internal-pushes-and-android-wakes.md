## P1 - Push payloads: the internal pushes and the Android envelope wakes

target: 1.10.4

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

### P1 - content-free push, step 2: the internal pushes (`sendPushToUser`: salons, social, forms, the call ring)


_2026-12-14: split per step from [slice E1](p1-sealed-community-state-slice-e.md) (owner, step 2 follows G6 once the measure holds)._

**Step 2, the internal pushes** (`sendPushToUser`: salons, social, forms, the call ring): the SERVER half
  is BUILT (WP-W3, 2026-11-07: migration 046 `push_envelope`, `sendPushToUser` stores and wakes,
  `GET /mls/push/wake?envelopeId=`), inert until a client declares `wakeVersion` 2. What remains is the
  client declaration (WP-W4 on Android, then iOS) and the readings that follow it
  ([the parent's list](push-payloads-content-free-push.md#what-is-left-in-order-with-an-honest-size-re-measured-against-main-on-2026-11-17)).


It starts once [G6](push-payloads-content-free-push.md#p1---content-free-push-the-7-day-production-measure-of-wake-g6) holds; the client declaration is [WP-W4](push-payloads-1-10-4-internal-pushes-and-android-wakes.md#p1---push-payloads-wp-w4-android-envelope-wakes-wakeversion-2).

### P1 - push payloads, WP-W4: Android envelope wakes, `wakeVersion: 2`


_2026-12-14: split from [the push payloads entry](push-payloads-content-free-push.md#p1---push-payloads-carry-nothing-for-google-and-apple-owner-recorded-2026-11-01-decided-and-built-2026-11-02-switch-off-raised-from-p2-on-2026-11-10-by-principle-1-of-the-charter) (owner replan): its steps W4, W5, W3c and W7 move out of `1.10.3`. Design: [content-free-push](../protocols/content-free-push.md)._

3 to 5 days, then a Mi 9T sitting. **Owed by WP-W4 before any version-2 token exists with the switch on, or a woken member's phone admits no one** (WP-W3b's envelope reaches only that path): `onWakePush` handles `envelopeId`, fetches the envelope and routes the `push` answer into `dispatchPush`; the `welcome_request_pending` branch (`processWelcomeRequestBackground`, a full background admission) runs from that wake path in its `WakeOrder` turn, pinned in `WakeAnswerTest`; `PUSH_WAKE_DECLARED.android = 2`. WP-W3b's Mi 9T reading (a new device's admission still wakes a closed member's phone) is read with this sitting, the first build that declares version 2.
