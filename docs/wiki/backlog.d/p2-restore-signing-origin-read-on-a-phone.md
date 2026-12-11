## Reading owed - P2 - the restore signing origin: the production half

target: 1.10.1
reading-bucket: G
reading-when: now
reading-fixtures: read-only production core-service log
reading-procedure: Grep the retained window for "[RESTORE] key registered"; PASS = at least one line for a Play-installed phone. Zero lines with Play installs present is the FAIL that names the next fix; if none, widen the window and record it.

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: kept as a reading the lead takes on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

Built 2026-11-23 ([account-restore](../account-restore.md#a-build-the-estate-does-not-vouch-for-is-known-before-any-key-2026-11-23)): the restore plugin's `signing_origins` reads this APK's `android:apk-key-hash:` origin, and the client mints a restore key only when the registration options' `origins` include it. The dev half read PASS on the bench Mi 9T (`1.8.0-alpha.3`, `1.8.1-alpha.2`, [sitting](../device-verification.md#the-readings-of-2026-11-23-180-alpha3-the-form-booking-and-event-pushes-the-restore-on-the-upload-key-the-share-logos)).

**Left, and only this:** on production, core-service still logs `[RESTORE] key registered` for Play-installed phones (a Play build whose read disagreed would register nothing, and only this count would show it).

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. On production, read-only, grep the core-service log over the retained window for `[RESTORE] key registered`.
2. PASS: at least one such line for a Play-installed phone (a Play build whose origin read disagreed would register nothing).
3. If none appears, widen the window and record it; a count of zero with Play installs present is the FAIL that names the next fix.
