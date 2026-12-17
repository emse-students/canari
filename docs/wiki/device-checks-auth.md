# Sign-in, PIN, biometric and account checks

Purpose: checks of the login path, the device key, biometrics, offline unlock and multi-account state. Each ends with the state a reading must leave.

Each check lists its devices, preconditions, steps, the expected result and what a failure looks like. "Owed" names where the check was last recorded as unread ([readings owed](device-readings-owed.md)).

## G. Biometrics

**Devices / needs:** Both phones.

1. Enable from the profile screen: on iOS the prompt shows two app-supplied lines (action title + generic confirmation); Android stacks title+subtitle+description plus its own hint; no string may name a sensor (no Face ID on Android, no fingerprint on Face-ID-only iPhone).
2. Relaunch and unlock by face/finger: login completes, no fallback to the PIN modal; logs `[BIOMETRIC] Biometric login attempt`, `[BIOMETRIC] Authenticating for userId=... via device keystore...`, and decisive `[BIOMETRIC] Skipping PIN verification - using device keystore...` (its absence with the two others present = the v0.11.4 failure).
3. `[LOGIN] Call ignored, a login already owns the flow` must appear nowhere (`isLoginInProgress` one flag, two owners).
4. Biometric session persists messages: zero `Failed to decrypt SQLite row`, one biometric prompt per login, `MLS state loaded from mls.bin (native).`, and `[HISTORY_BUNDLE] Full history sent: N message(s)` with N grown by messages received under biometrics; `[FCM_CACHE] Injection done: 1/1`.
5. The PIN modal keeps its "use biometrics" button when enrolled.
6. Disable, relaunch: PIN required, biometric sheet never appears.

**Status:** standing check, run per release candidate.

## L. A revoked device coming back

**Devices / needs:**

1. From a second device delete this device in the dev panel (or use one already deleted);
2. Relaunch the deleted device and log in. Verdict: `[MLS] Device <old> was revoked - re-enrolled as <new>`, panel lists the new id, device receives again. Registration answers `403 DEVICE_REVOKED`; the client re-enrols under a fresh identity. Costs that device's local history by design: never run on a device whose messages you want.

**Status:** recovery never seen run on hardware.

## N. Offline unlock and promotion

**Devices / needs:** Both platforms. Needs biometrics enrolled or "rester connecte" on (a PIN-only account is EXPECTED to fail offline).

1. Sign in, exchange messages, force-quit;
2. Flight mode, launch;
3. Biometric prompt appears fast (the version gate is short-circuited offline: a ~26 s hang before the prompt means it is not), list opens on local history, `[LOGIN] Offline unlock (no token) - local session, will promote on reconnect.`, offline banner;
4. Send a message: stays `pending`, log `[OUTBOX] Flush skipped - offline; the queue is kept intact for the next reconnect.`, repeated `transient failure (attempt N)` = FAIL (queue burning backoff);
5. Disable flight mode: in order `[PROMOTE] Access token acquired`, `[WS] Connected to Chat Gateway`, outbox drains, message `sent`, banner clears, peer's messages arrive;
6. Session death: unlock offline, revoke that session from Reglages > Connexions actives on another device, restore network: `[PROMOTE] Session expired while offline - signing out.` then `/login`; sign back in and confirm the full local history is still there (losing it = logout wiped the encrypted store).

**Status:** owed on both platforms.

## P. Refresh cookie surviving a kill

**Devices / needs:** iOS.

1. Sign in, use the app 5+ min so a refresh happened (the stored cookie is not the login one);
2. Background, wait for suspension, swipe it out of the switcher;
3. Relaunch: must be signed in first try;
4. Repeat immediately (a replay-revoked session looks fine for one launch). Remedy if it fails is not a flush (none exists): stop depending on the jar's durability, e.g. mirror the rotation into the keychain like the device key.

**Fails when:** login screen, or signed in with nothing in it; server side confirm via `revokedReason` replay on the session row.

**Status:** owed on iOS.

## Check T - the redirect URI an iOS build asks Authentik for

**Devices / needs:** iPhone 12 (settles the iPad too: `platform()` is compiled into the iOS target). Preconditions: a build carrying `tauri-plugin-os`.

1. Fresh launch, tap Sign in.
2. One log line is the verdict: `login returnTo=/chat uri=fr.emse.canari://callback`.
3. The login page arrives in an `ASWebAuthenticationSession` sheet (Done button, `auth.canari-emse.fr` host above the page).
4. Finish login: `/auth/callback` runs, conversation list appears. Server-side cross-check: grep the miconnect server container log (`--since 10m`) for `authorize | tail -3` to see the request's `redirect_uri`, `status`, `user_agent`. Does NOT settle iPad layout, which nothing has measured.

**Fails when:** any `uri=` containing `tauri://localhost`, or the app's own view navigating to Authentik.

**Status:** OWED on iOS.

## Check U - biometric cadence (every 12 h skips the sheet, every time keeps it)

**Devices / needs:** Mi 9T (no enrolled finger there, so a prompted read ends in `Authentication error: 11` and the PIN modal) and iPhone 12. Preconditions: build with `getKeyBytesUnattended`, biometrics enabled; check G still holds (enabling records no proof, first relaunch prompts).

1. Default Every 12 h, cold launch: sheet appears, unlock; expect `[BIOMETRIC] Prompt due (cadence=every_12h, lastPrompted=never)`.
2. Kill and relaunch within 12 h: no sheet at all (neither OS prompt nor in-app `BiometricBottomSheet`), list appears; expect `Prompt skipped` and native `retrieve_device_key: unattended read (no biometric sheet)`; messages persist.
3. Switch to Every time: sheet on EVERY launch (iOS: `getKeyBytes`, the `.userPresence` item).
4. Back to Every 12 h, biometrics off then on: radio keeps Every 12 h, next launch prompts.
5. From the PIN modal tap "use biometrics" inside the window: sheet MUST appear (that button never reads unattended; log `unattended=false`). Expected: proof 13 h old, or in the future (clock set back), is due. Verified: `biometricCadence.ts` logs `Prompt due/skipped`, `auth_biometric_no_user` in sessionAuth.ts, typed `KEYSTORE_KEY_UNAVAILABLE` in IMlsService.ts.

**Fails when:** `[BIOMETRIC] Failed - no local user found.` Status: OWED a real finger (proof written by a real success), the Settings radio (step 4), and all of iOS; the decision table on the Mi 9T passed with seeded proof (`canari_biometric_last_prompted_unlock_at`).

## AS. Two accounts on one iPhone install (A, B, A, B)

**Devices / needs:** iPhone 12 (`tools/ios-device` for the device log); a pre-release carrying the per-account MLS slot; accounts A and B (B never signed in on this install); a third device with a DM to each. Watch `[MLS_ACCOUNT]`, `[MLS]`, `[CanariPush]`.

1. With A's DM open, sign out and sign in as B: `slot selected for the signing-in account: Moved { parked_other: true, unparked: false }`, `slot state parked`, the extension's copy of A's state removed; lock the phone: a write to B notifies WITH content, a write to A without content and with no write naming A.
2. B to A: `Moved { parked_other: true, unparked: true }`, A's history opens, the locked-phone notification for A shows content.
3. A to B and a kill and relaunch: `mirror to App Group done`, no `mirror mls.bin failed`.
4. Reboot, unlock once, lock: content shows.
5. With A last signed in, sign in as B and take "forgot PIN": `the PIN reset is staged` then `committed`, no sweeping `terminer_session_mls`, A's parked state sha256 unchanged; with the network cut before the reset: `rolled back` and B's old PIN works.
6. On a second install holding an old build signed in as A, install the pre-release over it and sign in as B with one wrong PIN: the slot's state of unproven owner is set aside (`unproven.residue-<n>`), B meets its own ordinary PIN gate, never "Mon PIN a change sur un autre appareil"; A signing in is offered the set-aside state and its history opens.
7. With A parked and B signed in, revoke this phone from another device: `another account's MLS state is on this install - only the revoked account is wiped`, no `[DEL-LOCAL]` for B, B's keystore alias absent, A signs in with history.
8. At B's PIN gate take "forgot PIN" and kill the app at `the PIN reset is staged`: relaunch online adopts it and commits or rolls back; offline shows "La reinitialisation de votre PIN attend la reponse du serveur".
9. Over the whole run these greps are ZERO: `TWO STATES`, `cut part-way`, `superseded`, `not the push's account`, `no keystore entry can be named`, `wipe did not finish`, `[DEL-LOCAL]`, `after its erasure` (`residue` only on 4c's install).
10. `xcrun devicectl device info files` on the app container and App Group: no 64-hex directory under `mls_accounts/`, no `.parking/.unparking/.resetting/.committed`, `mls.owner` names A, the App Group `mls.bin` sha256 equals the slot's.
11. Mirror cost under about 100 ms between the two `didBecomeActive` mirror lines; a `waited N ms for the state lock` in the hundreds is a main-thread stall. Any step-5 hit, missing content in 1-4, a leftover B key in 4d or a step-6 entry blocks a stable carrying the slot.

## Revocation wipe read off the disk (not the log)

**Devices / needs:** A1 (Android) and a web device; harness `footprint.mjs --device <d>` (now under tools/cross-client-harness/archive/).

1. Revocation wipe read off the disk (not the log).
2. Steps: 1. revoke the device from another device's panel (allowlist delete); 2. run footprint on the revoked device.
3. Expected phone: `residue: 0`, `identityKeys: 0`, localStorage/sessionStorage/caches 0, verdict `nothing of the account remains`; logcat `[RESET] wiping` -> `[RESET] native wipe removed N entries, 0 failed` -> `[RESET] done` in ~55 ms with no crash.
4. An OFFLINE device never gets the `device_revoked` frame; one reload with a network lands the deferred wipe (`isDeviceRevoked` answers false when the server is unreachable: a transport failure is not an answer), `canariDatabases 1 -> 0`.

**Fails when:** `STATE PRESENT`, residue paths, or `FATAL EXCEPTION` right after `[RESET] wiping`.

## Test redaction of old log lines after an upgrade (Mi 9T)

1. Steps: 1. on the old build write the old unredacted lines verbatim into `CanariDBLog` as one chunk over CDP; 2.
2. `adb install -r` the new APK; 3. export the log three times.
3. Expected: `contact="[N chars]" text="[N chars]"`, header counts the values redacted at read; the `[APPLOG] ... redacted at read` line repeats on each export until the ring rolls over (stored records are not rewritten, by design).

## See also

[Index of device verification](device-verification.md), [bench rules](device-bench.md), [driving the phones](device-driving.md).
