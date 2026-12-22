## P2 - Auth: credential-less refresh, sign-out, rotation and the sign-in return path

target: 1.12.2

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

### P2 - An unclean kill of a browser inside ~30 s of a rotation signs the user out (KILL-2, 2026-10-25; design after the stable)

A browser or app killed without a clean shutdown inside about 30 s of a refresh rotation (or of two close
rotations) relaunches signed out: a desktop browser commits its cookie store lazily and has no flush the page
can ask for ([sessions](../sessions.md#the-rotation-has-to-reach-disk-and-on-android-nothing-guarantees-that)).
Every start is a refresh and every refresh rotates, so the relaunch presents a superseded token, and
`apps/core-service/src/auth/auth-sessions.service.ts` treats anything older than the one previous `jti`
(answerable by `isPreviousTokenAnswerable`, never under `LEGACY_ROTATION_GRACE_SECONDS` = 60 s) as a replay: the
session row and its push registration are deleted, indistinguishable from a stolen cookie.

**Reproduced on dev (test-rig Chrome, hard-killed):** a kill 70 s after a rotation or 40 s after one stays
signed in; a rotation then a kill 5 s later is answered by the grace; a SECOND rotation then a kill 5 s later
presents a token two generations old (`presented=older`) and signs out, at will. **Production, 2026-11-08:** a
multi-tab desktop browser presented the token from BEFORE a rotation 85 minutes later (`presented=previous
rotatedAgo=5095s`), so the hole bites without a kill too (which tab held the stale copy is unread).

**Decided (owner, 2026-12-21) and BUILT (this chantier, ships with a stable after an Opus security review):** the
server does not rotate when the last rotation is under 60 s old (`MIN_ROTATION_INTERVAL_SECONDS`, the condition
in the rotating `UPDATE`; [sessions](../sessions.md#rotation-replay-and-the-race)). Only the CURRENT token skips
the rotation; reuse of any rotated-out token is classified as before. What is left: the rig's KILL-2 row on dev
against the build, and the two cases below. For the record, the weighing: the window also widens what a stolen
CURRENT cookie gets, by at most 60 s. The 2026-12-02
receipt rule ([proof of receipt](../sessions.md#the-previous-token-is-answered-until-the-current-one-is-proven-received-2026-12-02))
does not close it (a browser that used the new token and then lost the cookie commit still presents a previous
one). Check: a core-service test where a refresh inside the window returns the current token unchanged, and the
rig's KILL-2 row.

**Two cases the fix would NOT cover, unexplained:** (a) the first KILL-2 failure presented a refresh cookie for a
DIFFERENT session, refused `no such session`; (b) a browser relaunched about 74 s after a rotation and a hard kill
arrived with an EMPTY `Cookie` header although the profile's cookie file held the current cookie (TAB-3b now
asserts the jar before relaunching, [rig helpers](../../../tools/cross-client-harness/cookiejar.mjs)).

### P2 - The mobile sign-in returns through a custom scheme: PKCE binds the code, not the app (2026-10-23)

PKCE (S256, [auth](../frontend/modules/auth.md#login-flow)) makes a code worthless without the request's
verifier but does not say WHICH app receives the redirect: the phone sign-in returns on
`fr.emse.canari://callback`, a custom scheme the OS does not verify (still registered in
`infrastructure/authentik/blueprints/50-providers.yaml`). What closes it is an `https` callback on a verified host
(`MOBILE_APP_LINK_HOSTS` in `frontend/src/lib/mobile/appSiteAssociation.ts`, App Links on Android, Universal
Links on iOS) registered on the providers; then, once `minClientVersion` covers it
([the floor rule](../legacy-compatibility.md#the-floor-rule-raised-when-both-stores-serve-the-latest-update-owner-2026-10-24)),
the custom-scheme redirect comes off the providers and core-service refuses a callback with no verifier
([legacy-compatibility](../legacy-compatibility.md#no-date-yet---an-oidc-callback-with-no-pkce-verifier)).
Check first, on the bench phones (no gate sees it): that `ASWebAuthenticationSession` and the Custom Tab hand an
`https` callback on a claimed host back to the app.

### P3 - a sign-out that never reached the server leaves a restore key alive in the Google backup

A restore key dies with the session that registered it (`ON DELETE CASCADE`), and a sign-out revokes that
session under a deadline (`clearAuthUnderway`). Past the deadline the row lives on for its 7-day idle life, and so
does the key's copy in a Google backup taken before the sign-out: a new phone restored from it would restore a
session its owner signed out of (the phone that signed out cannot: `canari_restore_attempted` is written at every
sign-out). **Built (owner decision 2026-12-21):** where the app carries its own credential (iOS, a desktop
`tauri://` build, a plain-HTTP estate) the sign-out parks the token in the protected store file until
a status FROM THE SERVER answers its revocation (an edge status or a 5xx keeps it), retried once at start and on `online`
([account-restore](../account-restore.md#threat-model)).

**Still open - Android, the platform that holds restore keys (design chosen by the lead, 2026-12-22, reversible, NOT built):**
its session is an HttpOnly cookie the page cannot read, so there is no token to park. Chosen route (a):
a native read of the cookie at sign-out (`CookieManager.getCookie`), the value parked in a protected
file EXCLUDED from Android Auto Backup, the jar cookie expired in the same step, and the retry
presenting that exact value, never through the WebView jar - either through the native HTTP client with
an explicit `Cookie` header, or by letting `/logout` accept `X-Canari-Refresh` from the Android origin.
Why: the retry must present the credential of the session that signed out, and no credential must
outlive the sign-out in a place a backup carries. Route (b), a revocation by session id, is REJECTED:
a session id is not a secret, so a route taking it would let anyone who learns one end that session,
and nothing proves the caller is the device that signed out. The answer rule is the one of the
[decision](../decisions/2026-12-22/durable-sign-out-server-answer.md).

### P3 - a success-page poll during a retry is a second trigger of the self-caused cancel (review of #2210, 2026-10-21)

A retry's `settleOpenRequest` cancels the old Lydia request BEFORE its transaction; until the transaction re-reads
the row, the row still names that request. Lydia's cancel callback landing then was the known trigger of a
self-caused cancel (the take-back in `submit` re-checks capacity). Since #2210 a `confirm-payment` poll from a
success page still open in another tab is a second one: it reads the old request `cancelled-or-expired` and
releases the row (`releaseSettledRefusedRow`, `apps/social-service/src/forms/forms.service.ts`), so a single-seat
form filled in between answers "Form is full" to the payer who was retrying. **Owed:** a decision whether the retry
marks the row as being settled (durable state the release honours) rather than relying on the take-back, and a
seat-hold test interleaving the poll with `duringCancel`. Payments mechanism:
[payments](../frontend/modules/payments.md), [core-service](../services/core-service.md#payments-lydia).

### P3 - the WebSocket credential moves out of the URL (design improvement, 2026-11-13)

`/api/ws` and the call socket (`/api/call`) carry their short-lived credential in the query string
(`socket_token` in `apps/chat-gateway/src/handlers.rs`), because a client that cannot keep the `canari_ws_token`
cookie has no other place on an upgrade request. Every log that prints a request line must be redacted on its own
(the access log map `$logged_request_uri`; the error log of those two locations set to `crit`,
[logging](../infrastructure/logging.md#the-error-log-of-a-websocket-location-2026-11-13)): a guard to keep, not a
property of the design.

**Build: no credential in a URL at all**, in one of two shapes, chosen by a measurement on both phones: a
single-use socket ticket (an authenticated `POST` returns an opaque ticket, seconds of life, one use, bound to
user and device, redeemed once by the gateway), or `Sec-WebSocket-Protocol` carrying the token (gateway and call
service echo the accepted protocol; check every WebView sends it). Done when both sockets authenticate without a
query credential, the gateway refuses the query path, and the `crit` level can return to the server default.
