## P2 - Auth: credential-less refresh, sign-out, rotation and the sign-in return path

target: 1.12.6

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

### P2 - Two KILL-2 cases the 60 s rotation floor does not cover, unexplained (2026-10-25)

The rotation floor itself is built and READ (rig KILL-2, 2026-12-23: [campaign](../cross-client-campaign-1-4-1.md#kill-2-read-on-dev-after-the-rotation-floor-2026-12-23), [sessions](../sessions.md#rotation-replay-and-the-race)).

**Two cases the fix would NOT cover, unexplained:** (a) the first KILL-2 failure presented a refresh cookie for a
DIFFERENT session, refused `no such session`; (b) a browser relaunched about 74 s after a rotation and a hard kill
arrived with an EMPTY `Cookie` header although the profile's cookie file held the current cookie (TAB-3b now
asserts the jar before relaunching, [rig helpers](../../../tools/cross-client-harness/cookiejar.mjs)). Neither recurred in the 11 relaunches of the 2026-12-23 reading; they stay open until one is explained or stops being reported. Procedure for the 1.12.4 alpha, run by the lead with the rig and never a `Reading owed - ` entry: repeat the KILL-2 relaunch loop (at least 30 relaunches, one every 60 to 90 s after a rotation, with the jar asserted before each) and record the `Cookie` header the server saw; if neither case recurs in 30, delete this section.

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
Check first, on the bench phones (no gate sees it), by this procedure, taken as part of the 1.12.4 alpha cut and
never a `Reading owed - ` entry: (1) add `https://dev.canari-emse.fr/auth/mobile-callback` to the dev providers; (2) on the
iPhone and the Mi 9T, start a sign-in with that `redirect_uri` and verify `ASWebAuthenticationSession` and the Custom Tab
hand the callback back to the app (not to Safari or Chrome) with the code and state; (3) only then register it on the
production providers, ship the client using it, and later drop the custom scheme.

### P3 - the WebSocket credential: the mail relay and the call socket, then the query refusal (design improvement, 2026-11-13)

**Built 2026-12-26:** the single-use ticket for `/api/ws` ([socket-ticket](../services/socket-ticket.md)): mint
endpoint, atomic redemption in the gateway's Redis, bound to account and device, client mint with the query
token as the primary path. **Left:** (1) the same ticket (`sock: "mail"` and `"call"`) for `/api/mail/relay`
(shares `socket_token`) and the call socket (`apps/call-service/src/main.rs`, no device id: bind to the account
only), so no socket carries a query credential; (2) the gateway REFUSING `?token=`, dated in
[legacy-compatibility](../legacy-compatibility.md#the-websocket-query-token-2026-12-26-refused-once-the-floor-covers-tickets)
and waiting on `minClientVersion`; then the `crit` error-log level of those locations returns to the default;
(3) the measurement on both bench phones of a ticket round trip on a weak link, taken with the 1.12.4 alpha
(`Sec-WebSocket-Protocol` is built only if it shows the round trip too slow).
