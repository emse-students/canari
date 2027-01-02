## P2 - Sign-in and sessions: two unexplained refresh failures, the mobile sign-in return link, and a socket ticket timing

target: 1.12.6

### P2 - Two KILL-2 cases the 60 s rotation floor does not cover, unexplained (2026-10-25)

The rotation floor itself is built and READ (rig KILL-2, 2026-12-23: [campaign](../cross-client-campaign-1-4-1.md#kill-2-read-on-dev-after-the-rotation-floor-2026-12-23), [sessions](../sessions.md#rotation-replay-and-the-race)).

**Two cases the fix would NOT cover, unexplained:** (a) the first KILL-2 failure presented a refresh cookie for a
DIFFERENT session, refused `no such session`; (b) a browser relaunched about 74 s after a rotation and a hard kill
arrived with an EMPTY `Cookie` header although the profile's cookie file held the current cookie (TAB-3b now
asserts the jar before relaunching, [rig helpers](../../../tools/cross-client-harness/cookiejar.mjs)). Neither recurred in the 11 relaunches of the 2026-12-23 reading; they stay open until one is explained or stops being reported. Procedure for the 1.12.4 alpha, run by the lead with the rig and never a `Reading owed - ` entry: repeat the KILL-2 relaunch loop (at least 30 relaunches, one every 60 to 90 s after a rotation, with the jar asserted before each) and read the server's refusal lines, which now carry what separates the causes
([sessions](../sessions.md#rotation-replay-and-the-race): `user`, `tokenAge`, the account's newest sessions; `held=1`
makes a browser's empty jar a `warn` with its cookie names). **Left because it is a reading:** if neither case recurs
in 30, delete this section.

### P2 - The mobile sign-in returns through a custom scheme: PKCE binds the code, not the app (2026-10-23)

PKCE (S256, [auth](../frontend/modules/auth.md#login-flow)) makes a code worthless without the request's
verifier but does not say WHICH app receives the redirect: the phone sign-in returns on
`fr.emse.canari://callback`, a custom scheme the OS does not verify (still registered in
`infrastructure/authentik/blueprints/50-providers.yaml`). What closes it is an `https` callback on a verified host
(`MOBILE_APP_LINK_HOSTS` in `frontend/src/lib/mobile/appSiteAssociation.ts`, App Links on Android, Universal
Links on iOS) registered on the providers; then, once `minClientVersion` covers it
([the floor rule](../legacy-compatibility.md#the-floor-rule-raised-when-both-stores-serve-the-latest-update-owner-2026-10-24)),
the custom-scheme redirect comes off the providers (core-service already refuses a callback with no verifier, the legacy sweep of 2026-12-29;
[legacy-compatibility](../legacy-compatibility.md#the-sweep-of-2026-12-29-nothing-written-for-an-app-older-than-1124-stays-owner-2026-12-29)).
**Blocked: the procedure below cannot pass on a build as it stands** (read in the code, 2027-01-02): the iOS association
file excludes `/auth/*` and Android's claimed paths do not name `/auth/mobile-callback`
(`appSiteAssociation.ts`); neither platform claims `dev.canari-emse.fr` (`canari_iOS.entitlements`,
`tauri.conf.json`); and the iOS plugin opens its session with `callbackURLScheme` only
(`CustomTabsPlugin.swift`), the `https` callback form being iOS 17.4+ while the app supports 16.0. The probe therefore
needs a native build, and the owner's answer on the iOS versions under 17.4 (keep the custom scheme for them, so it
stays registered, or raise the minimum). Recommended: claim exactly `/auth/mobile-callback`, use the `https` callback
from 17.4, and keep the scheme below it until the minimum moves. Then check, on the bench phones (no gate sees it), by this procedure, taken as part of the 1.12.4 alpha cut and
never a `Reading owed - ` entry: (1) add `https://dev.canari-emse.fr/auth/mobile-callback` to the dev providers; (2) on the
iPhone and the Mi 9T, start a sign-in with that `redirect_uri` and verify `ASWebAuthenticationSession` and the Custom Tab
hand the callback back to the app (not to Safari or Chrome) with the code and state; (3) only then register it on the
production providers, ship the client using it, and later drop the custom scheme.

### P3 - the WebSocket credential moves out of the URL (design improvement, 2026-11-13)

**Built 2026-12-26 to 2026-12-31:** the single-use ticket for `/api/ws`, `/api/mail/relay` and `/api/call`, the REFUSAL of
`?token=` by the three servers, and the client half (a failed mint is a typed `SocketTicketMintError`, no socket, no token in
the URL; [socket-ticket](../services/socket-ticket.md)). **Left, a reading:** on both bench phones on a weak
link, the `socket ticket minted in N ms` line of the app log (`Sec-WebSocket-Protocol` is built only if it shows the round
trip too slow).
