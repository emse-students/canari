# MLS state at rest, PIN and unlock, and erasing a revoked device

Everything this device keeps about an account is sealed under the device key (the at-rest key). This page holds the rules for changing that key, for the unlock paths that read it, and for the erasure that runs when the server revokes the device or the user resets it. Read it before adding an encrypted store, touching a PIN or unlock path, or adding any file the app writes to disk: a wipe that misses one file leaves a revoked phone readable.

## Where the code is

- `frontend/src/lib/utils/chat/pinChange.ts` and `composables/session/pinResetReseal.ts` - `performPinChange`, the one re-seal order; `SealedStore` is in `db/types.ts`.
- `frontend/src/lib/composables/session/sessionAuth.ts` - `wipeRevokedDevice`, `wipeDeviceToFactory`, login and offline unlock.
- `frontend/src/lib/db.ts` (`getStorage`, the only chooser of a backend), `db/indexeddb.ts` (connection registry), `utils/hex.ts` (`closeMlsDb`).
- `frontend/src-tauri/src/commands/storage.rs` (`KEPT_AT_TOP_LEVEL`, factory wipe), `commands/at_rest_key.rs` (`guard_write`, `guard_delete`), `keystore_bridge.rs`.
- `tools/cross-client-harness/native-residue.mjs` (`OUR_NATIVE`).
- `frontend/src/lib/utils/chat/pinValidation.ts` (`isValidPin`), `mls-core/src/byte_compat.rs`.

## Rules

### What the key seals

- **What the device key seals, a device key change must re-seal; and the list of stores exists once.** Because a store left under the old key is unreadable after the change, and whether that is survivable depends on whether something else still holds the data (a Graine seed the server cannot re-send is lost for good). Both key changes (in-session, and recovery after a PIN changed elsewhere) go through `performPinChange`, which iterates a `Record<SealedStore, true>` so a new sealed store fails `bun run check` until it is re-sealed. Before adding an encrypted store, answer who else holds the data and what happens if this copy dies.
- **A re-seal that cannot be atomic must be resumable.** Because it can be interrupted at any row. Classify each row by the key its tag verifies under; move every unlock that skips the server PIN check (keystore, vault) first and the step that ends the way back (the MLS state) last; hold the live session's storage calls while rows move, in every realm that opens the same databases, MLS state included (a Web Lock and a notice, a stale tab refusing to write); a write the change needs fails when a guard drops it, it never logs "done"; end the session into the recovery on any throw after the unlock moved; and decide "wrong old PIN" from the MLS state alone, from a typed refusal, because a row under an even older key is not evidence and refusing on it locks the account out.
- **On a phone the at-rest key is not a function of the PIN, and nothing may make it one again.** Because it is random and hardware-held; the PIN is checked by the server and only gates the keystore read. A key moved off the phone is moved by re-keying, never by wrapping a PIN-derived key. Once a marker names the key, nothing deletes or overwrites its keystore entry except the explicit reset, and that is one guard in the Rust bridge (`guard_write`, `guard_delete`), never a check per call site; the WebView has no keystore write or delete at all; the vault never copies the key; a backup is sealed under its own recovery code, never the device key.
- **A migration branch stamps its own version, never `SCHEMA_VERSION`.** Because stamping the current version claims every migration written after it. When adding a branch, read the previous branch's stamp.
- **An at-rest envelope change needs a reader for the previous format in the same commit, and that only buys the forward direction.** Because an older build cannot read the new format; say so in the commit. The frontend must not be rolled back past the commit that introduced the current envelope.

### Unlock

- **`isValidPin` guards setup, change, recovery and unlock; it is one rule.** Because two different rules lock a user out of the PIN they set. Enforced by: `utils/chat/pinValidation.test.ts`.
- **Only a 401 or 403 may log a user out; a transport failure is not an answer, and `navigator.onLine` never proves reachability.** Because a captive portal reports `true` and a 502 mid-deploy is not a dead session.
- **A `catch` that rethrows something else is a classification site.** Because `apiFetch` once flattened a dead cookie, a 502 and a transport failure into one sentence and a caller nine files away hunted three-digit numbers in text. Rethrow what you caught unless you add something typed.
- **Offline unlock is only ever the paths that already skip the server check online (biometrics, vault).** Because widening it to the PIN is a security change presented as a UX change.
- **A path that skips a check skips everything the check carried.** Because `resetRequired` rode on the PIN check, so the two PIN-less paths also stopped asking whether the device was still allowed to exist. List what a skipped call answers, not what it is named after.
- **A question whose answer destroys something takes its subject as an argument, never from ambient state.** Because `isDeviceRevoked(userId, deviceId)` reading fields that are `unknown` before `init()` would answer "not revoked" for a reason unrelated to revocation.

### Erasing a revoked or reset device

- **A wipe must not be refusable by whoever holds the device.** Because the person at the sensor may be whoever took a lost phone. The wipe never calls `BiometricService.disable()` (a cancellable prompt, right only for a Settings toggle), and it checks what a step actually deletes (the key bytes, not two flags).
- **A total wipe's allowlist is of what survives, and its default is delete.** Because a wipe naming what it deletes (`extension() == "db"`) leaves every file added later. The native sweep names the framework directories it keeps (`KEPT_AT_TOP_LEVEL` in `commands/storage.rs`) and deletes the rest. Nothing reports a miss: the wipe logs success, and only reading the disk disagrees.
- **Two stores are wiped by two owners, and each names the other's territory.** Because the native sweep must not touch `app_webview` (the running engine reads out of it; deleting it kills the process) and the WebView sweep cannot see `mls.bin`. Neither half is a fallback for the other. The border is drawn twice, facing itself: `KEPT_AT_TOP_LEVEL` and `OUR_NATIVE` in `tools/cross-client-harness/native-residue.mjs`. Enforced by: `tools/cross-client-harness/archive/residue-selftest.mjs`.
- **A platform branch that replaces a shared step deletes half the work: ask whether the native path is an addition.** Because every platform has a WebView, so the native wipe is added to the WebView wipe (databases, cache, `localStorage`), never substituted for it.
- **Stop everything that can write first, delete second.** Because the SYNC_WATCHDOG rebuilt the MLS database and re-marked groups after a wipe. `resetMls()` only nulls a reference; the logout teardown (`tearDownLiveSession`) is the one that must run.
- **One destructive consequence has one implementation, reached by every path that can learn the fact.** Because copies per trigger drift and the one missing the MLS teardown was the live-session path. `wipeRevokedDevice` is reached from the PIN check, the `device_revoked` frame, a vault or biometric login, and the session-expired reaction. The user's "reset this device" shares its steps (confirmation, server-side session and device end), not just its last one.
- **A teardown that clears the flag others read as "someone owns this" starts its own competitor.** Because `wipeRevokedDevice`'s teardown set `isLoggedIn` false, so a concurrent login read "nobody owns the flow" and reopened the database before the delete. Exclude the whole duration with a latch raised before the first step and released in `finally`, never an identity check: between clearing the device id and deleting the stores no identity exists to recognise. Enforced by: source-order guards in `offlineUnlock.test.ts`.
- **`deleteDatabase` blocks on an open connection, so close each connection where it is owned.** Because a module singleton (the MLS handle in `utils/hex.ts`, reopened one step before the wipe) survives every wipe while each step reports success. A parameter documented as necessary that no production call site passes is a comment, not a parameter. `getStorage()` is a factory, so connections equal readers: `db/indexeddb.ts` keeps a registry of open connections and the wipe closes all of them.
- **Naming a storage backend picks a different device, and a reader that does so creates the store it reads.** Because a hand-built `IndexedDbStorage` on a phone read a database nothing writes. Only `getStorage` chooses. Enforced by: `db/backendChoice.test.ts`.
- **A best-effort step that can kill the process is not best-effort.** Because per-step `catch` covers promise failures, not a native activity that fails to inflate and takes the process down, and every later step is then its hostage. Ask each step for its worst failure; the one that can end the process runs last.
- **A function that returns what it could not do is half a report; the caller that discards it is the other half.** Because `wipeDeviceToFactory` names failed steps so the UI can say what survived. A blocked wipe and a completed wipe must not look the same. Where a destructive control reports through a return value, test the UI path with it.
- **A claim about what is gone is read back; the steps that ran are not evidence.** Because "nothing remains" was printed over megabytes of data. A delayed re-check is not the answer either, since the same wipe serves a user who signs in again seconds later.
- **What no server-side purge can remove stays, and is said so.** Because the MLS leaf stays in each group's tree until a member commits a Remove.

## See also

- [Auth module](frontend/modules/auth.md) (PIN, device key, unlock, the erasure steps in order, the at-rest key on a phone)
- [MLS protocol](protocols/mls-protocol.md) (state envelope, failing to load a saved state), [channel encryption](protocols/channel-encryption.md)
- [Mobile](frontend/mobile.md), [backlog](backlog.md)
