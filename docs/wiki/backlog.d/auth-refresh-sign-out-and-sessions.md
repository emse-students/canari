## P2 - Auth: credential-less refresh, sign-out, rotation and the sign-in return path

target: 1.11.1

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

### P2 - An iPhone on 1.10.0 still sends a refresh with no credential to production


Found 2026-12-11 by the production reading of the signed-out iPhone fix (`recoverSessionWithoutSavedUser`,
[sessions](../sessions.md#the-credential-a-client-carries-itself), read in
[the readings](../device-readings-1-10-1-prod.md)). Over the ~34 h the production core-service log
retains, 28 of the 92 `Refresh refused for the NATIVE app ... x-canari-refresh=absent` lines came
from an iPhone: 23 native lines from builds older than the fix (`1.8.6` to `1.9.2`, expected until they update), 2 from Safari on the web
and **3 from `client=1.10.0 origin=tauri://localhost`**, which carries the fix. Each of the three
fell in the small hours (about 03:00 to 03:35, container clock) on two different nights, which looks
like a background or resume refresh by a session whose carried credential is gone, NOT a cold start
with no saved user (the one case the fix covers). That reading is a guess to confirm, not a finding.

**To do.** Name the caller of those three: which client path sends a refresh at resume or in the
background without checking that a credential is held (compare `recoverSessionWithoutSavedUser` with
the resume and the push-wake paths), prove it with a unit test that fails without the guard, and
re-count the line on the first production window after the fix. 92 lines in 34 h is also the
baseline to beat: the other 64 are web tabs and Android builds where a cookie can exist.

### P2 - An unclean kill of a browser inside ~30 s of a rotation signs the user out (KILL-2, 2026-10-25; design after the stable)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

A browser or app killed without a clean shutdown (a crash, an OS kill, power lost) inside about
30 s of a refresh rotation, or inside the window of two rotations close together, relaunches
signed out. A desktop browser commits its cookie store lazily, about every 30 s, and has no flush
the page can ask for (Android's `CookieManager.flush()` closes the same hole on the phone -
[sessions](../sessions.md#the-rotation-has-to-reach-disk-and-on-android-nothing-guarantees-that)).
Every start is a refresh and every refresh rotates, so the relaunch presents a superseded token.
The server's rules then decide it, in `apps/core-service/src/auth/auth-sessions.service.ts`:

- `:26-37` (`isPreviousTokenInGrace`) accepts only the ONE previous `jti`, for 60 s after the
  rotation;
- `:218-224` a grace hit reissues the CURRENT `jti` without rotating, and that reissued
  `Set-Cookie` can be lost in the same flush window - which leaves the next start two generations
  behind;
- `:227-246` anything older is a replay: the session row and its push registration are deleted.
  The server cannot tell this from a stolen cookie, and its own comment says so.

**Reproduced on dev with a test-rig Chrome, hard-killed and relaunched each time:**

1. 70 s idle after the last rotation: the cookie on disk is current; the user stays signed in.
2. Rotation forced by a reload, kill about 5 s later: the previous token is presented inside the
   grace window and reissued; the user stays signed in.
3. Straight after case 2, a second rotation and a kill about 5 s later: neither the rotation nor
   the reissue had reached disk. The token presented is two generations old, `Refresh token replay
   detected … presented=older rotatedAgo=12s - session revoked`, and the user is signed out.
   This reproduces at will.
4. Rotation forced, kill 40 s later: current, signed in.

**Candidate fix, to design AFTER the stable, server side, shipped with a stable:** do not rotate
when the last rotation is younger than the grace window. A refresh inside the window returns the
current token unchanged, so a client can never fall two generations behind. Weigh it against how
strict replay detection is, since the window then also widens what a stolen cookie gets. It needs
an Opus security review. The test rig's KILL-2 row waits for the cookie to reach disk before its
kill, because its subject is a commit in flight, not this.

**Production data point, 2026-11-08 (read from the production log, owner-approved): the hole bites without a kill.** A desktop browser with several tabs open, about 28 page loads in 3.7 days, was signed out at 16:33Z by `Refresh token replay detected ... presented=previous rotatedAgo=5095s - session revoked`: it presented the token from BEFORE the rotation of 15:08Z (that browser's last refresh), 85 minutes later. So a superseded token is not only presented by a relaunch inside a 30 s flush window: a multi-tab browser can present one an hour and a half after the rotation (which tab held the stale copy is not read). **The candidate server-side fix above is now the item to build**, not a design for later; it still needs its security review. Sessions and accounts are deliberately unnamed.

**Open observation, unexplained.** The first KILL-2 failure was not a replay: the relaunched
browser presented a refresh cookie for a DIFFERENT session, refused as `no such session`. That
session was absent from `auth_sessions` and from every server line since the service last
restarted, hours earlier, while the seat's live session had rotated three minutes before the kill.
The 401 cleared the cookie before it could be read. A cookie store that had failed to commit since
an earlier kill that morning would explain it, but nothing proves it.
Re-read 2026-11-11: still real - `ROTATION_GRACE_SECONDS` is 60 and `isPreviousTokenInGrace` still accepts the ONE previous `jti` (`auth-sessions.service.ts`, the line numbers above have moved); every refresh still rotates. Re-read again 2026-12-11.
**2026-12-02: the receipt rule, for a client that declares it** ([proof of receipt](../sessions.md#the-previous-token-is-answered-until-the-current-one-is-proven-received-2026-12-02)): the previous `jti` is now answered until the access token minted beside the current one is USED, and never for less than the 60 s clock (`isPreviousTokenAnswerable`); a bundle or native build that does not declare it keeps the clock exactly. It does not close this entry: a browser that used the new token and then lost the cookie COMMIT presents a previous token after its receipt - answered inside 60 s as before, a replay past them (case 2 above), no better and no worse than the clock. Case 3 (`older`) is unchanged. The 2026-11-08 multi-tab line is the same shape - a receipt, then a tab presenting the previous token 85 minutes later.

**Rig data point, 2026-11-22: an empty cookie header with the jar intact on disk, outside the replay window.** A browser relaunched about 74 s after a rotation, after a hard kill, arrived with NO cookie at all (empty `Cookie` header, refresh 401, login page) although the profile's cookie file, read afterwards, held the current refresh cookie. That is not a presented-superseded-token case, so a server-side "do not rotate inside the grace" fix would not cover it; whether Chrome failed to load the jar on the unclean start is unproven. TAB-3b now waits for the commit and asserts the jar before relaunching, so a repeat is recorded INVALID with the jar state ([rig helpers](../../../tools/cross-client-harness/cookiejar.mjs)).

### P2 - The mobile sign-in returns through a custom scheme: PKCE binds the code, not the app (2026-10-23)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

PKCE (S256, [auth](../frontend/modules/auth.md#login-flow)) makes a code worthless to anybody who lacks
the verifier of the request that produced it. It does not say WHICH app receives the redirect: the
phone sign-in returns on `fr.emse.canari://callback`, a custom scheme the OS does not verify, and a
party that runs its own authorization runs its own PKCE too. What closes that is a redirect only
Canari can receive: an `https` callback on a verified host (`MOBILE_APP_LINK_HOSTS` in
`frontend/src/lib/mobile/appSiteAssociation.ts`, App Links on Android, Universal Links on iOS)
registered on the providers in `infrastructure/authentik/blueprints/50-providers.yaml`; then, once
`minClientVersion` covers it ([the floor rule](../legacy-compatibility.md#the-floor-rule-raised-when-both-stores-serve-the-latest-update-owner-2026-10-24)), the custom-scheme redirect URI comes off the providers and core-service
refuses a callback with no verifier
([legacy-compatibility](../legacy-compatibility.md#no-date-yet---an-oidc-callback-with-no-pkce-verifier)).
Owed first: whether `ASWebAuthenticationSession` and the Custom Tab both hand an `https` callback on a
claimed host back to the app on the bench phones, a reading, since no gate here sees it. Re-read
2026-11-11: `fr.emse.canari://callback` is still registered in `50-providers.yaml`; nothing moved.

### P3 - a native app asks for a refresh carrying no credential at all, and nothing says why its store is empty


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-06: the old-build half is answered at DEBUG by `isPreGuardNativeRefresh` ([sessions](../sessions.md#the-credential-a-client-carries-itself)); what remains is a build at or past `1.8.6-alpha.1` that asks with nothing, which still needs the client-side report below._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-11-22: moved to 1.8.0 when 1.7.3 shipped._

_2026-11-20: moved to 1.7.2 when 1.7.1 shipped._

_2026-11-20: moved to 1.7.3 when 1.7.2 shipped._

core-service logs `Refresh refused for the NATIVE app: no canari_refresh cookie. cookies=[]
x-canari-refresh=absent client=<version> origin=<native origin>` at WARN. Since the header transport
shipped ([sessions](../sessions.md#the-credential-a-client-carries-itself)), a client on
`tauri://localhost` carries its own credential, so `absent` from a recent build means the app believed
it had a session while its credential store came back empty - the one cause the comment in
`auth.controller.ts` calls a defect - and the user is sent back to the sign-in.

**Seen twice, unexplained both times.** On dev at the `1.7.0-alpha.1` deploy (2026-11-15), from an
Android device on `1.7.0-alpha.1`, twice ([device-verification](../device-verification.md), the
`alpha.1` rolling-deploy table). On production two minutes after the `1.7.0` deploy (2026-11-18), once,
from an iPhone on `1.6.6` (iOS 17) with an empty cookie list - see the reading of that day in
[device-verification](../device-verification.md#the-production-reading-of-2026-11-18-the-170-stable-deploy).
Both landed right after a deploy, which may or may not matter.

**What is missing is the report that separates the causes** (CLAUDE.md: a correct mechanism with no
report is found by hand). The server cannot tell "the store write failed", "the store was cleared by
the OS" and "the app signed out locally but still asked"; the client can. The fix starts by making the
client state, when it asks for a refresh with nothing to carry, why it holds nothing (never written,
read failed, cleared) - so the next occurrence names its cause instead of being a note.

### P3 - a sign-out that never reached the server leaves a restore key alive in the Google backup


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_Opened 2026-11-13._

A restore key dies with the session that registered it (`ON DELETE CASCADE`), and a sign-out revokes that session under a deadline (`clearAuthUnderway`). Past the deadline the row lives on for its 7-day idle life, and so does the key's copy in a Google backup taken before the sign-out: a new phone restored from that backup would restore a session its owner signed out of. The phone that signed out cannot do it (`canari_restore_attempted` is written at every sign-out). This is the residual the refresh row already has, made reachable from a restored phone. **Remedy, not built:** a durable sign-out - the revocation kept and retried until a status answers it - which is a sessions change, not a restore one ([account-restore](../account-restore.md#threat-model)).

### P3 - a success-page poll during a retry is a second trigger of the self-caused cancel (review of #2210, 2026-10-21)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

A retry's `settleOpenRequest` cancels the old request BEFORE its transaction; until the transaction re-reads the row, the row still names that request. Lydia's cancel callback landing then was the one known trigger of a self-caused cancel (the take-back in `submit` re-checks capacity). Since #2210 a `confirm-payment` poll from a success page still open in another tab is a second one: it reads the old request `cancelled-or-expired` and releases the row (`releaseSettledRefusedRow`), so the seat is free from that write to the take-back, and a single-seat form filled in between answers "Form is full" to the payer who was retrying. Same outcome as the callback race, a wider trigger. **Owed:** a decision whether the retry should mark the row as being settled (durable state the release honours) rather than rely on the take-back, and a seat-hold test interleaving the poll with `duringCancel`.

_Context, from the former backlog section "Payments":_ Lydia ("Paiement Canari") and cash are the only payments since Stripe was removed (#1589, [stripe-archive](../stripe-archive.md), which lists the names kept for rollback and old clients). `payment_provider` is `lydia | disabled`, default `disabled`; mechanism in [payments](../frontend/modules/payments.md) and [core-service](../services/core-service.md#payments-stripe--lydia).

### P3 - the WebSocket credential moves out of the URL (design improvement, 2026-11-13)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

`/api/ws` and the call socket (`/api/call`) carry their short-lived credential in the query string,
because a client that cannot keep the `canari_ws_token` cookie has no other place to put it on an
upgrade request. Every log that prints a request line must therefore be redacted on its own: the
access log has its map (`$logged_request_uri`), and the error log of those two locations is set to
`crit` so it records no request line ([logging](../infrastructure/logging.md#the-error-log-of-a-websocket-location-2026-11-13)).
A level is a per-location setting, so it is a guard to keep, not a property of the design.

**The improvement: no credential in a URL at all**, so no log at any level and no proxy in between
can carry one. Two shapes, to be chosen with a measurement on both phones:

- **A single-use socket ticket.** The client asks an authenticated `POST` for an opaque ticket
  (seconds of life, one use, bound to the user and device) and opens the socket with it; the gateway
  redeems it once. The query then names something already spent.
- **`Sec-WebSocket-Protocol`.** The token travels as a subprotocol value, a header no access or
  error log prints. Needs the gateway and the call service to echo the protocol they accept, and a
  check that every WebView in use sends it on the upgrade.

Done when both sockets authenticate without a query credential, the query path is refused by the
gateway, and the `crit` level on the two locations can return to the server default.
