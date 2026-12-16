# The passing-computer sign-in ("ordinateur de passage")

**Decided by the owner on 2026-12-03** ([decisions, item 6](decisions/owner-decisions-of-2026-12-03.md#6-a-web-sign-in-can-be-temporaire-the-passing-computer-ordinateur-de-passage)):
at a web sign-in the person can tick « Ordinateur de passage ». That device reads and writes, but it is
not a durable member of the account's groups: it ends with its session, and the browser erases the
account at the sign-out or at its next opening of the site. Charter principles 1 and 2 ([principes](../principes.md)).

## Why it exists

Measured read-only on production, 2026-12-03 ([chat-delivery](services/chat-delivery.md#orphan-devices-the-gcs-blind-spot-counted-daily-cleaned-by-hand)):
233 orphan devices, 216 of them browsers, 198 of those on an account alive on another device, 76 that
lived under an hour. A one-off web visit enrols a full MLS device that nothing ever ends: it holds a
seat in every group for ever and collects fan-out (27k queued rows). The owner's decision of
2026-11-01 refused a reaper and a revoke-on-sign-out because **no durable fact proved that a device
was closed rather than idle**. The box IS that fact: the person states it at sign-in, the server
records it on the session, and every ending of the session is then the device's ending too.

## What "not a durable member" means in MLS terms

**The passing device is an ordinary MLS member while it lives, and is removed from every tree when its
session ends.** That is the only shape the architecture supports without weakening E2EE:

- A device that never takes a seat would need another path to read - a server-side copy of the
  plaintext (refused, principle 1) or a key shared from another device of the account (the account's
  phone is often offline, and a shared key is exactly the long-lived secret the design avoids).
- MLS has no self-removal a single member can commit (RFC 9420 proposes it; another member commits
  it). The architecture already has the removal path every member runs: the server bans the device id
  (`revoked_device`), the roster batch answers it as `revoked` for every group, and each member's
  client removes the leaf (`removeStrayLeaves`, and the key groups' revoked-leaves pass, both in
  [mls-protocol](protocols/mls-protocol.md#a-revoked-devices-leaf-is-removed-from-every-conversation)).
  The passing device's end reuses exactly that path, so nothing new runs on the members' side.

While it lives it joins like any new web device ([mls-protocol, new device](protocols/mls-protocol.md#new-device-added-to-existing-account)):
it publishes key packages, asks for Welcomes, and gets the history through the existing history
bundle (`POST /api/mls/history-request`). Nothing about the ACCOUNT changes: its other devices keep
every message (principle 2), and what the passing device sent stays in every conversation.

## The chain, end to end

1. **Login page** (`LoginForm.svelte`, browser only - `isTauriRuntime()` hides it): the box writes the
   choice into `sessionStorage` (`rememberVisitorChoice`, `stores/visitorSession.ts`), which survives
   the same-tab MiConnect redirect.
2. **OIDC callback** (`auth.ts`): the choice is read ONCE (`takeVisitorChoice`) and sent as
   `visitor: true`. core-service (`AuthController.oidcCallback`) refuses it from the app's own origins
   (`TAURI_WEBVIEW_ORIGINS`, a 400), and otherwise opens the session with `auth_sessions.visitor = true`
   (migration 037) and a deadline `VISITOR_SESSION_TTL_SECONDS` (12 h) after the sign-in, a refresh
   token carrying `vis: true` and THAT deadline as its `exp`, a refresh cookie WITHOUT `Max-Age` (a
   browser-session cookie), and answers `visitor: true`.
3. **The answer decides, never the box.** If the answer names an account THIS BROWSER KEEPS DURABLY
   (`hasDurableLocalState`: its `mls_device_id_<userId>` is here with no passing mark), the passing
   sign-in is REFUSED (decision item 6, choice 3): the session just opened is ended (`POST
   /api/auth/logout`; it named no device, so nothing is retired), nothing is adopted, nothing local is
   touched, and the callback page says why (`OidcSignInError('visitor-refused')`). The SAME refusal
   runs on EVERY adoption: the refresh answer carries `visitor: true` too, so a passing cookie whose
   logout was lost (or whose tab closed first) is refused by the next load that meets it, and the
   browser is signed out keeping its stores. The refusal costs the durable session this browser held:
   its cookie was replaced, so that session (S0) is unreachable from here and stays on the account's
   sessions list until its idle window ends or the device's next binding ends it as a stray. Otherwise the
   account is marked (`adoptVisitorAnswer`): in memory for this run, and in `localStorage` under ONE KEY
   PER ACCOUNT (`canari.visitor.account.<userId>`), so a second passing account never overwrites the
   first one's mark.
4. **PIN gate**: "Rester connecté" is not offered on a passing computer, and the submit records the
   choice as off (`setDeviceKeyPersistence(false)`), so the device-key vault is tab-scoped
   (`sessionStorage`) and no earlier slot of the account survives here.
5. **Unlock** (`loginImpl`): the device is named to its session (`PUT /api/auth/sessions/current/device`)
   AWAITED, before any key package is published - a refusal fails the login. Without the binding the
   session's end could not name a device to retire, and an unnamed published device is the orphan this
   exists to stop. An offline session does the same on promotion (`promoteOfflineSession`). `bindDevice`
   refuses three bindings, each answered **409 with its reason in `code`** (a `BindOutcome`, classified
   where it is decided; a 404 stays "the session is gone"), and the client acts on the reason
   (`DeviceBindingRefusedError`, review of #4427):
   - `passing-device-fixed`: a passing session re-bound to another id (it names ONE device for its
     life). The client ends the session and resets the browser (`resetRefusedDeviceImpl`): the session's
     ending retires the first device, and the new one is left to nobody.
   - `device-held-durably`: a passing session bound to a device an ordinary live session of the account
     holds (a passing session never takes a durable device). The client ends the passing session and
     erases NOTHING (`refuseDurablyHeldBindingImpl`, login code `visitor_refused`) - the callback's own
     refusal, met late.
   - `device-retiring`: any session bound to a device whose retirement is queued
     (`SessionPushEndService.retirementPending`: the ban is coming). The client resets the device as a
     revoked one (`resetRefusedDeviceImpl`, login code `device_revoked`, a sentence saying why) and the
     next sign-in enrols a fresh id. The server's answer IS the revocation check here: it knows the
     queued retirement, the client's own gate could not.
     A binding that waited on the device's lock while a retirement SUCCEEDED is answered
     `device-retiring` too: the row stays queued until its final pass, so the binding reads it.

   A promotion that meets a refusal stays offline, publishing nothing, and logs the reason; the next
   start answers it.
6. **An ordinary sign-in on a browser where the account was a passing one** takes the device over: the
   mark is cleared and a take-over mark (`canari.visitor.takeover.<userId>`) makes the binding AWAITED
   too (`bindMustPrecedePublishing`), until it is written (`noteDeviceBound`). The binding ends the
   passing session still naming the device (`bindDevice`: a passing stray is ENDED, cause
   `device-rebound`, in the transaction that stamps the new session), and its ending does not retire the
   device, which now belongs to a live session (step 8).
7. **Every refresh** keeps the ROW's deadline and signs the next token from it: the rotating UPDATE
   leaves `expiresAt` alone when `visitor` is set (`CASE WHEN visitor THEN "expiresAt" ...`) and
   RETURNS the deadline and the flag, so the next token's `vis` and `exp` are re-derived from durable
   state, never trusted from the presented token, at no extra read. A token an earlier release signed
   (no `vis`) cannot move a passing row to the ordinary window. The deadline is created in whole seconds,
   the unit of `exp`, so the token's and the row's are one instant. It is ABSOLUTE: neither an open tab
   nor a browser that restores its session cookies keeps the session past twelve hours.
8. **Every ending of the session** goes through `AuthSessionsService.endSessions`, whose transaction
   writes the `session_push_endings` row with `"retireDevice" = true` when the session was a passing one
   bound to a device **and no other live session of the account is bound to that device**
   (`SessionPushEndService.deviceStillBound`, read in the same transaction after the delete): the
   sign-out (`logout`), the panel of another device (`revoked-by-owner`), "sign out the others", a
   replay, a restore, `device-rebound`, and **the deadline**, which the hourly sweep ENDS for a passing
   session (cause `expired`) instead of only dropping it. An ordinary session's expiry still ends
   nothing on chat-delivery ([sessions](sessions.md#a-session-that-ends-takes-its-devices-push-registration-with-it-2026-10-22)).
9. **The outbox** (`SessionPushEndService`) calls chat-delivery's
   `DELETE /api/internal/mls/devices/users/:userId/:deviceId/visitor-end` - the same sequence as an
   owner's device delete (`banAndPurgeDevice`, `utils/device-ban.ts`): purge the memberships, key
   packages, one-time packages and queued rows (recording the key groups held), ban the id as
   `retired`, signal a live socket. **Re-read at every pass, UNDER THE DEVICE'S LOCK**: a device a live
   session holds at drain time is not retired - a binding committed concurrently with the ending could
   not be seen by the ending's own check. The re-read alone was not enough (review of #4427): a binding
   could read "no retirement queued" before the ending committed, and commit AFTER the drain's re-read
   found no holder and retired the device. So a binding (its read-and-stamp) and a retirement (its
   re-read and its call) both take one transaction-scoped advisory lock on (account, device)
   (`SessionPushEndService.lockDevice`, `pg_advisory_xact_lock`), and the pending read is made inside
   the binding's transaction: whichever takes the lock first, the other sees it - a binding committed
   first is the holder the re-read finds, a retirement first leaves its row queued for the binding to
   read (`device-retiring`). **A skip is written, not re-checked**: finding a holder sets the row's
   `"retireDevice" = false` in the same locked transaction, so no later pass - the final one, after the
   holder itself ended - retires a device a durable session owned. The lock is held across the call,
   bounded ABSOLUTELY (`AbortSignal.timeout`, beside axios' inactivity `timeout`).
   The ending itself (`enqueue`) does not take it: its transaction has already deleted its session row,
   which a binding deletes as a stray while holding the lock, so the two orders would deadlock - and the
   ending retires nothing; the retirement, the one act that can harm a durable device, is the one
   serialised. The ordinary restart (a session already naming its device, no stray) reads once and
   takes no lock. The retirement and the push ending are two steps of one pass, each
   named in the error line when it fails; a failed retirement does not stop the push ending, and the row
   stays until both succeeded. Retried with backoff until 2xx; the final pass (one access-token lifetime
   after the end) repeats it, which also covers a key package a still-valid access token could publish
   after the end - the ban refuses it.
10. **The members' clients** remove the leaf at their next roster pass, as for any revoked device.
11. **The browser erases the account - that account only**:
    - **A sign-out** from the navbar, the dashboard, the PIN gate or the maintenance gate goes through
      `endSessionByChoice`, which for a passing account runs `endVisitorSessionImpl`: the ONE device
      reset (`wipeRevokedDevice`, cause `visitor`), whose `clearAuth('visitor-ended')` ends the session
      server-side; then the marks are
      forgotten. When the reset did not reach its `clearAuth` - it threw, or it was already done for
      this device (a second passing sign-out at the PIN gate) - `endVisitorSessionImpl` runs it in
      `finally`, so the session always ends, and never twice.
    - **Any other end** - the browser closed (its session cookie is gone), the deadline passed, the
      session revoked from the phone - is met by the next refresh, refused with a 401, at a cold start or
      live. `settleSessionEndByRevocationImpl` answers it with the same reset when the refused account is
      marked as a passing one. A transport failure is not an answer and erases nothing.
    - **What the reset erases is a fact about the browser, for EVERY cause** (`revokedWipeScope`): the
      account alone (`wipeAccountOfRevokedDevice`) when the browser recorded another account's device
      identity (`recordedDeviceIds`), the whole browser store otherwise. The same question native
      asks of its install. It is never read from the passing mark, which the tab that ended the
      passing session first has already removed: a `device_revoked` frame met by a second tab, the
      deadline's sweep met by an open tab, and the owner removing the passing device from their phone
      all erase the passing account alone when the computer's owner keeps theirs here.
12. **The identity providers are signed out with it**, on every one of those paths - next section.

## The identity providers are signed out with every passing ending (P1, 2026-12-04)

**Read on dev, `1.8.7-alpha.1`, twice:** on a browser holding only the passing account, the sign-out
logged `[A] signout: MiConnect session NOT ended (no-id-token)`, MiConnect still answered the account,
and after the session ended (the replay ending too) one click on « Se connecter » with nothing typed
opened a new Canari session for the account that had left - stopped only by the PIN gate. The cause
was an ORDER: the whole-browser wipe (`wipeDeviceToFactory`) took `canari_oidc_id_token` with it, and
`leaveSignedOut`, which builds the end-session request from that token, runs after the wipe. Beside
another account the scoped wipe left the key, which is why it was missed.

**And MiConnect is not the only session** (review of #4438): authentik's end-session runs its
invalidation flow, which ends authentik's session alone. The school CAS keeps its own
([authentik](infrastructure/authentik.md#signing-out-of-canari-ends-the-miconnect-session-2026-10-14)), so
on an account that signs in through the CAS the next person's « Se connecter » went through the CAS
silently, as the account that left. The dev readings used a password test account and could not see it.

### The design (lead's decision, 2026-12-04, reversible)

**A passing ending owes a sign-out from the identity providers, and the debt is DURABLE STATE**
(`stores/passingLeave.ts`):

1. **Owed before anything is erased.** The ONE reset (`runRevokedDeviceWipe`) calls `owePassingLeave`
   before its first step whenever the cause is `visitor` OR the account carries the passing mark (a
   `device_revoked` frame on the passing tab resets it as `revoked`). It writes
   `localStorage['canari.passing.leave'] = { state: <uuid> }` and leaves the id_token where the sign-in
   wrote it. A leave already owed is kept as it is: its state may already be on its way to MiConnect.
2. **The factory wipe keeps it, by ALLOWLIST.** Its storage step reads `passingLeaveEntriesToKeep`
   (the marker and the id_token, and nothing when no leave is owed), clears, and puts those two back;
   the survey does not count them as survivors. An ordinary revoked device keeps nothing, as before.
3. **The leave is a chain, decided from the store and the address the page arrived at**
   (`planPassingLeave`, pure):
   - **MiConnect first**: `<issuer>end-session/?id_token_hint=...&post_logout_redirect_uri=<origin>/login&state=<uuid>`.
     authentik appends the `state` to the return address (`end_session.py`, 2026.8), so **arriving at
     `/login` with that state PROVES the leg ran**. Before the navigation, the leg's state is added to
     the marker's `sent` list (shared by every tab) AND kept as THIS tab's leg in `sessionStorage`
     (`canari.passing.leg`, which survives the tab's own round trip through MiConnect) - review of
     #4438. The first leg carries the marker's `state`; a later one a fresh nonce. A return carrying
     ANY state of the list proves MiConnect's leg ran.
   - **A leg that never came back ends at that tab's next load, never later.** authentik does not
     return the state when the hint fails its signature or issuer (400, session NOT ended: a rotated
     key, or a marker and a forged token planted by somebody), when the return address is refused
     (400), when a flow plan is pending in its session (an empty 200), or when the network fails. A
     load whose OWN tab leg is in the list and that arrives anywhere but `/login?state=<a sent leg>`
     takes the no-return path below (`never-returned`, logged at error), which removes the marker, the
     token and the tab's leg. Resending the same leg would have bounced every load forever.
   - **Only the tab that sent a leg may conclude it never came back.** A second tab of the same
     browser (a 401, a `device_revoked` frame, another tab's deletion, any navigation that re-runs the
     root load) finds the marker with a leg it did not send: that leg may still be on its way back,
     and ending the leave there removed the marker under it, so its return found nothing owed and
     SKIPPED THE CAS (the bug the round-3 review found). That tab sends a leg of its OWN instead:
     end-session is idempotent (a second one ends nothing more, and still comes back with its state).
     Whichever tab comes back first goes on to the CAS and ends the leave; the other comes back to an
     ordinary `/login`.
   - **Termination, from durable state, whatever the tabs do:** every tab that loads either sends one
     leg or ends the leave, and a tab that sent a leg ends it at its next load (CAS when the return
     proves it, the flow when it does not). So the leave ends at the first load, in any tab, following
     a leg that tab sent. A sending tab closed mid-hop only hands the ending to the next tab that
     loads, which needs two loads at worst. Waiting for the sending tab instead was rejected: nothing
     but a clock tells a tab mid-hop from a closed one.
   - **A leg that cannot be recorded** (`sessionStorage` refusing the tab's leg, or `localStorage`
     the marker) could never be concluded and would send a leg at every load: the no-return path at
     once, said at error, and nothing escapes into the root load.
   - **A DUPLICATED tab** (the browser's "Duplicate tab" copies `sessionStorage`, the leg with it)
     cannot tell itself from the tab it was copied from, so it may conclude `never-returned` while
     that tab is still on its way: it ends the leave through the flow, which ends MiConnect AND the
     CAS, and the original tab's return finds nothing owed. Nothing survives; only the proof is lost
     and the error line accuses a leg that did return. Accepted: a duplicated tab of a passing session
     during its own leave.
   - **Then the school CAS**: `https://cas.emse.fr/cas/logout`. The marker and the id_token are removed
     right before this navigation, because it is the last hop: the CAS does not follow a `service`
     return (read anonymously on 2026-12-04: `/cas/logout?service=...` and `/cas/oidc/oidcLogout` with a
     `post_logout_redirect_uri` both answer 200 on their own page, and the CAS registry is the school's).
     The person ends on the CAS's "Logout successful" page; with no CAS session the page is the same,
     so it runs for every passing ending, whatever source the account signed in with.
   - **No usable id_token** (none, or an issuer on another origin) **or a leg that never returned**:
     authentik refuses any return address without a valid hint, so the leave goes to Canari's
     **passing-leave flow** (`/if/flow/canari-passing-leave/`, `40-authentication.yaml`): authentik's
     own `default-invalidation-logout`, then a static redirect stage to the same CAS logout. Both
     providers end, with no hint and no interactive stage; nothing comes back to prove it. The marker
     and the token are removed before it, and it is said at error. A passing sign-in always carries an
     id_token that comes back, so this is a defect's branch, not a path. The flow is reached by URL
     only: no provider names it (and the brand names its own, below), so no other application's sign-out changes, and nothing is
     configured on the CAS (its logout is a plain GET).
   - **The brand NAMES its logout** (`flow_invalidation: default-invalidation-flow`, `70-brand.yaml`,
     review of #4438). It was unset, and authentik 2026.8 then resolves `/flows/-/default/invalidation/`
     (/if/user/'s "Sign out", and any application sending its people there) to the first
     invalidation-designated flow, by slug, that the request may run (`ToDefaultFlow` and
     `Flow.with_policy`, read in the pinned image): `canari-passing-leave` sorts before
     `default-invalidation-flow`, so adding it would have signed EVERY MiConnect user out of the CAS.
     Naming the flow the lookup already resolved to changes nothing for anyone, and
     `test-end-session.py` asserts the resolution, signed in and not. Every provider already names
     its own invalidation flow (`50-providers.yaml`); none is changed.
   - **A build naming no MiConnect** removes the marker and the token and says so at error.
   - **One hop per page**: once a page sent the document somewhere, every later seam of the same page
     sends nothing (a second `assign` would replace the first). **Nothing can keep the page**: no
     "leave this page?" prompt is raised while a hop is under way (`navigation/unloadPrompt.ts`, the
     ONE way the app raises one: `promptBeforeUnload` for a listener, `unloadPromptAllowed` in
     `guardUnsavedChanges`; `unloadPrompt.callSites.test.ts` fails on any other site). The session is
     dead, unsaved work could not be saved anyway, and a prompt would let "Stay" keep a page whose hop
     already removed what it owed (review of #4438: the old put-back read a prompt answered "Leave" -
     the old document runs until the new response commits - as "Stay", and wrote the previous
     person's id_token back). So a hop is never cancelled, nothing is re-sent and nothing is put back.
     A page the back/forward cache brings back after a hop is RELOADED (`pageshow` with `persisted`):
     its root load waited for the departure and never settled, so it could draw no route; the reload
     reads the store afresh.
   - **A hop the person STOPS (Stop, Esc) freezes that document**, stated: the page is marked
     leaving, its root load never settles, and « Se connecter » stays held, until a manual reload.
     That reload is an ordinary load, and durable state ends the leave from there (the no-return path
     for a MiConnect leg; nothing owed after a CAS or flow hop, which removed the marker before they
     went). No timer unfreezes it: nothing but a clock would tell a stopped hop from a slow one.
4. **Who sends it** (`leaveAfterPassingEnding` in `stores/auth.ts`, which answers whether it sent the
   document, so no caller ALSO goes to `/login` and races the navigation):

   | Ending | Seam |
   | --- | --- |
   | « Se déconnecter » (navbar, dashboard, PIN gate, maintenance gate) | `leaveSignedOut` asks it first |
   | a refresh answered 401: another tab's sign-out, a replay, the deadline, the browser closed then reopened, the device removed | `handleSessionExpired` -> `leaveEndedSession` |
   | a `device_revoked` frame on the passing tab | the same seam |
   | anything the PIN gate is told (a passing reset, a binding refused, `device-held-durably`) | `applyPinFailure` asks it FIRST and stops there |
   | **every load of the site**, before anything else (a session check, a cold-start reset, a usable `/login`) | the root `+layout.ts` load, with the address it arrived at; it then returns a promise that never settles, so NO route mounts while the document leaves (a mounted `/auth/callback` could finish a sign-in, whose adoption forgets the leave, and skip the CAS hop) |
   | the identity-split notice, the account deletion (Settings, or another tab), a sign-out with no passing ending registered | **owed at the root, `clearAuth`**, for any account carrying the passing mark - so no caller can forget it - then sent by `leaveSignedOut` or the next load. **Only while the browser's saved user still names that account**: a lingering tab still holding it in memory, told of a deletion after the next person signed in elsewhere, would otherwise sign the NEW person out at their next load (the first sign-out already owed it) |

   The last row is what makes it hold across a closed tab: a tab killed between the reset and the
   leave leaves at the next opening, and so does one whose MiConnect leg met a browser error page or
   a Stop (the marker and the leg are still there: the no-return path). The CAS hop and the flow hop
   are NOT retried: the marker is removed before each, since neither can ever return a proof, so an
   error page or a Stop on one of them loses the leave ("Not covered" below). And it is the MiConnect
   return's landing (`/login?state=...`) that sends the CAS hop.
5. **Never decided by Canari's own backend.** `planMiconnectSignOut`'s `offline` answer (which includes
   core-service being slow) does not apply to a passing leave: it navigates anyway - a browser error
   page beats a live account. Only a MiConnect leg is picked up again at the next load (through the
   no-return path, since it did not come back); an error page on the CAS or the flow hop is not.
6. **« Se connecter » waits** while a leave is owed (`LoginPage`: `passingLeaveOwed`, and a listener
   for a reset that runs while the page is up).
7. **The durable-browser refusals leave too** (the callback, a refresh, `device-held-durably`): the
   person explicitly asked for a passing sign-in. The callback stores the id_token it just received
   for the hint; the refusal's sentence is carried in `sessionStorage` (`canari.passing.notice`, this
   tab only, read once) and `/login` shows it when the person comes back to Canari in that tab.
8. A new sign-in in the browser supersedes an owed leave (`adoptSignedInSession`).
9. **Never in the installed app**: core-service refuses a passing sign-in from its origins, so
   `owePassingLeave` writes nothing there (accused at error), `passingLeaveOwed` is false there and
   `leaveAfterPassingEnding` sends nothing - a marker there would only hold the sign-in disabled.

**authentik's two behaviours it stands on are pinned** by `infrastructure/authentik/test-end-session.py`,
run by `test-blueprints.sh` on every Canari application: an EXPIRED hint (`verify_exp: False` today)
still returns to `/login?state=...`, and a hint with a bad signature is refused. If the first ever
flips, every leave falls to its no-return path, and the blueprint suite says so first. The same script
drives the passing-leave flow through the executor API, signed in and not: its answer is the redirect
to the CAS logout with no stage asking anything, and the authentik session is gone.

**The id_token in the address.** authentik's end-session accepts POST (`EndSessionView.post`), but its
CSRF middleware (`authentik.root.middleware.CsrfViewMiddleware`, not exempted on that route) refuses a
cross-origin form without its token, so the request stays a GET and the hint is in the shared
computer's history. What it gives whoever reads it: an id_token with `iss`, `sub`, `aud` and times only
(no profile claim, `include_claims_in_id_token: false`), whose one use is to sign that account out
of MiConnect. Accepted, stated.

**Rejected:** `prompt=login` on the next sign-in (it would protect only sign-ins made through Canari,
not the CAS or MiConnect pages, and needs the same durable mark anyway); bounding MiConnect's session
(an identity-provider setting for every application).

**Not covered, stated:**

- **The Alumni (SAML) session is ended by the last hop, chosen by the source of THIS sign-in
  (decided 2026-12-07, built for `1.9.0`).** Alumnforce publishes a single-logout endpoint
  (HTTP-Redirect); authentik 2026.8's SAML source `SLOView` only logs out locally, with no signed
  `LogoutRequest`, so the hop is a bare GET of `https://mines-saint-etienne.org/sso/saml/sloservice`
  (the owner counted that reading passed). It never returns, so it replaces the CAS hop, and the
  choice needs a per-sign-in discriminator stated where it is KNOWN:
  1. **Born** in authentik: the expression policy `miconnect-stamp-alumni-sign-in` (`20-enrollment.yaml`),
     bound to the `miconnect-login` stage of BOTH flows an Alumni sign-in ends in
     (`miconnect-alumni-authentication` and the shared `miconnect-enrollment`), writes
     `canari_signin_source = "alumni:<pk of the pending user>"` into the browser session when the plan
     context's `source` is the `alumni` one. A CAS sign-in writes nothing. The stamp names the ACCOUNT
     because it is written BEFORE the login stage and only a logout clears it: a login refused after
     the stamp would otherwise leave it in an anonymous session for the next person's CAS sign-in. The
     policy never raises and always passes (an error is logged, the source then reads as CAS).
  2. **Carried** by the scope mapping `miconnect-claim-signin-source` (`10-mappings.yaml`, the three
     Canari providers): it reads the session the token was issued for, through authentik's own `SessionStore` (the
     model's `get_decoded()` raises on 2026.11), and returns the userinfo claim `signin_via_alumni`
     (true only when the stamp names the token's own user; false otherwise; null when the session
     cannot be read or is gone - warned, with the exception's type and trace). core-service
     (`readSignInViaAlumni`) hands it to the client in the sign-in response; an absent or non-boolean
     claim is accused `[SIGNIN_SOURCE_UNKNOWN]` and omitted. Nothing is stored server-side.
  3. **Kept** on the device (`canari_oidc_signin_via_alumni`, written by `rememberSignInSource`, replaced
     by every sign-in, removed at sign-out) and **copied into the owed marker** by `owePassingLeave`
     BEFORE the reset erases it (`viaAlumni`).
  4. **Used** by `planPassingLeave`: `true` ends on the Alumni single logout (or, with no id_token, the
     flow `canari-passing-leave-alumni`); `false` and UNKNOWN end on the CAS. Unknown is accused by
     `owePassingLeave` and is the old behaviour, a leave that may leave the Alumni session open - never
     a guess from `alumni_linked` or the username.
  Residual risks: (a) the blueprint test (`test-signin-source-claim.py`, part 2b) drives the REAL Alumni
  authentication flow to its login stage and reads the claim with the very session it logged in, so
  the stamp surviving `login()`'s `cycle_key` is proven; what no CI drives is Alumnforce's own SAML
  round trip and its logout, so
  the CAS sign-in steps of the former dev reading are counted passed (owner's hand, 2026-12-07; the entry was deleted 2026-12-12)
  **With the card caveat removed (owner, 2026-12-07: the text was too long), an Alumni session can stay open on a shared computer**, and case (c) below stays open even after the fix. (b) The same account signing in through Alumni and
  then through the CAS in the SAME browser session, with no sign-out between, still reads Alumni (the
  stock CAS flow is not ours to stamp): a passing leave always signs out first. (c) **On the
  Alumni-chose-CAS enrolment path** (`20-enrollment.yaml`, the `alumni_route = cas` branch of the
  enrolment flow) the person leaves Alumnforce's session open while they sign in through the CAS; the
  resulting sign-in is a CAS one, so its leave ends on the CAS hop and the Alumnforce session stays
  open. Stated, not fixed: ending it would need a hop per source on one leave.
- **An ending whose page never reaches the providers and is never opened again** (the browser closed
  on the error page): the CAS and MiConnect cookies are browser-session cookies, so closing the
  browser drops them; a browser that restores them restores the site's tab too, whose load leaves.
- **The CAS hop and the flow hop are unproven by construction.** The marker is removed right before
  each (nothing comes back from either to prove it), so a Stop, a network or DNS error page, or a CAS
  that one day asks for a confirmation page the person closes LOSES the leave: on the CAS hop the CAS
  ticket stays alive; on the flow hop MiConnect stays signed in too. Keeping the marker instead would
  send the same hop at every load forever, with nothing able to tell it was taken. The reading checks the CAS
  session is really gone; that reading was not taken, the owner closed it 2026-12-07 ([decisions](decisions/owner-decisions-of-2026-12-07.md)).
- **A tab closed without signing out, the browser still open**, ends nothing until Canari is opened
  again in that browser; meanwhile the MiConnect and CAS sessions are usable from other applications
  and pages.
- **A hostile next person can cancel a pending leave** by clearing the site's data. The leave protects
  only when it completes while the passing user is still there: the sign-out they chose, or the
  ending they watch.

## What a closed browser leaves, until the next visit

Between a closed browser and the next visit, the account's stores are still on disk, and NOT all of it
is sealed:

- **Sealed**: message bodies, the outbox and the MLS state are encrypted under the device key
  ([auth, PIN and device key](frontend/modules/auth.md#pin-and-device-key)), derived from the PIN over a
  salt the server hands only to a live session of the account; the only copy of the derived key was in
  the tab's `sessionStorage`.
- **In clear**: the conversation list (`ConversationMeta`: names, avatar media ids, read state), the
  passing mark naming the account id, and what every account leaves (the in-app log, the HTTP cache).
  Keeping the conversation list in memory only for a passing account would need a second, in-memory
  implementation of the whole storage interface the session uses; the login hint therefore promises no
  more than is true: the session ends at the sign-out, at the browser's close unless the browser
  restores its tabs, and at the latest twelve hours after the sign-in; the messages are erased at the
  sign-out or at the next opening of the site. Closing the
  gap is planned: [a passing computer keeps no readable metadata after a close](backlog.d/mls-state-ownership-native-checkpoint-and-resume.md#p2---a-passing-computer-keeps-no-readable-metadata-after-a-close).

The next open of the site in that browser erases the account's stores. A browser set to restore its
previous session keeps session cookies alive across a restart: the session then continues as the
person left it, and the server's deadline, twelve hours after the sign-in, still ends it.

## Rollout

**chat-delivery is replaced before core-service**, and that is a declared fact, not an accident of
names: core-service's `depends_on` names chat-delivery-service in both deployed compose files, and
`replace-modes.py` orders every replacement after what it depends on. `deploy-replace.test.sh` asserts
the order on both estates. Without it a new core could drain a `retireDevice` row against an old
chat-delivery, whose missing `visitor-end` route answers 404: the row is retried, never dropped (a
retirement is a privacy promise, and the 404 heals the moment chat-delivery is new), but while it waits
every binding of that device is refused `device-retiring`. A refused binding no longer fails a login
unexplained: the device is reset and the next sign-in enrols a fresh id (step 5). The release replaces
both services together, since both change in it; a partial deploy that only rebuilds core finds
chat-delivery already carrying the route.

## What it does not cover, stated

- **The identity-split notice's sign-out** keeps the local state on purpose (the state belongs to
  another account than the token's), so a passing mark on that browser is erased at the next session
  end instead.
- **A browser whose site data is never opened again** keeps the stores described above on disk; the
  server side is ended by the deadline regardless.
- **A rolling deploy or a rollback** (migration 037): a replica of the previous release reads no
  `visitor` and signs no `vis`, so for the overlap a passing session IT refreshes gets the ordinary
  30-day window back, and an ending it handles queues no retirement - the device is then the ordinary
  orphan it would have been without this feature. The next refresh this release answers puts the
  passing deadline back in the token only if the row still carries it; one the old replica moved stays
  moved.
- **The installed app** never offers the box: it is the person's own device, and core-service refuses
  the flag from its origins.

## Tests

- core-service: `auth-sessions.service.spec.ts` (the absolute lifetime across rotations, every ending
  carries the flag, the sweep ENDS an expired passing session, a passing session never re-binds, a
  passing stray is ended as `device-rebound`, a passing session never takes a device an ordinary live
  session holds, a device with a queued retirement is never bound - each a typed `BindOutcome`, read
  under the device's lock taken first and on the same transaction; the ordinary restart takes no lock),
  `session-push-end.service.spec.ts` (the drain-time re-read and the call run under the device's lock,
  a skip writes `"retireDevice" = false` under it, the call carries an absolute abort signal,
  the drain-time re-read skips a device a live session holds, the retirement
  before the push pass, no retirement when another live session holds the device, a refused retirement
  is retried while the push ending still runs, each step named), `session-push-end.integration.spec.ts`
  (migration 037 twice, the sweep's outbox row and call, an ordinary binding that ends a passing stray
  without retiring the device, and a binding racing a retirement WAITS on the device's lock - read in
  `pg_locks`, never on a clock - then is refused; without the lock it fails; a skipped retirement stays
  withdrawn after the holder ends, on PostgreSQL),
  `auth.controller.spec.ts` (callback, cookie without `Max-Age`, the token's `exp` is the row's
  deadline and survives every refresh, the app's origins refused, the three refusals answered 409 with
  their code). `deploy-replace.test.sh`: chat-delivery is replaced before core on both estates.
- frontend, the wipe scope: `deviceReset.revokedScope.test.ts` (the web erases the account alone when
  the browser recorded another account).
- chat-delivery: `internal.controller.visitor-end.spec.ts` (purge, ban `retired`, signal, in order;
  the internal secret).
- frontend: `visitorSession.test.ts` (choice read once, a mark per account from the answer, the answer
  held in memory, the take-over, the durable-state test), `auth.pkce.test.ts` (a passing sign-in of a
  durably kept account is refused and ends its session, nothing local touched; with the logout LOST,
  the next load's refresh refuses the passing cookie too; a LEGITIMATE passing refresh, first load or
  reload, is adopted - token kept, mark set, its own device kept), `authSessions.nativeTransport.test.ts`
  (a 409 is a typed refusal only for a code the client knows; a 404 is not one),
  `promoteOfflineSession.test.ts` (a refused binding keeps the promotion offline and names the reason),
  `unloadPrompt.callSites.test.ts` (over `src`, `src/app.html` and `static/**/*.js`, comments
  stripped: a `beforeunload` listener in any spelling - `addEventListener`, `onbeforeunload`, the
  legacy `<svelte:window on:beforeunload>` - lives only in `unloadPrompt.ts` and the listening-only
  `pageUnload.ts`; a listener named by a template literal or a variable in a file about unloading is
  refused; every `beforeNavigate` `cancel()`, destructured or not, comes after a guard -
  `if (!unloadPromptAllowed()) return` or an `if (... willUnload ...) return`; self-tests feed it each
  bypass shape), `unsavedChanges.test.ts` (no prompt once suppressed),
  `signOutDuringLogin.test.ts` (the REAL `loginImpl` on a PIN unlock meeting a dead passing refresh:
  its OUTER `SessionExpiredError` catch forgets the user before `onSessionExpired` - the revocation
  wipe has not run - and `endExpiredSessionAndLeave`, the one reaction `handleSessionExpired` runs,
  still owes the leave and sends MiConnect's end-session with the hint),
  `revokedDeviceReset.test.ts` (a passing session's refusal runs the ONE reset; two
  accounts on one browser - the owner's keeps everything, including when a `device_revoked` frame or the
  owner's removal of the passing device starts the reset; a second passing sign-out still ends the
  session; an ordinary one keeps its stores; another account's mark erases nothing; the three binding
  refusals - `device-retiring` and `passing-device-fixed` reset the device with a sentence saying why,
  `device-held-durably` ends the passing session and erases nothing; and, on a browser keeping no
  other account and a wipe that runs production's allowlist, the leave is owed before the wipe and
  kept by it, and the end-session request carries the id_token, for the chosen sign-out, the refresh
  refusal, the `device_revoked` frame, the gate's binding refusal and `device-held-durably`; a tab
  killed between the reset and the leave leaves at the next load; the expiry seam's exit
  (`leaveEndedSession`) leaves and never also goes to `/login`; an ordinary revoked device owes
  nothing; the id_token reaches no log line; the identity-split notice, the account deletion, the
  other-tab deletion and a sign-out with no passing ending registered each owe the leave at `clearAuth`
  and `leaveSignedOut` sends it, while an ordinary account owes nothing),
  `layout.passingLeave.test.ts` (the root load, with the real leave: it goes before the session
  check, on `/chat`, `/login` and `/auth/callback`, and the load never settles; the MiConnect return
  goes on to the CAS; nothing owed settles as before), `LoginPage.passingLeave.svelte.test.ts`
  (« Se connecter » disabled when owed at draw time and when owed while on screen),
  `passingLeave.test.ts` (a sent leg that never returns - a 400, an empty 200, a network failure,
  another state - ends at the next load through the passing-leave flow, marker, token and tab leg
  gone; two tabs sharing the store, both orders: the second tab sends its own leg and never ends the
  first's, whichever comes back first reaches the CAS and the other finds nothing owed; a tab without
  a leg never concludes `never-returned`; the sending tab closed: the next tab ends it within two
  loads; a duplicated tab ends it through the flow; an editor with unsaved work raises NO prompt on a
  hop and the document goes; a bfcache restore after a hop reloads, a plain `pageshow` changes
  nothing; a refused
  `sessionStorage` or `localStorage` write takes the flow; the flow's slug and CAS target are the
  blueprint's; a
  planted marker with a forged token ends within two loads; one hop per page; a build naming no
  MiConnect forgets both; the chain: MiConnect with the
  hint, the `/login` return and the state, then the CAS with the marker and the token removed before
  it; a return without the state proves nothing; no id_token signs MiConnect out without a return and
  says the CAS is not ended; a foreign issuer gets no hint; a second ending keeps the first state; the
  allowlist; a navigation that throws keeps the marker and allows prompts again; the carried notice; the CAS logout's origin is
  the blueprint's CAS source), `auth.miconnectSignOut.test.ts` (Canari's backend unreachable: a
  passing leave still navigates and stays owed; the expiry seam and the PIN gate ask the leave first;
  the installed app neither owes nor sends one), `infrastructure/authentik/test-end-session.py` (on a
  real authentik: an expired hint returns with the state, a forged one is refused),
  `signOutCause.callSites.test.ts` (the `visitor-ended` label, `refuseDurablyHeldBindingImpl`'s
  included, native mapping included).

**No write after the clear (2026-12-13).** A deadline that ends a passing-computer session in an OPEN tab runs `clearAuth('visitor-ended')` while the connection sync may still be mid-await; its later writes (message-store open, `history_last_connected` stamp, audit records) left an empty IndexedDB database and a per-user key behind about 140 ms after the wipe. `syncConnectionAfterWsOpen` and `runConnectionPass` (`initializeConnection.ts`) now compare `signOutGeneration()` with the value read at their start and write nothing once it moved (a fact, not a clock). Test: `initializeConnection.test.ts`.
