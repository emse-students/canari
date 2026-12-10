## P2 - Reading owed - the new-device alert posted once on the Mi 9T (2026-11-01)

target: 1.10.1

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._

The device-notice ledger's markers were refused by the filesystem (name too long) from
1.4.1-alpha.2 to 1.6.0, so the background engines never posted "a new device was added to your
account"; 1.6.1 names them by the key's SHA-256
([mls-protocol](../protocols/mls-protocol.md#new-device-notices-decided-by-the-user-2026-10-22-refined-the-same-day)).
The fix is proven by `cargo test` only. **Owed:** on the Mi 9T running the build that carries it,
with the app closed, add a device to the bench account, and read the local notification posted
ONCE (and not again on the next push or app open), with no `[DEVICE_NOTICE] marker ... not written`
line in the log. **And, right after the update and before the app's first open**, push a heal
commit naming an OLD device of the account: no "new device" notification may appear, and the log
must show the service's `new-device key(s) held - the app has not pre-claimed this account` line
until the first open writes the pre-claim marker. Closes with that reading.

**2026-11-14: the block that read #3550 (the revoked device's alert, deferred check at registration) left this entry** - #3550 is not in `v1.6.12`, and a reading of unshipped code is deleted (owner); it is refiled when #3550 ships in a pre-release. The 2026-11-14 defect reading (alert kept after a forced restart, a SPA navigation and a reload) stays the baseline ([mls-protocol](../protocols/mls-protocol.md)).

**Mi 9T, 2026-11-16 (`1.7.0-alpha.2`, dev): the first half READ.** App dead (no process); `newdevice.mjs` added a device to the account from the web: `CanariFCM: decryptProto: 1 new device(s) on this account - local notification`, the shade row "Nouvel appareil / Un nouvel appareil a ete ajoute a votre compte...", ONE posting line in the whole window, no `[DEVICE_NOTICE] marker ... not written`, and opening the app raised no second one. **Left: the heal commit naming an OLD device right after an update and before the app's first open** (it needs an update to stage, on a pre-release after `alpha.2`).
