## P2 - Reading owed - A device's KeyPackage pool is topped up while connected, and its last-resort row renewed at half its life

target: 1.10.1
reading-bucket: D
reading-also: G
reading-when: now
reading-fixtures: Mi 9T on dev, a creating web seat, read-only production DB
reading-procedure: Mi 9T connected: a test account creates groups with its account until key_packages_low; PASS = log "[KP] key_packages_low - N one-time package(s) left, topping the pool up now" and prekeys back at 50 with no reconnection. Production read-only: every key_package row from 1.8.7+ has notAfter - createdAt >= 42 days (0 exceptions).

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: restored; the lead takes this reading on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-03: built; what is left is the reading below. The entry used to read "a device's one-time KeyPackage pool is topped up only when it connects" (measured 2026-10-25)._

**What was wrong.** The pool was refilled only when the socket opened, so a device connected
through more than fifty joins was served its static last-resort row (measured on dev during the
`1.4.1-alpha.4` replay). And a round republished the held last-resort package until it ELAPSED, so
every published row died on the server before its device replaced it: on production 2026-12-03,
32 `key_package` rows were elapsed (3 dated, current builds away 13 to 73 days; 29 undated, builds
below `0.18.10` with no round for 84 days), and 109 of the 541 devices that ran a round that week
had republished a package with under 14 days left. An elapsed row costs a FAILED ADD (`404 expired`,
the device left out until it reconnects), not a refused Welcome.

**What is built** ([key-package-pool](../protocols/key-package-pool.md#an-expired-last-resort-row-is-a-rotation-that-waited-for-the-expiry-2026-12-03)):
- the last-resort package is republished only while half its lifetime remains, then reminted
  (`existing_last_resort_key_package`, both platforms) - so a row elapses only after 42 days of
  absence, and `expired` is then the true answer for an idle device;
- a claim leaving fewer than 25 usable packages sends `key_packages_low` to a build from `1.8.7`,
  which runs the connection's round while connected
  ([section](../protocols/key-package-pool.md#a-claim-tells-the-device-its-pool-is-low-2026-12-03));
- the `[KP] one-time pool EMPTY` WARN is unchanged.
No migration.

**The reading that closes it**, once the first alpha carrying it is installed:
1. **Bench phone, dev:** on the Mi 9T (connected, never backgrounded), have a test account create
   groups with the phone's account until the server logs `key_packages_low` for its device; the
   phone's log shows `[KP] key_packages_low - N one-time package(s) left, topping the pool up now`
   and `prekeys/count` reads 50 again WITHOUT a reconnection. PASS on both.
2. **Production, read-only, a week after the stable:** every `key_package` row with
   `deviceAppVersion >= 1.8.7` (so published by such a build) has `notAfter - createdAt >= 42
   days` (0 exceptions), and no such row is elapsed unless its `createdAt` is more than 42 days
   back. Counts only.
