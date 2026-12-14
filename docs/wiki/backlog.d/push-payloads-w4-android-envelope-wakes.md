## P1 - push payloads, WP-W4: Android envelope wakes, `wakeVersion: 2`

target: 1.10.4

_2026-12-14: split from [the push payloads entry](push-payloads-carry-nothing-for-google-and-apple.md) (owner replan): its steps W4, W5, W3c and W7 move out of `1.10.3`. Design: [content-free-push](../protocols/content-free-push.md)._

3 to 5 days, then a Mi 9T sitting. **Owed by WP-W4 before any version-2 token exists with the switch on, or a woken member's phone admits no one** (WP-W3b's envelope reaches only that path): `onWakePush` handles `envelopeId`, fetches the envelope and routes the `push` answer into `dispatchPush`; the `welcome_request_pending` branch (`processWelcomeRequestBackground`, a full background admission) runs from that wake path in its `WakeOrder` turn, pinned in `WakeAnswerTest`; `PUSH_WAKE_DECLARED.android = 2`. WP-W3b's Mi 9T reading (a new device's admission still wakes a closed member's phone) is read with this sitting, the first build that declares version 2.
