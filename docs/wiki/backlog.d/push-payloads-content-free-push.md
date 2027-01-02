## P1 - Notifications carry nothing readable for Google and Apple: one production reading left

target: 1.12.6

### G6 passed (read 2026-12-24)

The 7-day production measure of `wake` passed ([content-free-push](../protocols/content-free-push-2026-12.md#g6-passed-production-stays-on-push_mode--wake-for-good-read-2026-12-24)).

### P1 - push payloads carry nothing for Google and Apple (owner, recorded 2026-11-01; decided and built 2026-11-02, switch OFF; raised from P2 on 2026-11-10 by principle 1 of the charter)

Everything that is code is built and shipped: every push is a wake, Google and Apple see no content, and no full push path exists any more (owner, 2026-12-27, [content-free-push section 15](../protocols/content-free-push-2026-12.md#15-no-full-push-exists-any-more-owner-2026-12-27); G6 passed 2026-12-24, [content-free-push](../protocols/content-free-push.md)). Android declares `wakeVersion` 2 (WP-W4, read on the Mi 9T), iOS since `1.12.0` (WP-W5). One reading is left:

1. **Production `push_delivery_daily` `failed` / `wake-undeclared`, per day and platform** (the lead, read-only): the builds under the `1.12.0` floor that no longer get a notification. Read 2027-01-02: no `envelope` kind exists any more in `push_wake_daily` (the full path is gone); iOS 21 on 2027-01-01 (the `1.12.5` stable day), 0 so far on 01-02, Android 0. Read again on 2027-01-08 for the week-over-week fall, then delete this entry, or tell the owner if it does not fall (the floor is enforced in the client only).

The iOS airplane reading PASSED on 2027-01-02 on `1.12.6-alpha.6`: the sender posted, airplane mode went on about 1 s later, the lock screen said "A message could not be loaded. Open Canari to read it." and syslog showed `[CanariNSE] outcome=fallback cause=wake-transport stage=wake-fetch peakMB=4`. The Android half passed on the Mi 9T (2026-11-20).

What this entry waited on is done: WP-W7 (the removal of the full path, held migration core 056 dropping `push_mode`) and the `wakeCapable` drop (held migration chat-delivery 245) have their approval lines merged in `infrastructure/migration-approvals.txt` ([content-free-push section 15](../protocols/content-free-push-2026-12.md#15-no-full-push-exists-any-more-owner-2026-12-27)). Read the production migration ledger first (read-only) to see whether each ran; reading 1 above is taken a few days after the deploy that carries them.
