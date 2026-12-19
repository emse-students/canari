# The bench: devices, accounts, estates and the rules of a reading

Purpose: what the bench is, what it can and cannot settle, and the rules a reading follows so that its verdict can be
believed. The checks are in [device-verification](device-verification.md); the setup commands in
[device-driving](device-driving.md).

## Devices

| Device | Role | Notes |
| --- | --- | --- |
| Mi 9T (LineageOS, Android) | bench phone, ours | release APK sideloaded; no SIM; no display cutout; reports 436 CSS px |
| iPhone 12 (iOS 27, Liquid Glass) | bench phone, ours | TestFlight builds only; store WebView not inspectable |
| Web seats | the rig's Chrome profiles over CDP | any peer; also the second account of a push check |
| Pixel 6a | the owner's personal phone | observation only: no agent installs, resets, signs in over or drives it |

- The Mi 9T also carries the owner's other apps and real notifications: every adb tap goes through a guard refusing
  `y < 300` or a focused window that is not Canari, screenshots are cropped below `y = 300` before reading, the device is
  unlocked with `input text` (never an account password), only Canari is opened, and only your own test notification is
  tapped, by its marker text. Hardware the bench lacks (Android 9-12, a second Android 13+ maker, an iPad, iOS 16, a SIM, a
  physical tilt, a face or finger enrolled for a person, a school mailbox) means a reading is closed with its reason and
  the named test that covers it ([readings owed](device-readings-owed.md)).

## Rules of a reading

- **Know what the build is first.** Read it from the device (`dumpsys package`, Settings > A propos), date the code from a
  string the running app logs (`git log -S "<line>"`), never from `versionName`. Take only rows whose code is in the
  installed alpha (`git merge-base --is-ancestor` or `git grep` on the tag), because a row built after the tag is not read.
- **Know which estate the build points at**, from the client's own request origins, not the build name. The harness test
  population lives on the LOCAL estate; a phone on dev has neither those accounts nor MLS state, so "Aucune discussion"
  there is the expected reading of a new device. A STABLE build talks to production: bench readings use an alpha on dev.
- **A check names the log lines that decide it.** "It looked right" is not a check. A hand reading states verdicts only
  (build, device, the lines seen); a viewer-side sound or picture verdict is by element state or timestamps, never by ear.
- **Test the artifact attached to the release** (or a `workflow_dispatch` `android-release` artifact, which attaches nothing
  and expires), never a local re-sign: a re-signed release cannot be installed over the app without an uninstall.
- **A real device, genuinely.** Screen really locked and app really killed for a push check: a backgrounded app is a different
  path and proves nothing about the one under test. Never confirm a Doze or background reading with workstation-side cuts:
  use phone-side triggers.
- **A strict read of the iPhone's factory wipe needs the BENCH build, not an alpha.** `graine_seeds.json` sits in the
  App Group, which a backup excludes, so a backup read of a store build is PASS-weak (1.11.2-alpha.1). On a `local_url`
  build `bun archive/footprint.mjs --device <iphone seat>` lists both containers through `bench_native_store`
  (`nativeResidue`: `graine_seeds.json`, `mls.bin`, `push_secret.txt` all count) and a wiped phone reads `residue 0`;
  a build that cannot be asked voids the verdict instead of passing it.
- **A wipe or revoke check asserts the disk state** (database count, storage estimate, native residue), never only
  `[RESET] done`, because the log reports the steps that ran. A race or lifecycle class is closed by lettered checks one at
  a time, never by a fix written against a lifecycle bug nobody has seen.
- **A staged reading says how the state was emulated** and that it is not the physical case (rotation, density, throttled
  link, seeded biometric proof).
- **Leave the estate and the phones as found.** Delete fixtures by an allowlist on the marker role and title and read zero
  memberships afterwards (an undeclared membership reattributes whatever the next run measures); put back `font_scale`
  0.85, density 396, gestural navigation, the ADB keyboard, revoked grants, the "Rester connecte" box as recorded; record
  every dev write in the harness `WRITTEN-IDS.txt`. The 396 dpi display override is the owner's and is never lost.
- **Dev only for writes.** A production reading is read-only: a session where `SHOW default_transaction_read_only` printed `on`
  first, logs by `docker logs --since`, aggregates only in the public repo (no id, name or text pointing at a member). The
  production host belongs to the school IT department: a read-only account does not work around a refusal and a runner-owned
  `.env` is not edited.
- **A failure earns a defect entry with its captured log** (a failure with no log is worth almost nothing); a pass earns a
  line in the plan, not a page. Only the leading-edge result of a reading goes in the repository, never screenshots.
- **A reading the lead can take on the bench is done by the lead, never deleted** (owner, 2026-12-10). A reading that needs the
  owner's own hand (his account, a console click, a physical gesture the driver cannot make) or a real school mailbox is
  considered passed and deleted (owner, 2026-12-07); a reading of code not shipped in a STABLE is deleted outright. A dropped
  reading is not a PASS: the mechanism stays covered by its tests and logs.
- **Hardware check and push to `main` are exclusive**: each CD deploy restarts every container and destroys the logs that would
  carry the report.

## Accounts and dev fixtures

- The bench accounts are fictional dev accounts: `gamma` is the bench's dev global admin (`users.admin`, restored after a
  dev reset by the one statement in [dev-environment](infrastructure/dev-environment.md)); `delta` is the non-admin BDE
  moderator (a permanent membership of the fixture "BDE Fictif" with `MODERATE`; it must NOT become an admin, because an admin
  moderates everything and no tombstone shows); `alpha` and `beta` are ordinary students. Their rights live in DEV's database,
  never in the identity provider (shared with production). A dev reset removes the moderator membership; re-adding it is
  the owner's to approve.
- Drive dev without typing a password: from a signed-in dev page `POST /api/auth/refresh` (cookie) returns an `access_token` for
  `Authorization: Bearer`. Create fixtures through the app's routes (`POST /api/associations/admin`, `POST /api/posts` with
  `associationId`, `.../comments` with `parentId` and `associationId`) and remove them with `DELETE /api/posts/:id` and
  `DELETE /api/associations/:id`; a comment's id is not in its create answer (read `GET /api/posts/:id/comments`).
- Credentials: read the PIN or login through the harness `accounts` helper over stdin and print nothing; never open the
  identity-provider credentials file.
- Undo a reversible dev pre-live suspension: no product route lifts one; SELECT the account's `live_cuts` rows, DELETE exactly
  those live ids, check `count(*)` (`content_reports` stay).
- A live needs real video, so it is never left standing as a fixture: end it through the product.
