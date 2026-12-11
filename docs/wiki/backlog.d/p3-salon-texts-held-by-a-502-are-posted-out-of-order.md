## P3 - Reading owed - Salon texts held by a `502` are posted in the order their backoffs end, not the order they were written

target: 1.10.1
reading-bucket: E
reading-when: now
reading-fixtures: dev fixture map (dev-environment.md): iPhone 12 with a dev account in a community salon, a second seat, and `fault.mjs status-unsent 502` on a web seat or a dev social-service stop (private notes)
reading-procedure: Write T1, stop dev social-service ~80 s, write T2..T6, restart it, write T7 and T8; PASS = T1..T8 appear once each in written order with no failure marker, also on a second device. Record the build number.

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: kept as a reading the lead takes on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-11-22: moved to 1.8.0 when 1.7.3 shipped._

_2026-11-20: moved to 1.7.2 when 1.7.1 shipped._

_2026-11-20: moved to 1.7.3 when 1.7.2 shipped._

Built 2026-11-22: one ordered lane per salon (`salonSendLane.ts`, `deliverSalonSend`), drill pinned by `useMessaging.salonOrder.svelte.test.ts`, mechanism in [chat](../frontend/modules/chat.md#a-salon-is-received-in-the-order-it-was-written-one-lane-per-salon-2026-11-22). Mi 9T (`1.7.3-alpha.6`) PASSES. Owed (LEAD): the iPhone 12 outage drill on a current build (dev `social-service` stopped ~80 s, write T1 before, T2..T6 during, T7 T8 after; expect T1..T8 once each, in order, no "Echec"), where it failed on `alpha.5`.

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. On the iPhone 12 with a current dev build, open a dev community salon.
2. Write T1 normally, stop dev `social-service` for about 80 s, write T2..T6 during the outage, restart it, then write T7 and T8.
3. PASS: the salon shows T1..T8 once each, in written order, with no 'Echec' on any of them (also on a second device of the salon).
4. Record the build number; the failure was on `alpha.5`.
