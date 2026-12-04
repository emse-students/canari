# The passing-computer sign-in ("ordinateur de passage")

**Decided by the owner on 2026-12-03** ([decisions, item 6](decisions/owner-decisions-of-2026-12-03.md#6-a-web-sign-in-can-be-temporaire-the-passing-computer-ordinateur-de-passage)):
at a web sign-in the person can tick « Ordinateur de passage ». That device reads and writes, but it is
not a durable member of the account's groups: it ends with its session, and the browser keeps nothing
readable of the account. Charter principles 1 and 2 ([principes](../principes.md)).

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
   `visitor: true`. core-service (`AuthController.oidcCallback`) opens the session with
   `auth_sessions.visitor = true` (migration 037), a refresh token carrying `vis: true` and expiring at
   `VISITOR_SESSION_TTL_SECONDS` (12 h idle), a refresh cookie WITHOUT `Max-Age` (a browser-session
   cookie), and answers `visitor: true`. **The client marks the account from that ANSWER**
   (`adoptVisitorAnswer`, `localStorage` `canari.visitor.account`), never from its own box.
3. **PIN gate**: "Rester connecté" is not offered on a passing computer, and the submit records the
   choice as off (`setDeviceKeyPersistence(false)`), so the device-key vault is tab-scoped
   (`sessionStorage`) and no earlier slot of the account survives here.
4. **Unlock** (`loginImpl`): the device is named to its session (`PUT /api/auth/sessions/current/device`)
   AWAITED, before any key package is published - a refusal fails the login. Without the binding the
   session's end could not name a device to retire, and an unnamed published device is the orphan this
   exists to stop. An offline session does the same on promotion (`promoteOfflineSession`).
5. **Every refresh** rotates with the 12-hour window (`rotate(..., visitor)`, read from the signed
   `vis` claim, no extra read on the cold-start path) and re-sets the session cookie.
6. **Every ending of the session** goes through `AuthSessionsService.endSessions`, whose transaction
   writes the `session_push_endings` row with `"retireDevice" = true` when the session was a visitor one
   bound to a device: the sign-out (`logout`), the panel of another device (`revoked-by-owner`), "sign
   out the others", a replay, and **the idle expiry**, which the hourly sweep now ENDS for a visitor
   session (cause `expired`) instead of only dropping it. An ordinary session's expiry still ends
   nothing on chat-delivery ([sessions](sessions.md#a-session-that-ends-takes-its-devices-push-registration-with-it-2026-10-22)).
7. **The outbox** (`SessionPushEndService`) calls, before the push pass, chat-delivery's
   `DELETE /api/internal/mls/devices/users/:userId/:deviceId/visitor-end` - the same sequence as an
   owner's device delete (`banAndPurgeDevice`, `utils/device-ban.ts`): purge the memberships, key
   packages, one-time packages and queued rows (recording the key groups held), ban the id as
   `retired`, signal a live socket. Retried with backoff until 2xx; the final pass (one access-token
   lifetime after the end) repeats it, which also covers a key package a still-valid access token
   could publish after the end - the ban refuses it.
8. **The members' clients** remove the leaf at their next roster pass, as for any revoked device.
9. **The browser keeps nothing**:
   - **A sign-out** from the navbar, the dashboard, the PIN gate or the maintenance gate goes through
     `endSessionByChoice`, which for a passing account runs `endVisitorSessionImpl`: the ONE device
     reset (`wipeRevokedDevice`, cause `visitor`, whose own `clearAuth('visitor-ended')` ends the session
     server-side) and then forgets the mark.
   - **Any other end** - the browser closed (its session cookie is gone), the 12 hours passed, the
     session revoked from the phone - is met by the next refresh, refused with a 401, at a cold start or
     live. `settleSessionEndByRevocationImpl` answers it with the same reset when the refused account is
     marked as a passing one. A transport failure is not an answer and erases nothing.

## What a closed browser leaves, until the next visit

Between a closed browser and the next visit, the account's IndexedDB stores are still on disk. They are
sealed under the device key ([auth, PIN and device key](frontend/modules/auth.md#pin-and-device-key)),
derived from the PIN over a salt the server hands only to a live session of the account, and the only
copy of the derived key was in the tab's `sessionStorage`. So the disk holds ciphertext whose key is not
on it, and the next open of the site in that browser erases it. A browser set to restore its previous
session keeps session cookies alive across a restart: the session then continues as the person left it,
and the server's 12-hour deadline still ends it.

## What it does not cover, stated

- **The identity-split notice's sign-out** keeps the local state on purpose (the state belongs to
  another account than the token's), so a passing mark on that browser is erased at the next session
  end instead.
- **A browser whose site data is never opened again** keeps its sealed stores on disk (above); the
  server side is ended by the deadline regardless.
- **The installed app** never offers the box: it is the person's own device.

## Tests

- core-service: `auth-sessions.service.spec.ts` (window, rotation, every ending carries the flag, the
  sweep ENDS an expired visitor session), `session-push-end.service.spec.ts` (the retirement before the
  push pass, a refused retirement is retried), `session-push-end.integration.spec.ts` (migration 037
  twice, the sweep's outbox row and call, on PostgreSQL), `auth.controller.spec.ts` (callback,
  cookie without `Max-Age`, `vis` claim, refresh window).
- chat-delivery: `internal.controller.visitor-end.spec.ts` (purge, ban `retired`, signal, in order;
  the internal secret).
- frontend: `visitorSession.test.ts` (choice read once, mark from the answer only),
  `revokedDeviceReset.test.ts` (a passing session's refusal runs the ONE reset; an ordinary one keeps
  its stores; another account's mark erases nothing), `signOutCause.callSites.test.ts` (the
  `visitor-ended` label, native mapping included).
