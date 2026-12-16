## P2 - Auth: credential-less refresh, sign-out, rotation and the sign-in return path

target: 1.11.1

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

### P2 - An iPhone on 1.10.0 still sends a refresh with no credential to production

Found 2026-12-11 ([readings](../device-readings-1-10-1-prod.md)): over ~34 h of production core-service log,
3 of the 92 `Refresh refused for the NATIVE app ... x-canari-refresh=absent` lines came from
`client=1.10.0 origin=tauri://localhost`, a build that carries the signed-out fix
(`recoverSessionWithoutSavedUser`, [sessions](../sessions.md#the-credential-a-client-carries-itself)), at about
03:00 to 03:35 on two nights: probably a background or resume refresh by a session whose carried credential is
gone, NOT the cold start the fix covers (a guess to confirm).

**To do.** Name the client path that refreshes at resume or in the background without checking that a
credential is held (compare `recoverSessionWithoutSavedUser` with the resume and push-wake paths), prove it with
a unit test that fails without the guard, and re-count the line on the first production window after the fix
(baseline 92 lines in 34 h, the rest web tabs and Android builds where a cookie can exist).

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

**Candidate fix (the item to build, needs an Opus security review, ships with a stable):** do not rotate when the
last rotation is younger than the grace window, so a client cannot fall two generations behind; weigh it against
how strict replay detection is, since the window then also widens what a stolen cookie gets. The 2026-12-02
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

### P3 - a native app asks for a refresh carrying no credential at all, and nothing says why its store is empty

core-service logs `Refresh refused for the NATIVE app: no canari_refresh cookie. cookies=[] x-canari-refresh=absent`
at WARN. A client on `tauri://localhost` carries its own credential
([sessions](../sessions.md#the-credential-a-client-carries-itself)), so `absent` from a build at or past
`1.8.6-alpha.1` means the app believed it had a session while its credential store came back empty (the cause
`auth.controller.ts` calls a defect). Old builds are already answered at DEBUG by `isPreGuardNativeRefresh`.
Seen unexplained on Android `1.7.0-alpha.1` (dev, twice) and an iPhone `1.6.6` (production), both right after a
deploy.

**Missing: the client-side report that separates the causes** (store write failed, store cleared by the OS, app
signed out locally but still asked). Build: when the client asks for a refresh with nothing to carry, log why it
holds nothing (never written, read failed, cleared), so the next occurrence names its cause. Same family as the
iPhone entry above: one fix may close both.

### P3 - a sign-out that never reached the server leaves a restore key alive in the Google backup

A restore key dies with the session that registered it (`ON DELETE CASCADE`), and a sign-out revokes that
session under a deadline (`clearAuthUnderway`). Past the deadline the row lives on for its 7-day idle life, and so
does the key's copy in a Google backup taken before the sign-out: a new phone restored from it would restore a
session its owner signed out of (the phone that signed out cannot: `canari_restore_attempted` is written at every
sign-out). **Remedy, not built:** a durable sign-out - the revocation kept and retried until a status answers it -
a sessions change ([account-restore](../account-restore.md#threat-model)).

### P3 - a success-page poll during a retry is a second trigger of the self-caused cancel (review of #2210, 2026-10-21)

A retry's `settleOpenRequest` cancels the old Lydia request BEFORE its transaction; until the transaction re-reads
the row, the row still names that request. Lydia's cancel callback landing then was the known trigger of a
self-caused cancel (the take-back in `submit` re-checks capacity). Since #2210 a `confirm-payment` poll from a
success page still open in another tab is a second one: it reads the old request `cancelled-or-expired` and
releases the row (`releaseSettledRefusedRow`, `apps/social-service/src/forms/forms.service.ts`), so a single-seat
form filled in between answers "Form is full" to the payer who was retrying. **Owed:** a decision whether the retry
marks the row as being settled (durable state the release honours) rather than relying on the take-back, and a
seat-hold test interleaving the poll with `duringCancel`. Payments mechanism:
[payments](../frontend/modules/payments.md), [core-service](../services/core-service.md#payments-stripe--lydia).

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
