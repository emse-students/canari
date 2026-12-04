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
12. **MiConnect's session ends with it**, on every one of those paths - next section.

## The MiConnect session ends with every passing ending (P1, 2026-12-04)

**Read on dev, `1.8.7-alpha.1`, twice:** on a browser holding only the passing account, the sign-out
logged `[A] signout: MiConnect session NOT ended (no-id-token)`, MiConnect still answered the account,
and after the session ended (the replay ending too) one click on « Se connecter » with nothing typed
opened a new Canari session for the account that had left - stopped only by the PIN gate. The
cause was an ORDER: the whole-browser wipe (`wipeDeviceToFactory`) took `canari_oidc_id_token` with it,
and `leaveSignedOut`, which builds the end-session request from that token, runs after the wipe. Beside
another account the scoped wipe left the key and the sign-out worked, which is why it was missed.

**The design: the reset takes the token first, and every passing ending leaves through end-session.**

- **One take, in the one reset.** `runRevokedDeviceWipe` calls `holdMiconnectSignOutOfPassingEnding`
  (`stores/auth.ts`) before its first step, whenever the cause is `visitor` OR the account carries the
  passing mark (a `device_revoked` frame on the passing tab resets it as `revoked`). The token moves
  from the store into memory (`held`), never logged, and is used once. Taken in the reset, not in each
  caller, because the reset is the one thing that erases it: no path can reach the erasure without
  passing the take.
- **The end-session request comes AFTER the reset, never before**: on the web it is a document
  navigation, which would abort the logout request and the erasure still running on this page.
  `leaveSignedOut` uses the held token, marks the leave `left`, and a second leave arriving meanwhile
  does nothing (it would race the navigation).
- **Every seam that ends a passing session leaves**:

  | Ending | Seam | Leave |
  | --- | --- | --- |
  | « Se déconnecter » (navbar, dashboard, PIN gate, maintenance gate) | `endSessionByChoice` -> `endVisitorSessionImpl` | `leaveSignedOut` (already the chosen sign-out's) |
  | a refresh answered 401: the sign-out in another tab, a replay, the deadline, the browser closed then reopened, the device removed from the phone | `handleSessionExpired` -> `settleSessionEndByRevocationImpl` -> `endVisitorSessionImpl` | `leaveAfterPassingEnding`, before any `goto('/login')` |
  | a `device_revoked` frame on the passing tab | `answerDeviceRevokedFrame` -> `onSessionExpired` | the same seam |
  | the gate's removed-device state (`passing-device-fixed`, `device-retiring`, a PIN route refused) | `resetRefusedDeviceImpl` / `settlePinSessionRefusal` -> `applyPinFailure` | `leaveAfterPassingEnding` at once: a passing computer does not wait for a tap, a closed tab would leave MiConnect signed in |

  `leaveAfterPassingEnding` answers `false` when no passing ending ran in the page, and the seam goes
  its usual way (`/login`, the gate's notice). A new sign-in voids anything held.
- **The ending met only at the next opening** (the browser closed, the deadline passed meanwhile) is
  the same row of the table: the token lives in the store exactly as long as the account's copy does,
  and the ending that erases the copy is the one that takes it. If the browser dropped MiConnect's
  cookie on close (a browser-session cookie, read absent after `Browser.close`), end-session ends
  nothing and comes back to `/login`; if it restored the cookie, end-session ends it. The client
  cannot see the cookie (another origin), so it always asks - deterministic, never inferred.
- **Rejected:** `prompt=login` on the next sign-in (it would need a mark surviving the very wipe that
  erases everything, and it protects only the next sign-in made through Canari, not MiConnect's own
  pages); bounding MiConnect's session (an IdP setting for every application, not this feature's).

**Not covered, stated:** an ending with no network (`planMiconnectSignOut` answers `local-only
offline` and says so at warn: nothing reaches MiConnect; closing the browser drops its cookie). The
**durable-browser refusals** (the callback, the refresh, `device-held-durably`) end no MiConnect
session, on purpose: by decision item 6 the browser is the person's, it keeps that very account, and
the refusal's own page (`auth_visitor_refused_durable`) would be lost to the navigation, since the
provider accepts `/login` alone as a return address (`matching_mode: strict`).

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
  gap is planned: [a passing computer keeps no readable metadata after a close](backlog.d/p2-a-passing-computer-keeps-no-readable-metadata-after-a-close.md).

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
  7-day window back, and an ending it handles queues no retirement - the device is then the ordinary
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
  `revokedDeviceReset.test.ts` (a passing session's refusal runs the ONE reset; two
  accounts on one browser - the owner's keeps everything, including when a `device_revoked` frame or the
  owner's removal of the passing device starts the reset; a second passing sign-out still ends the
  session; an ordinary one keeps its stores; another account's mark erases nothing; the three binding
  refusals - `device-retiring` and `passing-device-fixed` reset the device with a sentence saying why,
  `device-held-durably` ends the passing session and erases nothing; and, on a browser keeping no
  other account and a wipe that empties the store as production's does, the end-session request
  carries the id_token taken before the wipe for the chosen sign-out, the refresh refusal, the
  `device_revoked` frame and the gate's binding refusal, while an ordinary revoked device and
  `device-held-durably` leave nothing), `auth.miconnectSignOut.test.ts` (the expiry seam asks
  `leaveAfterPassingEnding` before `/login`, the gate's removed-device state leaves at once),
  `signOutCause.callSites.test.ts` (the `visitor-ended` label, `refuseDurablyHeldBindingImpl`'s
  included, native mapping included).
