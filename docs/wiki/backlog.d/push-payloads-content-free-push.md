## P1 - Push payloads: nothing for Google and Apple, what is left after G6

target: 1.12.4

### G6 passed (read 2026-12-24)

The 7-day production measure of `wake` passes: android `woken - served - foreground` over 2026-12-17 to 12-23 is 0 in total (3, -1, 0, 0, -1, -1, 0 per day; 3 of 1054 summing the positive days, 0.28 %, under 1 % on every day), and iOS read apart (12-21 to 12-23) is 4 unfetched of 510 woken (0.8 %). Production stays on wake for good (lead, 2026-12-24); **there is no `push_mode` switch any more (2026-12-25, [section 13](../protocols/content-free-push-2026-12.md#13-the-switch-is-gone-2026-12-25)): the server wakes every device that declared a version, and a payload-shape guard asserts nothing named reaches FCM or APNs for it.** The queries and the reading are in [content-free-push](../protocols/content-free-push-2026-12.md#g6-passed-production-stays-on-push_mode--wake-for-good-read-2026-12-24).

**Step 2, the internal pushes (`sendPushToUser`: salons, social, forms, the call ring): nothing is left to BUILD** (its own entry was closed 2026-12-19). The server half (WP-W3, migration 046 `push_envelope`, `GET /mls/push/wake?envelopeId=`) is inert until a client declares `wakeVersion` 2. Android declares it (WP-W4, built 2026-12-16; read on the Mi 9T 2026-12-19, its step 6 failure fixed by `HeldFrames.admission` (#5042) and read PASS, readings, [as built](../protocols/content-free-push-wp-w4.md)) and iOS declares it (WP-W5, shipped in `1.12.0`, [as built](../protocols/content-free-push-wp-w5.md)). What remains is only what depends on G6 above: the production `push_wake_daily` rows under `envelope` once a stable carrying both declarations is installed, and the switch staying on `wake` while `unfetched_pct` holds ([design](../protocols/content-free-push.md)).

### P1 - push payloads carry nothing for Google and Apple (owner, recorded 2026-11-01; decided and built 2026-11-02, switch OFF; raised from P2 on 2026-11-10 by principle 1 of the charter)

Production `envelope` reading, closed: read 2026-12-27 (lead, read-only, `push_delivery_daily` code `envelope`, 12-23 to 12-26): android woken 258, fetched (served+gone) 254, so 1.6 % (foreground is not split by code: an upper bound); ios woken 176, fetched 164, so 12 unfetched (6.8 %), of which 8 of the 182 iOS internal wakes since 12-23 went to devices with `notification_state=off` (woken, never fetch), leaving about 4 (about 2 %). The envelope path holds.

Built and in production on `wake`: the wake send and `GET /api/mls/push/wake`, the `push_delivery_daily` counters, the live `push.mode` in `/api/version` and the privacy policy, the Android readings, and the Android and iOS declarations of `wakeVersion` 2 (WP-W4 `1.11.1`, WP-W5 `1.12.0`, [WP-W4](../protocols/content-free-push-wp-w4.md), [WP-W5](../protocols/content-free-push-wp-w5.md)). The mechanism is in [content-free-push](../protocols/content-free-push.md). What is left:

1. **Airplane mode on iOS** (iOS declares the wake since `1.12.0`): airplane mode right after the send arrives shows the "could not be loaded" sentence and `outcome=fallback cause=wake-transport`. The Android half passed on the Mi 9T (2026-11-20). Deferred with the other iPhone readings to `1.12.4` (owner, 2026-12-23: the bench iPhone is not reachable); if the iPhone is not back by 2027-01-13 the row is dropped with the iPhone sitting of 2026-12-19 and the tests as evidence ([as built](../protocols/content-free-push-wp-w5.md#bench-reading-2026-12-19)).

What depends on this entry is `WP-W7` ([retire the full path](push-payloads-w7-retire-the-full-path.md)) and [dropping `wakeCapable`](push-payloads-1-10-5-ios-wakes-and-wakecapable.md).
