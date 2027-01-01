## P1 - Notifications carry nothing readable for Google and Apple: two production readings left

target: 1.12.6

### G6 passed (read 2026-12-24)

The 7-day production measure of `wake` passed ([content-free-push](../protocols/content-free-push-2026-12.md#g6-passed-production-stays-on-push_mode--wake-for-good-read-2026-12-24)).

### P1 - push payloads carry nothing for Google and Apple (owner, recorded 2026-11-01; decided and built 2026-11-02, switch OFF; raised from P2 on 2026-11-10 by principle 1 of the charter)

Everything that is code is built and shipped: every push is a wake, Google and Apple see no content, and no full push path exists any more (owner, 2026-12-27, [content-free-push section 15](../protocols/content-free-push-2026-12.md#15-no-full-push-exists-any-more-owner-2026-12-27); G6 passed 2026-12-24, [content-free-push](../protocols/content-free-push.md)). Android declares `wakeVersion` 2 (WP-W4, read on the Mi 9T), iOS since `1.12.0` (WP-W5). Two readings are left, both on a build that carries the removal:

1. **Production `push_wake_daily` rows under `envelope` and the unnotified count** (the lead, read-only, a few days after the stable carrying this change is installed): the `envelope` rows by `platform` and `notification_state` (an iPhone with notifications denied is woken and never fetches), and `push_delivery_daily` `failed` / `wake-undeclared` per day and platform, which is the population of builds under the `1.12.0` floor that no longer get any notification. If that count does not fall week over week, say so to the owner (the floor is enforced in the client only).
2. **Airplane mode on iOS, on a `1.12.6` pre-release installed on the bench iPhone** (iOS declares the wake since `1.12.0`): send a message from another account, then switch airplane mode on right after the send arrives; the lock screen shows the "could not be loaded" sentence and the app log shows `outcome=fallback cause=wake-transport`. The Android half passed on the Mi 9T (2026-11-20). Taken on 2027-01-02 with the other iPhone readings (owner, 2027-01-01: the bench iPhone is plugged back in that day); if it still is not detected, the row is dropped on 2027-01-13 with the iPhone sitting of 2026-12-19 and the tests as evidence ([as built](../protocols/content-free-push-wp-w5.md#bench-reading-2026-12-19)).

What this entry waited on is done: WP-W7 (the removal of the full path, held migration core 056 dropping `push_mode`) and the `wakeCapable` drop (held migration chat-delivery 245) have their approval lines merged in `infrastructure/migration-approvals.txt` ([content-free-push section 15](../protocols/content-free-push-2026-12.md#15-no-full-push-exists-any-more-owner-2026-12-27)). Read the production migration ledger first (read-only) to see whether each ran; reading 1 above is taken a few days after the deploy that carries them.
