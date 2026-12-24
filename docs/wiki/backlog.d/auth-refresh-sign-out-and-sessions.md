## P2 - Auth: credential-less refresh, sign-out, rotation and the sign-in return path

target: 1.12.3

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

### P2 - Two KILL-2 cases the 60 s rotation floor does not cover, unexplained (2026-10-25)

The rotation floor itself is built and READ (rig KILL-2, 2026-12-23: [campaign](../cross-client-campaign-1-4-1.md#kill-2-read-on-dev-after-the-rotation-floor-2026-12-23), [sessions](../sessions.md#rotation-replay-and-the-race)).

**Two cases the fix would NOT cover, unexplained:** (a) the first KILL-2 failure presented a refresh cookie for a
DIFFERENT session, refused `no such session`; (b) a browser relaunched about 74 s after a rotation and a hard kill
arrived with an EMPTY `Cookie` header although the profile's cookie file held the current cookie (TAB-3b now
asserts the jar before relaunching, [rig helpers](../../../tools/cross-client-harness/cookiejar.mjs)). Neither recurred in the 11 relaunches of the 2026-12-23 reading; they stay open until one is explained or stops being reported.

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
[logging](../infrastructure/logging.md#the-error-log-of-a-websocket-location)): a guard to keep, not a
property of the design.

**Build: no credential in a URL at all**, in one of two shapes, chosen by a measurement on both phones: a
single-use socket ticket (an authenticated `POST` returns an opaque ticket, seconds of life, one use, bound to
user and device, redeemed once by the gateway), or `Sec-WebSocket-Protocol` carrying the token (gateway and call
service echo the accepted protocol; check every WebView sends it). Done when both sockets authenticate without a
query credential, the gateway refuses the query path, and the `crit` level can return to the server default.
