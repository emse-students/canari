## Reading owed - signing out logs no push deregistration 401

target: 1.10.1
reading-bucket: D
reading-also: E
reading-when: now
reading-fixtures: 3 test sessions (Mi 9T, iPhone 12, web seat), read-only dev DB
reading-procedure: Sign in on all three, wait over 15 min, sign out on each; PASS = "[Push] FCM token deregistration refused" in none of the three logs and each device's push_token row gone on dev within the outbox drain interval.

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

Built 2026-11-29: the client no longer sends `DELETE /api/mls/push/unregister/:deviceId` at a sign-out; the revocation ends the device's push rows on the server ([sessions](../sessions.md)). The reading: sign out on the iPhone 12, the Mi 9T and the web, each more than 15 minutes after its sign-in, and read `[Push] FCM token deregistration refused` in none of the three logs. Then, from another account's point of view, the signed-out device's `push_token` row is gone from dev within the outbox's drain interval.

**Procedure for the lead (2026-12-10: the bench, the web and dev; nothing here needs the owner's hand).**

1. Sign in on the iPhone 12, the Mi 9T and a web seat with test accounts, then wait more than 15 minutes.
2. Sign out on each in turn.
3. PASS: `[Push] FCM token deregistration refused` appears in none of the three logs (Mi: logcat or in-app log; iPhone: syslog; web: console).
4. Read-only on dev: each device's `push_token` row is gone within the outbox drain interval.
