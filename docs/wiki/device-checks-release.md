# Release checks: smoke, update path, shrunk APK, migration, switches

Purpose: the checks that gate a pre-release or a stable. The standing smoke is taken on both phones for every alpha; the others when their area changed.

Each check lists its devices, preconditions, steps, the expected result and what a failure looks like. "Owed" names where the check was last recorded as unread ([readings owed](device-readings-owed.md)).

## Smoke on both phones for each alpha (the standing smoke)

**Devices / needs:** 1. Install: Mi 9T `adb install -r` of the release APK (versionCode up, data kept); iPhone TestFlight Update then `apps list`.

1. Cold start to the conversation list (Mi `am start -W`; iPhone OS-kill then launch, no PIN prompt).
2. Send and receive in a test conversation with a web seat.
3. Feed video plays (Mi `currentTime` advances; iPhone two screenshots 4 s apart).
4. Push with the app killed (Mi `am kill` after Home: `type=wake`, notification on `canari_messages_v3`; iPhone OS kill: banner in ~6 s).
5. No error banner, 0 `E`/`F` Canari lines. Fixtures are test accounts only.

## O. Update target and blocking version gate

**Devices / needs:** Android.

1. The Kotlin `recordInstallerPackage` compiles (only a `workflow_dispatch` of android.yml compiles it);
2. The target follows the install source: Play-installed build offers the Play Store, sideloaded CI APK offers the APK; capture `[appVersion] install source: ...` with `tools/android/verify-on-device.py`, both sides;
3. In `/admin/platform` raise `minClientVersion` above the running version, confirm the app blocks with a button to the right destination, then RESET it. `installer_package.txt` is read at run time via `get_installer_package`.

**Status:** owed on Android.

## Check R - release (R8-shrunk) APK still behaves

**Devices / needs:** Mi 9T (any Android phone). Preconditions: the release artifact built with minify on (`bun a1apk.mjs --release`, or the shipped `app-universal-release.apk` downloaded BY ASSET ID, see TRAP); it talks to production, so no campaign row is graded on it.

1. Cold launch, own background shows `#070B12` dark / `#F9FBFF` light (`windowBackground` = `@color/app_background`), never grey; assert losslessly via the APK resource table.
2. A notification with a face: trigger a social push from an association that has a logo and require both the face in the shade AND `decodeSampled: <W>x<H> -> inSampleSize=<n>, target=<t>` in logcat (that line separates "avatar arrived" from "fallback looked fine").
3. The notification channels (`canari_messages`, `canari_mentions`, `canari_calls`, `canari_social`, `canari_forms`; the reactions channel was retired 2026-12-27) are still named in French with descriptions (shrinking strips `strings.xml` entries silently).
4. Read `env(safe-area-inset-top)` and `-bottom` over CDP, both non-zero.
5. A file picker, a dialog AND the biometric prompt open (no `InflateException`, return to `MainActivity` without crash).
6. `aapt2 dump` of the artifact shows `allowBackup=false` AND `dataExtractionRules` resolved (the artifact is the only witness: the shrinker renames `xml/data_extraction_rules` so `unzip | grep` finds nothing, and `dumpsys` on Android 16 does not print it). Expected: all six hold.

**Fails when:** grey flash, initials disc instead of the face, English or missing channel names, zero insets, a crash in the inflater.

**Status:** steps 1,3,4,5,6 passed on the shipped release APK; step 2 OWED on the release build (debug-build fixture already proven).

## Migration on dev

1. Migration-on-dev reading: `schema_migrations` holds the file's checksum; a held (non-additive) migration logs "is held ...
2. APPROVED", takes a backup right before (`taking a backup ...`, `backup taken`), applies and COMMITs; a plain additive one applies with no backup; the service's log after the restart has no WARN/ERROR.

## CKS. The checkpoint-skip switch on dev

> **2026-12-26: the switch is removed**; the deferral is always on native mobile, so there is no `/admin/platform` row to
> move and no `"checkpointSkip"` answer to wait for (it is the constant `on`). Run the protocol below on any build.

**Devices / needs:** Mi 9T and iPhone 12.

Preconditions, each asserted:

- A pre-release carrying the switch serves dev (`GET https://dev.canari-emse.fr/api/version` has a `checkpointSkip` field) and is installed.
- The switch is on: as the dev global admin at `/admin/platform`, "Sauvegarde de l'etat de chiffrement apres reception" set to "Differee"; `/api/version` answers `"checkpointSkip":{"mode":"on"}`.
- The phone read it (it re-reads only at a version check on focus, back online or visibility). After relaunch the log shows `[MLS] Checkpoint skip ON ...`; without it the run is a control.
- A DM with a peer driven from the harness Chrome sends NUMBERED messages.

The checkpoint-skip switch on dev (`platform_config.checkpoint_skip_mode`). **The switch stays `off` in production until both readings pass on both phones.** With it `on`, a receive-only live drain defers its MLS checkpoint to the next send, commit, background edge or logout, until 100 receive generations are unsaved. CKS-1, a kill DURING a drain of more than 100 frames:

1. Phone on the feed; the peer sends `live-1..live-10`.
2. Kill (Mi 9T `am force-stop` is fine here; iPhone swipe away).
3. The peer sends `dead-1..dead-300`.
4. Relaunch, unlock, kill again during the catch-up: right after unlock, a second or two later, and just after `Encrypted state checkpoint persisted. Covers ...`.
5. Relaunch, open the DM: all 310 messages once, in order; no `live-ahead`, no `unreadable for good`, no duplicate; at least one `Covers N receive generations left by M skipped drains`. CKS-2, away for hours, two runs: (a) killed (HOME then `am kill` with `pidof` empty, never `force-stop`; iPhone swipe away), (b) backgrounded only (the native resume reload path that can say `live-ahead`, expected and lossless).
   - Over at least 3 hours the peer sends one numbered message every about 15 min and once a burst of 50; note every notification; then open, unlock and open the DM: every message once and in order, every notification matches a message, no duplicate. A background push decrypts read-only from `mls.bin` (behind by up to 99 generations) and never writes it.
   - Pass on both phones: the lead flips production at `/admin/platform`; the verdict, build, phone and counts go to [open-questions](open-questions.md#the-readings-owed-before-the-flip).

**Fails when:** a missing, doubled or unreadable message or notification: the switch goes back to `off` on dev at once.

## See also

[Index of device verification](device-verification.md), [bench rules](device-bench.md), [driving the phones](device-driving.md).
