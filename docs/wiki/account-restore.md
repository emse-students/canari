# Account restore on a new Android phone (WP-RESTORE-1)

**Status: designed 2026-10-18, built on `feat/restore-1`, NOT in a stable until the user has read it
on a phone** (user, 2026-10-18). Google Play requires it from April 2027; the requirement, the
accepted principle and the three traps are on
[mobile](frontend/mobile.md#wp-restore-1---zero-tap-sign-in-restoration-accepted-2026-08-26-built-2026-10-18)
and are not re-argued here. This page is the design: what is restored, against whom, and by which
piece.

## What is restored - a SESSION, and nothing else

| Restored | Not restored |
| --- | --- |
| A Canari session for the account (an `auth_sessions` row, a refresh credential and a 1 h access token), exactly what the MiConnect callback mints | The MLS device key, `mls.bin`, the message database, Graine seeds, the PIN, the "Rester connecte" vault, the MiConnect session, the MiConnect id_token |

The new phone is then in the state of a phone that has just signed in through MiConnect: it asks
for the PIN, enrols as a NEW MLS device, and receives history from the account's other devices
([backup](frontend/backup.md), [channel-encryption](protocols/channel-encryption.md)). Nothing that
decrypts anything travels. The only difference from a MiConnect sign-in is that no MiConnect
session is opened on the new phone, so its first sign-out is `local-only` for MiConnect - the
ordinary state of a session with no id_token ([auth](frontend/modules/auth.md#signing-out-ends-the-miconnect-session-2026-10-14)).

## Threat model

**What a restore key IS.** A WebAuthn credential created silently by Android's Credential Manager
for the package `fr.emse.canari`, private key held by the platform (never exported to the app or to
us), copied into the user's Google backup end-to-end encrypted with the old phone's screen lock
(`isCloudBackupEnabled = true`), or carried only by a device-to-device transfer when that backup is
unavailable (`false`). The server holds its PUBLIC key only.

**Who can use one.** Someone who can complete a restore of that Google backup onto a phone running
our Play-signed app: the Google account AND the old phone's screen-lock secret, or physical access
to the unlocked old phone. Both already mean the account is lost (an unlocked phone with Canari
running IS the session).

**What one is worth: EXACTLY the session that created it - a restore MOVES that session, it never
adds one.** This is the design's one invariant, and every rule below follows from it:

- **A restore key is bound to the `auth_sessions` row that registered it (`ON DELETE CASCADE`).**
  Whatever ends that session ends the key, through mechanisms that already exist: a sign-out
  (`POST /api/auth/logout`), "remove this device" (`DELETE /api/auth/sessions/:id`), "sign out
  everywhere else", the one-session-per-device purge (`bindDevice`), the 30-day idle expiry swept
  hourly, and account erasure. A key whose session row exists but is past `expiresAt` is refused
  before the sweep reaches it, exactly as a refresh is.
- **A restore is single-use and a TRANSFER.** ONE transaction spends the challenge, deletes the
  key's row (`DELETE ... RETURNING`, so two concurrent assertions cannot both win) AND deletes the
  old session; only then is the new phone's session minted. The account never holds one session
  more than before: a mint that fails after that commit leaves NO session (logged at `error`, the
  new phone signs in through MiConnect, the old one at its next refresh) - never two, which a
  revocation run after the mint could not promise. The new phone registers its own key at its
  first start.
- **So the old phone is signed out by a restore.** Its next refresh meets a missing row and takes
  the ordinary session-expired path. A transfer is the case Play describes (setting up a new phone
  from the old one), and the old phone signing out is the visible trace of it - the same trace a
  stolen-and-used credential leaves.
- **And the old phone stops receiving the account's notifications.** The same transaction records
  the old session's push ending (`session_push_endings`, cause `restored`), drained after the
  commit by `SessionPushEndService` as every other session end is - so a phone restored from and
  then sold keeps no push registration for the account ([sessions](sessions.md), "A session that
  ends takes its device's push registration with it"). The adversarial review of 2026-10-24 found
  the first draft deleting the session row bare, which left that registration alive - and the
  integration case written for it found a worse one under it: TypeORM's postgres driver answers a
  raw `DELETE ... RETURNING` as `[rows, rowCount]`, the draft read it as the rows, so the old
  session was NEVER deleted and a consumed key never read as `gone`. The in-memory fake answered
  the rows alone and hid it; it now answers the driver's shape, and
  `session-push-end.integration.spec.ts` runs `consume` against PostgreSQL.
- **A restore does not refresh the old session** before revoking it, so nothing about the chain
  extends a session's life.

**Why a transfer and not an extra session (adversarial review, 2026-10-18).** With `attestation:
none` the server cannot prove a key lives in Credential Manager: whoever holds an access token AND
the refresh credential can register a SOFTWARE key and write any `clientDataJSON`, our
`android:apk-key-hash` origin included - so origin pinning stops a phishing page, never the holder
of a stolen session. Had a restore ADDED a session, such a key would mint independent sessions,
each surviving the revocation of the parent, with none of the fork detection the refresh rotation
has (`AuthSessionsService.rotate`, `replayed`). As a transfer it buys exactly what the stolen
refresh credential already bought, and it signs the victim out, which the victim sees. Two more
narrowings: **a registration is accepted only from the Android app's own origin**
(`http(s)://tauri.localhost`), so an XSS on the web - which holds an access token and can ride the
cookie - cannot register one (a browser cannot forge `Origin`; a stolen credential replayed from a
script can, and is the residual case above); and every restored session appears in "Connexions
actives" like any other. **`tauri.localhost` is ALSO the origin of Tauri's Windows desktop app**
(WebView2 serves the app from `http://tauri.localhost`), so the gate is "a Canari app", not "the
Android app": a desktop session can register a key too. It buys that session nothing it did not
already hold, by the invariant above, and the platform half (Credential Manager) exists only on
Android, so the desktop client never asks.

**A planted key does not outlive its planter's access (security review, 2026-10-18).** A thief who
copied the refresh credential once could otherwise register a software key and keep it after the
owner's next refresh rotated that credential away - the key would still move the session to the
thief later. Two rules close it:

- **A registration needs the session's CURRENT refresh credential**: the refresh JWT's `jti` must
  equal the row's `tokenId` (`isLiveSessionOf(..., tokenId)`), the value `rotate` moves at every
  refresh - or be the one the last rotation replaced, for as long as a refresh still answers it
  (until the current one is proven received, `isPreviousTokenAnswerable`, one predicate for both,
  the one rule a refresh applies, so the registration grants that holder nothing a refresh does not;
  [sessions](sessions.md#the-previous-token-is-answered-until-the-current-one-is-proven-received-2026-12-02)). The grace token is accepted because a
  start runs its refresh and this registration side by side, and a refresh already hands that
  token's holder the current one: the window grants nothing the refresh does not. A copy the
  rotation has moved past is answered `404 RESTORE_NO_SESSION` and logged at `warn`.
- **The owner's client re-checks at EVERY start and replaces a key it did not register.** The
  options answer carries `registeredCredentialId`, the key the session holds. The client keeps a
  record of TWO ids: `held`, the key the platform holds (written the instant Credential Manager
  answers a create, before the server is told - Credential Manager has no read short of a signed
  assertion), and `registered`, the key the server last confirmed. The server's key equal to
  `held` is this install's, a registration whose answer was lost included - recorded, never
  accused. Equal to `registered` but not `held`, it is this install's previous key (a create whose
  registration was then refused) - replaced with a `warn`. Anything else is accused at `error` and
  replaced. The registration names `previousCredentialId` (= `registered`); the server logs
  `[RESTORE] replaced a key the client did not name` at `warn` when the key it actually replaced
  is another - a `warn` and not an `error`, because from the server a planted key and an install
  that merely lost its local record look the same, and the line names both readings; the client,
  which holds `held`, is the end that can tell them apart and accuses. So a key planted between two
  of the owner's starts lives until the next one, and leaves a line on both ends - and an honest
  divergence leaves no false accusation.
- **One registration at a time.** `ensureRestoreKey` is single-flight on the client, and two
  registrations racing for one session anyway (two installs of one session cannot exist; two
  requests can) meet the unique session constraint: the second is a typed `409
  RESTORE_REGISTRATION_CONFLICT`, never a 500, and the next start re-checks.

**The cost of that invariant, stated plainly.** A phone that is lost, broken or simply unused for
more than 30 days has an expired session, so its key is gone and the new phone signs in through
MiConnect. Play's requirement is that restore is supported, not that it outlives the session; a key
that outlived its session would be a credential stronger than any login Canari issues, kept for a
period nobody chose. **This is a product trade-off the user may widen later.**

**Not a second sign-in, and MiConnect is not asked.** Decided 2026-08-26 and not re-opened: Google's
API does not handle MFA. A restore consults MiConnect no more than a refresh does: an account
MiConnect has disabled, or whose per-app access (`profile-valid`, [profiles-and-access](profiles-and-access.md))
was withdrawn, keeps a live Canari session until it ends, and a restore moves that session - it does
not create one MiConnect would have refused, and it does not refresh the profile claims
(`parseProfileClaims` runs only on a MiConnect callback). The PIN is a client-side gate on the MLS
state, not a server factor.

**A sign-out that never reached the server leaves the session, and so the key, alive.** The
sign-out revokes under a deadline (`clearAuthUnderway`); past it, the row lives on for its idle
life, and the key's copy in the Google backup with it - clearing the key on the phone does not
reach a backup already taken. This is the SAME residual the refresh row already has (the session
is alive, only this phone forgot it); the restore makes it reachable from a restored phone.

**A durable sign-out closes the general "session row alive after sign-out" residual where the app carries its own credential (owner, 2026-12-21); the Android half is built the same way (below).** On a
runtime that carries the refresh credential itself (`usesBodyRefreshTransport`: iOS, a desktop
`tauri://` build, a plain-HTTP estate), the sign-out MOVES the credential, in one save, from the
live key into its own record in the same protected store file (`pending_revocations`, a list), and
sends the logout with that token. An answer FROM THE SERVER erases the record: a 2xx from the gateway, or a gateway 401/403
(`refusalOrigin`). An edge-origin status (nginx, CDN, WAF) or any 5xx keeps it, as does a transport
failure (the request rejected: network, abort, the deadline); the endpoint only ever answers 200 or
a 5xx, so any other status is the edge's ([decision](decisions/2026-12-22/durable-sign-out-server-answer.md)). A kept record
is retried at the next start and at each `online` event - never from a timer
(`retryPendingRevocations`, armed from the root `load`). A new sign-in writes the live key afresh,
so the pending token is never confused with it, and a retry presents ONLY the parked token (the
server reads the header before any cookie). The read, the park and the erase all go through the
proven-loaded store of #5095 (a store that cannot be proven to hold the file's content refuses, and
a file holding only parked tokens is proven through the last-event marker, since it has no live
credential). Tests: `auth.durableSignOut.test.ts`, `nativeRefreshToken.test.ts`.

**Android, where the credential is an HttpOnly cookie (built, lead, 2026-12-24; route (a) of the 2026-12-22 design, reversible).**
The page cannot read the cookie, so at sign-out a native command (`read_webview_refresh_cookie`,
`CookieManager.getCookie`, `commands/cookies.rs`) returns ONLY the `canari_refresh` value, and only for an estate's exact
logout URL (allowlisted in Rust, so the command is not a general HttpOnly read). The value is parked in the SAME protected store file and list
(`parkCarriedTokenForRevocation`); that file is already excluded from every Android backup channel
(`data_extraction_rules.xml`: cloud backup and device transfer exclude `domain="root"`, and
`allowBackup=false`), so no credential outlives the sign-out in a place a backup carries. Only after the park
succeeds is the jar cookie expired (`expire_webview_refresh_cookie`, a fixed `Max-Age=0` line in Rust, then a flush). The
first request and every retry present that exact value in `X-Canari-Refresh`; a RETRY is sent with `credentials: 'omit'`
(the jar's cookie belongs to whoever signed in since). `POST /api/auth/logout` reads that header from the app's own
origin and, when it is there, ONLY it (`logoutDecision`, `auth.controller.ts`): a header that does not verify (expired,
secret rotated) revokes NOTHING and never falls back to the cookie, and the response expires the cookie only when it names
the same session. **Server-side the header grants nothing the cookie did not; the CLIENT gains a script-visible copy
of the credential for the length of one sign-out (the page cannot read an HttpOnly cookie, the native command hands the
value to it), which is why the read is allowlisted, returns only that cookie, and the copy lives in the page only until
it is parked.** A session id alone still revokes nothing (route (b) stays rejected). A failed read or park leaves the jar
cookie in place, so the sign-out reaches the server as it always did.
The retry (`retryPendingRevocations`) now also runs on Android. Tests: `auth.androidSignOut.test.ts`,
the Rust tests in `cookies.rs`, five `logout` cases of `auth.controller.spec.ts`. **Owed on the device, procedure:** on the
Mi 9T sign in, switch to airplane mode, sign out, confirm `[Cookies] sign-out read: a refresh cookie` and the jar
holds no `canari_refresh`, leave airplane mode, confirm `revocation retry (online): answered 200 - erased` and the
`auth_sessions` row gone. The JNI code compiles only for the Android target (the Android build is its compile).

**Server-side theft.** The tables hold public keys and session ids. A database leak yields nothing
that signs in (unlike a refresh token, which is a bearer secret).

**User presence and verification are not REQUIRED.** A restore key is created and used with no
prompt (that is "zero-tap"); whether Android then sets the UP flag is NOT documented, so the server
accepts both (`requireUserPresence: false` on registration, `advancedFIDOConfig: { userVerification:
'discouraged' }` on assertion - the library's only switch that stops refusing `UP=0`), and the spec
pins that both shapes verify. **The flags a real restore key carries are owed as a device reading**;
if it sets UP, the server is tightened to require it. What protects the assertion is the signature,
the single-use challenge, and the transfer.

**What the WebAuthn `user` names.** `user.id` is 32 random bytes per key and `user.name` /
`displayName` are the constant `Canari`: nothing in the user's Google backup identifies them.

## The server - `core-service`, `/api/auth/restore/*`

Library: `@simplewebauthn/server` (CommonJS build, no native code). The design adds no state an
anonymous caller can grow (below), and the four routes are throttled all the same
(`@nestjs/throttler`), each by the bucket that fits its caller:

- **The two registration routes, 10 a minute per ACCOUNT** (`AccountThrottlerGuard`, keyed on the
  subject of a VERIFIED access token, so nobody picks another account's bucket). Every Android start
  calls them, and a campus behind one NAT address would otherwise share one bucket.
- **The two anonymous routes, 120 a minute per visitor ADDRESS** (`ClientIpThrottlerGuard`, the
  `X-Real-IP` nginx writes - the shape chat-delivery and social-service already use - never the
  nginx container every request arrives from). The ceiling is sized for a burst of fresh installs
  behind one campus address, and the client reads a 429 as "cannot answer now", never as a verdict
  (below), so a throttle never turns restore off on an install.

| Method, path | Auth | Does |
| --- | --- | --- |
| `POST /api/auth/restore/registration/options` | Bearer + refresh credential (cookie or `X-Canari-Refresh`), AND `Origin` one of the Android app's (`http(s)://tauri.localhost`) | `{ options, registeredCredentialId }`: creation options for THIS session (challenge, RP id, a random `user.id`, ES256/RS256, `attestation: none`, `residentKey: required`, `userVerification: discouraged`) and the id of the key the session holds now, or null |
| `POST /api/auth/restore/registration` | same | Verifies the registration response; stores THE key of this session (one per session, a re-registration replaces it; a credential id already held by ANOTHER session is refused, never re-bound); answers `{ registered: true, credentialId }` and warns of a replaced key that is not the body's `previousCredentialId` |
| `POST /api/auth/restore/assertion/options` | none | Request options: a challenge, the RP id, `userVerification: discouraged`, no `allowCredentials` (the platform chooses) |
| `POST /api/auth/restore/assertion` | none | Verifies the assertion against the stored public key and the bound session's life (writes nothing); refuses an erasure or a maintenance window HERE, so the key survives a refusal and can be retried; then consumes the key, the challenge and the old session in one transaction; then mints the new phone's session through the callback's own minting |

**The session is identified the way `PUT sessions/current/device` identifies it**: the access
token names the user, the refresh credential names the row, and the row must exist, belong to that
user, be unexpired - and, for these routes, still carry the refresh credential's `jti` as its
current one (the planted-key rule above).

**Challenges are STATELESS until they are spent, so an anonymous caller writes nothing.** A
challenge is `nonce(16) || expiry(8) || HMAC-SHA256(key, purpose || binding || nonce || expiry)`,
base64url. The key is derived from `JWT_SECRET` with a domain label (`canari-restore-challenge-v1`),
so it can never verify as any other token kind. `binding` is the session id for a registration and
empty for an assertion. A challenge is valid for 300 s - a validity bound of a security token like
the JWT `exp`, not a retry timer. **Single use:** only an assertion whose SIGNATURE verified writes
its nonce into `restore_challenges_spent` (`INSERT ... ON CONFLICT DO NOTHING`); zero rows inserted
is a replay and is refused. And the key itself is consumed in that transaction, so the nonce is a
second lock, not the only one. The spent rows have their own hourly sweep
(`RestoreCredentialsService.deleteExpiredSpent`). A registration needs no spent record: replaying it
re-writes the same key for the same session.

**Minting is ONE function shared with the MiConnect callback** (`issueSession`, extracted from
`oidcCallback` from the point where the account is known - the MiConnect half, the code exchange,
`findOrCreateFromOidc` and the profile claims, stays in the callback): the erasure refusal before and after (`refuseDuringErasure`,
`confirmAfterSignIn`), the maintenance gate, the access token, the session row, the cookie for
everyone and the body copy for the clients that carry their own. Two copies of that sequence would
drift, and the erasure race is exactly the part that must not.

**Refusals are CODES, classified at the throw** (the client branches on the code, never on prose):

| Status, code | Meaning | Client does |
| --- | --- | --- |
| 401 `RESTORE_KEY_UNKNOWN` | no key with that id, or its session is gone or expired | clears the local key, shows the ordinary sign-in |
| 401 `RESTORE_ASSERTION_INVALID` | signature, origin, RP id, challenge or replay refused | logs at `error` (a key we registered failed to verify: a defect), shows the ordinary sign-in |
| 503 `RESTORE_UNAVAILABLE` | this estate has no signing fingerprint configured | logs, shows the ordinary sign-in, keeps the key |
| 429, 408 | throttled, or too slow to answer | as `RESTORE_UNAVAILABLE`: the attempt stays un-recorded and the next start asks again |
| 409 `RESTORE_REGISTRATION_CONFLICT` (registration) | another registration for this session committed first | the start's registration fails, logged; the next start re-checks |
| 403 `RESTORE_ORIGIN_NOT_ALLOWED` (registration) | the key was made by a build whose signing certificate `ANDROID_APP_LINK_SHA256` does not name (a sideloaded APK signed by the upload key) - read from the response's `clientDataJSON` before the verifier, so it is never a `RESTORE_REGISTRATION_INVALID` | **never reached from a `1.8.0` client in the ordinary case**: the client knows its own signer before it mints a key ([below](#a-build-the-estate-does-not-vouch-for-is-known-before-any-key-2026-11-23)). Reached, it means the origin the app read and the one Credential Manager sent disagree: logged at `error`, thrown. A build before `1.8.0` records the pair (version, `originsDigest`) in `canari_restore_origin_refused` and skips at `warn` (`register skipped`) while both match |
| 403 `ACCOUNT_ERASURE_*`, 503 `MAINTENANCE` | as for a MiConnect sign-in | the same sentences as a MiConnect sign-in |

Every refusal is logged server-side at `warn` with the code and the first 8 characters of the
credential id; a success at `log` with the user and the new session id.

**`UNKNOWN` versus `INVALID` tells an anonymous caller whether a credential id exists**, because the
id is looked up before the signature is checked. That is harmless and kept: an id is 16+ random
bytes nobody can enumerate, knowing one exists signs nothing in, and the distinction is what lets
the client clear a dead key without accusing a defect.

**Configuration - one fact, already a GitHub secret, newly delivered to core-service.** The expected origins are
`android:apk-key-hash:<base64url(SHA-256 of the signing certificate)>` for each fingerprint in
`ANDROID_APP_LINK_SHA256` - the SAME value the frontend build writes into
`/.well-known/assetlinks.json` (`buildAssetLinksJson`, which already declares
`delegate_permission/common.get_login_creds`), so the two cannot name different certificates. The RP
id is the hostname of the first entry of `FRONTEND_URL` (the canonical name: `canari.emse.fr` on
production, `dev.canari-emse.fr` on dev). **An empty fingerprint list fails CLOSED**: the four
routes answer 503 and the boot logs one `error` line, rather than accepting any origin. Until this
work the secret reached only the frontend BUILD (`build.yml`); it now has a row in
`infrastructure/deploy/env-manifest.tsv` (`warn` on both estates: absent, restore is unavailable),
is passed by `serve-prod.yml` / `serve-dev.yml`, and is wired into `core-service` in both compose
files. Dev reads `DEV_ANDROID_APP_LINK_SHA256`, which does not exist yet - **a one-off for the user**
(the same value as production's: one Play signing key signs both tracks). **A bench APK is NOT signed by that key** (2026-11-05): the
sideloaded `1.6.5-alpha.1` on the bench Mi 9T is signed by the upload or sideload key, so dev
refused its key at every start - 59 `400 RESTORE_REGISTRATION_INVALID` from 11-01 to 11-05, server
side `Unexpected registration response origin "android:apk-key-hash:..."`. Since `1.8.0` the client
knows its signer before it mints anything ([below](#a-build-the-estate-does-not-vouch-for-is-known-before-any-key-2026-11-23)). **Owner, 2026-11-23: dev ALSO accepts the upload key**, through
its own variable `ANDROID_UPLOAD_KEY_SHA256` (GitHub secret `DEV_ANDROID_UPLOAD_KEY_SHA256`, same
colon-hex format): `readRestoreConfig` appends its origin to the Play key's, and it never makes an
estate available alone. **Production cannot receive it**: only `docker-compose.dev.yml` delivers it,
its manifest row is `skip` for production, and `deploy-env.test.sh` asserts both, plus its absence
from `docker-compose.prod.yml` and `serve-prod.yml`. Boot logs `[RESTORE] available: ... accepted=<origins>`
(public digests). It is kept out of `DEV_ANDROID_APP_LINK_SHA256` so dev's `assetlinks.json` is
unchanged. **Reading owed:** on the Mi 9T with an APK installed by hand, restore registration
succeeds on dev. The conversion is
`base64url` WITHOUT padding of the 32 bytes the colon-hex names, accepted in exactly the forms
`parseAndroidSha256Fingerprints` accepts.

**The RP id is permanent for a key, so it is named once and never reordered.** It is the host of
`FRONTEND_URL`, which render-env documents as the canonical name alone. A host move orphans every
key - the platform then offers none for the new RP id, the attempt answers "nothing to restore", and
the phone signs in through MiConnect; nothing is logged as a defect. A pre-release APK talking to
dev holds a key for `dev.canari-emse.fr`, which a production server never asks for, so the same.

### A build the estate does not vouch for is known before any key (2026-11-23)

**The finding.** Every cold start of the bench Mi 9T on `1.8.0-alpha.2` logged
`[RESTORE] register skipped: this estate refused this build (1.8.0-alpha.2) under origins 3703af67...`
at `warn`. The bench installs the GitHub release asset (`app-universal-release.apk`) with `adb`; that
APK is signed by the UPLOAD key, while both estates accept only the Play app-signing key (the one
fingerprint `assetlinks.json` publishes on each). Dev's log on 2026-11-23 holds exactly one
`registration refused ... origin "android:apk-key-hash:..." is not a build this estate vouches for`
(the first start of the new version), then nothing: the client had recorded the verdict and warned at
every later start. The same line was read on `1.7.1-alpha.6` ([device-verification](device-verification.md)),
so every sideloaded build since the record existed (`1.6.5`) did it. Production holds no refusal and
registered keys normally: a Play-installed build is signed by the accepted key. **Not a release or
configuration defect** - dev refusing the upload key is the configuration as designed - but a WARN at
every start for a state that is expected, and one refusal per version learned by failing.

**The fix: the signer is a FACT the install can read.** The registration options carry `origins`,
the origins this estate accepts (public: `assetlinks.json` already publishes their fingerprints). The
restore plugin answers `signing_origins` - `android:apk-key-hash:` + base64url (no padding) of the
SHA-256 of the certificate signing THIS APK, read from `PackageManager.GET_SIGNING_CERTIFICATES`
(the current signer: every content signer if several, else the last of the rotation history) - once
per process, with the INSTALLER (`installingPackageName`; none for `adb`). When none of the
install's origins is accepted AND Play did not install it, the client mints NO key, sends no
registration, and says so once per start at `log`: `register not attempted: this build is signed as
<origin>, which this estate does not vouch for ... and was not installed by Play`. **A Play install
is never skipped on this read** (review of #3990): Play signs with the key the estates name, so a
Play origin missing from the list means the read or the configuration is wrong, and skipping would
leave every real user keyless with nothing reporting it. It is accused at `error` and registers
anyway; the server judges. A read the platform cannot answer is said at `error` and registers
anyway too (never a reason to skip), and is not cached; an installer the platform will not name
reads as unknown, which matters only for an origin the estate does not list. Nothing is refused, so nothing is recorded; an estate
that starts naming the build is read at the next start. The session's own check (the key it holds)
still runs first. A server older than `1.8.0` sends no `origins`: the client then registers as before.
The legacy record `canari_restore_origin_refused` and the options' `originsDigest` (both for builds before
`1.8.0`) were removed once the floor read `1.8.3` (2026-11-29); a stale record left on a device is read by nothing.

**What proves the read matches Credential Manager's.** The server test pins that the options hand out
exactly the origin the verifier accepts. The FORM is pinned on both sides by one vector,
`libs/contracts/restore-apk-key-hash.cases.json`: the pure `ApkKeyHash.origin` (the plugin's
`android/src/main/java/pure/`, compiled into `android-tests`, `RestoreOriginTest`) hashes its DER, and
`restore-config.spec.ts` converts its fingerprint with `apkKeyHashOrigin`; both must give its origin.
Which certificate `PackageManager` hands over is proven on a phone only: on the
sideloaded bench Mi the `register not attempted` line must name the origin dev's log named for the
same APK, and a Play-installed build must keep registering keys on production (`key registered` in
core-service's log). Read on production 2026-12-11, PASS.

### Schema - migration `013_restore_credentials.sql`

```
restore_credentials
  id            TEXT PK          -- the credential id, base64url, as the platform names it
  "userId"      VARCHAR(255)     -- FK users(id) ON DELETE CASCADE
  "sessionId"   UUID UNIQUE      -- FK auth_sessions(id) ON DELETE CASCADE: the invariant
  "publicKey"   BYTEA            -- COSE public key
  counter       BIGINT           -- signature counter (single use makes a diverging clone counter moot)
  "cloudBackup" BOOLEAN          -- what the phone did: true = Google backup, false = the E2eeUnavailable second path
  "createdAt"   TIMESTAMPTZ
restore_challenges_spent
  nonce         TEXT PK, "expiresAt" TIMESTAMPTZ   -- no account id
```

Idempotent (`IF NOT EXISTS`, constraints added in a `DO` block as 003 does). `userId` is
redundant with the session's, and kept on purpose: it is the account-id column the erasure deletes
by name (`CORE_ERASURE_STATEMENTS`, before `auth_sessions`), so the erasure does not depend on a
cascade it cannot see, and the integration spec's "no row still names the id" covers it.

**`cloudBackup` is the measurement the second path owes.** The backlog's trap (3) requires the
`isCloudBackupEnabled = false` retry to be logged at a level that accuses AND measured against the
population: `SELECT "cloudBackup", count(*) FROM restore_credentials GROUP BY 1` is that measurement.

## The client

**Two modules, Android only** (`isAndroidTauriRuntime`; every other platform is a no-op that says
why: the Restore Credentials API exists only on Android, Play is the only store that requires it,
and iOS restores through iCloud Keychain, a different product nobody asked for).
`frontend/src/lib/services/restoreKey.ts` holds the native calls and the two local markers, and
imports nothing of the auth store, so `auth.ts` can clear the key and drop the markers;
`restoreCredential.ts` holds the two flows and imports the auth store. The command names are pinned
against the Rust and Kotlin sources by `restoreCommands.test.ts`.

- **Register** (`ensureRestoreKey`, single-flight) - in `loginImpl` beside
  `bindCurrentSessionDevice`, at EVERY app start while online. It asks the options, which name the
  key the session holds, and compares it with the `{ held, registered }` record this install keeps
  under `canari_restore_registered:<userId>`; when the server holds the platform's key it stops
  there (one request, no platform call). Otherwise it registers, after the reading the planted-key
  rule above describes (accused at `error` only when the key is nobody's here) - and only when this
  APK's signing origin is among the `origins` the options carry
  ([why](#a-build-the-estate-does-not-vouch-for-is-known-before-any-key-2026-11-23)). So an existing user gets a key at the first start
  of the new version, without signing in again. Fire-and-forget, every failure logged; a failure
  leaves the marker unset and the next start tries again. **A key is per SESSION and the marker is per account, so the marker is dropped at every
  session MINT** (`adoptSignedInSession`: every MiConnect callback and every restore), never only on
  the sign-out paths - one of which (`loginImpl`'s session-expired branch with no callback wired)
  forgets the user without `clearAuth`. A restored phone therefore registers its own key at its
  first start, replacing on the platform the consumed one it arrived with. Offline, the login skips
  it and `promoteOfflineSession` runs it once a token exists, exactly as the device binding.
- **Attempt** - on `/login`, when no session exists, on the FIRST START OF A FRESH INSTALL only:
  `canari_restore_attempted` is written by the attempt's answer AND by every sign-in and every
  sign-out, so a phone that was ever signed in never asks again. That is what keeps a key whose
  sign-out never reached the server (the residual above) from signing its owner straight back in
  on the same phone. localStorage is not in the Android backup, so a restored phone starts without
  the marker. The marker is written only on an ANSWER: no key on this phone, a server verdict on the
  key, a platform failure. A transport failure, `RESTORE_UNAVAILABLE`, `MAINTENANCE`, a 408, a 429
  and any 5xx leave it unset - none of them is a verdict on the key. While it runs the sign-in button says
  `auth_restore_in_progress`. On success the response is adopted by the SAME code that adopts the
  MiConnect callback's (`adoptSignedInSession`, extracted from `handleOidcCallbackUnderway`, counted
  as a sign-in in flight), then the app goes where a sign-in from `/login` goes.
- **Clear** - in `clearAuthUnderway`, the single funnel of every sign-out (chosen, session expired,
  device revoked, identity split, account deletion), with the marker; and in `loginImpl`'s
  session-expired branch, which forgets the user without that funnel when no callback is wired
  (Google: clear on a server 401 too). **Not in `clearAuthLocally`**, deliberately: that path is a
  web tab told by ANOTHER tab that its account was deleted, it touches nothing shared by design, and
  the key, like the cookie, is one per app - the deleting tab's own `clearAuth` already cleared it.
  Best effort and logged: when the sign-out reached the server, its cascade has already made the
  key worthless, which is why "do not rely on client-side deletion" holds (when it did not, see the
  residual in the threat model).

**Paraglide** (`fr.json` / `en.json`): `auth_restore_in_progress` - "Restauration de votre
session..." / "Restoring your session...". No other user-visible string: every failure ends on the
ordinary sign-in screen, whose button already speaks; a refusal that has a sentence (erasure,
maintenance) reuses the MiConnect sign-in's.

## The native piece - `tauri-plugin-restore`

`frontend/src-tauri/plugins/tauri-plugin-restore`, shaped like `tauri-plugin-customtabs`: four
commands, `create_restore_credential(requestJson) -> { responseJson, cloudBackup }`,
`get_restore_credential(requestJson) -> { responseJson } | { absent: true }`,
`clear_restore_credential()`, and `signing_origins() -> { origins }` (this APK's
`android:apk-key-hash:` origin(s), from `PackageManager`; added 2026-11-23). Kotlin uses `androidx.credentials:credentials` and
`credentials-play-services-auth` **1.6.0, the stable line** (trap 2: the feature arrived in
1.5.0-beta01; 1.7.0 is still alpha), through the callback API so no coroutine dependency is added.
`E2eeUnavailableException` is retried once with `isCloudBackupEnabled = false` and logged at `ERROR`
naming the cause (trap 3); `NoCredentialException` on get is the ordinary "nothing to restore" and
returns `absent`. Desktop and iOS return `Unsupported` from Rust with no platform code: a no-op whose
reason is written at the site.

Google's Tier 1 (a `BackupAgent` calling get in `onRestoreFinished`) is NOT used: the app has
`allowBackup` restricted and no agent, and Google states Tier 2 (first launch) alone is the right
shape then.

## Old clients, the floor, and the shims

**Nothing changes for an old client, so there is no floor and no shim.** The four routes are new;
an old client never calls them and holds no key. Every existing route keeps its shape: `issueSession`
is a refactor whose responses the existing `auth.controller.spec.ts` pins. `minClientVersion` is not
touched. The `originsDigest` the options kept for builds before `1.8.0` was removed with the floor
raise to `1.8.3` (2026-11-29).

## GDPR

- **Register, row C2 (Sessions)** gains the restore key: data `restore_credentials` (public key,
  credential id, session id, backup mode, dates), same basis 6.1.b, retention "with the session that
  registered it", source this page.
- **Privacy policy, section 2 "Donnees techniques" and section 8 "Sessions"**: on Android, a
  restore key lets a new phone restored from the Google backup reopen the session without signing in
  again; Canari keeps only its public half, and it disappears with the session. Google is not a
  recipient of anything we send: the key is created and backed up by the phone's own system.
- **Account erasure:** `restore_credentials` by `"userId"` in `CORE_ERASURE_STATEMENTS`;
  `restore_challenges_spent` holds no account id.

## Verified by what

| Claim | Verified by |
| --- | --- |
| Challenge format, expiry, purpose and binding separation, single use | `restore-challenge.spec.ts` (injected clock, no wall clock) |
| Registration and assertion verification, origin pinning, RP id, unknown key, dead session, replay, minting through `issueSession` | `restore-credentials.service.spec.ts`, `restore.controller.spec.ts`, with a software authenticator in the test (real ES256 signatures) |
| A stale refresh credential cannot register, the grace-window one can; a replaced key the client did not name is warned of; a racing registration is a typed 409 | `restore-credentials.service.spec.ts` (rotation moves `tokenId`, the grace window, the unique violation), `restore.controller.spec.ts` (the replaced-key `warn`, `RESTORE_REGISTRATION_CONFLICT`) |
| The old session AND its push ending go in the consume transaction (against PostgreSQL too); erasure and maintenance refuse BEFORE it; a failed mint leaves no session and no cookie | `restore-credentials.service.spec.ts`, `restore.controller.spec.ts` (call order and the mint-failure case), `session-push-end.integration.spec.ts` |
| The registration routes are throttled per account, the anonymous ones per address | `client-ip-throttler.guard.spec.ts` (both trackers, a forged token never picks a bucket, the guard on each route) |
| The cascade and the erasure statement | `erasure-policy.spec.ts`; the cascade by the migration text, and by `account-erasure.integration.spec.ts` where a database is reachable |
| Client attempt / register / clear decisions, the every-start check, the foreign-key replacement, a lost answer recognised, single-flight, a 429 never recording the attempt, the refusal codes | `restoreCredential.test.ts` |
| The JS command names, the ACL, the permission set, the Kotlin method names and argument name | `restoreCommands.test.ts`, which reads the Rust and Kotlin sources |
| The wire shapes the Kotlin side resolves | `cargo test` in `tauri-plugin-restore` (serde, both directions) |
| The env delivery of `ANDROID_APP_LINK_SHA256` to core-service | `deploy-env.test.sh`, `compose-wiring.test.sh` |
| The Rust commands | **compiling only** - `cargo clippy -D warnings` for the host AND `--target aarch64-linux-android` (the iOS target needs `xcrun`, absent on the Windows workstation) |
| The Kotlin plugin (androidx.credentials 1.6.0) | **compiling only, and only in CI** - the Android build (`android.yml`, dispatched on the branch, never published) |
| A real restore: create on phone A, Google backup, restore onto phone B, zero-tap sign-in, the old phone signed out at its next refresh | **owed: a device reading** - the Mi 9T and a second Android phone; the iPhone is not involved |
| The UP and UV flags a real restore key sets | **owed: a device reading** (the server log of a real registration and assertion); if UP is set, the server is tightened to require it |
| The platform REPLACES the consumed key when the new phone registers its own | **owed: a device reading** - a second restore from the new phone's backup must sign in with the NEW key |
| `E2eeUnavailableException` and its second path | **owed: a device reading** on a phone with no screen lock; the rate is `SELECT "cloudBackup", count(*) FROM restore_credentials GROUP BY 1` |

**The boot says each unread restore line once (2026-12-13).** `bootUnreadCount` runs twice per row (stored page, then replay) and used to log in both; it now returns the count and the number held, and the census loop in `loadExistingConversations` says the `[RESTORE] <id> unread N of M held` debug line once per badged row, over the count the badge keeps (`restoreUnreadCount.test.ts`).
