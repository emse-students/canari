# Account suspension, in Canari only (built 2026-12-22)

**Owner, 2026-11-19** ([decisions](../decisions/owner-decisions-of-2026-11-19.md), item 30): a platform admin
may SUSPEND an account - stronger than the mute, in Canari only (MiConnect and the sibling sites are
untouched), by the platform admin alone (never a BDE, [moderation-authority](../moderation-authority.md#sanctions)),
reversible and journaled. The design is [the 2026-12-17 page](../decisions/2026-12-17/account-suspension-design.md);
this page is what was built and how it is kept honest.

**The charter, cited** ([principes](../../principes.md)): principle 1 (*tes messages sont a toi*) - the others in a
conversation are shown nothing (no marker, no system message), and nothing of a message, a key or a device is
read or changed; principle 2 (*l'essentiel n'est jamais perdu*) - the person's devices keep their encrypted
state, so a lift needs no re-enrolment, and a message sent meanwhile waits on the server as it always does;
principle 3 (*ton attention n'est pas a vendre*) - the admin acts on ONE named account for a reason the person
reads, and nothing here measures or ranks anybody; principle 5 (*la communaute*) - visibility rather than walls:
every act is journaled.

## The one fact, and who reads it

`users."suspendedAt"` (NULL: live) and `users."suspensionReason"` (the text the person is shown), migration
`051_account_suspension.sql` (additive, not held). The journal is `account_suspensions` (actor, target,
`suspended` or `lifted`, the reason, the time), written in the SAME transaction as the column and under a row
lock (`AccountSuspensionService`, `users/account-suspension.service.ts`), so a row exists exactly when the column
changed and two admins acting at once write one row. A retry on the state already reached writes nothing.

| Door | Where | Answer | Before |
| --- | --- | --- | --- |
| every authenticated route | `GET /api/auth/verify` (nginx `auth_request`) | 403; nginx writes the body `{ code: 'ACCOUNT_SUSPENDED' }` (`error_page 403 @api_error_403`) | the session's liveness |
| the WebSocket upgrades (`/api/ws`, `/api/call`, `/api/mail/relay`) | the same verify, reading the socket credential on EVERY request, whatever `Authorization` it carries (`auth/socket-credential.ts`: the `canari_ws_token` cookie, then the `token` query after the first `?` of `X-Original-URI`) | 403 at the upgrade | nothing is upgraded |
| the refresh | `POST /api/auth/refresh` | 403 `{ code, suspendedAt, reason }` | the rotation: the session is not touched, no cookie is cleared |
| the sign-in and the restore | `issueSession` (shared); the restore asks first, before it consumes the key | 403 `{ code, suspendedAt, reason }` | any session row exists |
| the session routes | `requireAccessToken` | 403 | the session's liveness |

**Verify asks the suspension before the session**, because a suspension ends the sessions: the other order would
answer the ended session's anonymous 401, which logs the client out, instead of the 403 that keeps its identity.
The refusal costs one primary-key read of two columns per request; it is said at `warn` once per account and
process (a client sends several requests before it settles on its screen), then at `debug`; the memory is keyed by the
suspension's own date, so a lift followed by a new suspension is said again.

**A 403 made by nginx is the suspension and nothing else** on the API server (`auth_request` is the only thing there
that makes one; the two GET-only public live locations carry their own `error_page 403`). A 403 a service answers
passes through untouched.

## What the person sees

A status code is an ANSWER: the client branches on `code === 'ACCOUNT_SUSPENDED'`, never on a message. It draws one
non-dismissible Paraglide screen (the date, the reason, one button to sign out), keeps the stored identity, and is
NOT logged out by it. Every sign-in and refresh that follows answers the same 403 with the date and the reason (the
edge body of an ordinary request carries neither; the client fetches them by one single-flight refresh). After a
lift the next refresh meets the ordinary 401 of an ended session and the person signs in again: **a lift does not
restore the sessions the suspension ended**.

## What it does to the sessions and the devices

A suspension ENDS EVERY SESSION of the person after the column and the journal row are committed
(`AuthSessionsService.revokeOthers`, the outbox that also ends their push registrations). The refusals read the
column, not the sessions, so a failure between the two steps still leaves the account refused, and asking again
finishes it. **Nothing of the devices is touched**: no MLS state, no key, no local history is deleted.

**The socket credential is read whatever the path looks like.** nginx matches its `location`s on the NORMALISED URI,
while `X-Original-URI` carries the RAW one: `/api//call`, `/api/%63all` and `/api/./call` all reach `location
/api/call`, and none of them starts with `/api/call`. A credential read only on a socket-looking path was a door with a
trivial bypass (found in review of the first version), so verify reads it on every request and never parses the path to decide; the gate refuses a path test in `socket-credential.ts`. **Whatever header the request carries:** the chat gateway and the call service take the identity ONLY from the cookie or
the query, so a junk `Authorization`, or a live bearer of another account, must not hide a suspended account's socket
credential. **Expiry is not checked there**: the socket services accept a token for 60 s past its expiry (their JWT
leeway) while core verifies with none, so the subject is named from a signature-valid token even when expired - refusing an
expired token of a suspended account harms nothing. The price: a
request carrying a verifying access token (the `canari_ws_token` cookie is `Path=/`) costs one primary-key
read. **A database error there fails closed**, logged at `error`: only a credential that VERIFIED reaches the read, so
the refused request is one a signature alone would have admitted, and answering anonymous while the fact that refuses
it is unreadable would let a suspended person through exactly during an outage; the header path fails the same way,
and a client keeps its session on a 5xx (nothing of the person's is lost, principle 2) and reconnects.

**A suspension touches nothing on the client but the screen.** nginx writes the 403 in Nest's envelope (`statusCode`
repeats the status), which the destructive readers of a 403 used to take for the delivery service's own membership
verdict (`NotAGroupMemberError`: a retired conversation, an owed leave dropped, a pin status read as "session over",
a sign-out). It is therefore recognised ONCE, at the lowest seam every request passes (`utils/suspensionRefusal.ts`,
called by `trackedFetch`, the MLS delivery API's own fetch and `pinServerRequest`) and leaves as a typed
`AccountSuspendedError` before any reader sees a 403; `refusalOrigin` reads the body as no verdict as a second line.
The exit classifier keeps an owed exit (`unreachable`: replayed after the lift), the PIN status waits, the reconnect
ladder stops by type. The refresh alone reads the answer itself, for the date and the reason
(`readsSuspension`). Tests feed the exact nginx body to `getGroupMembers`, `fetchGroupInfo`, `fetchCommitsSince`, the
exit call and the PIN status and assert nothing is retired, dropped or signed out.

**A native socket's refused upgrade** reads as a bare 1006, so the chat ladder cannot tell it from an outage. After a
gateway failure that is neither a transport failure nor a known-offline link, the client makes ONE authenticated read
per outage (`utils/suspensionProbe.ts`, re-armed when a socket opens); the request seam notes the suspension and the
ladder stops. The push registration ladder stops by type too (nothing sent, reported or accused).

**The client store is a plain module** (`stores/accountSuspension.ts`), not a rune module: the fetch wrappers note a
suspension from inside the MLS worker too, where a `.svelte.ts` module dies at load (`workers/workerMlsService.test.ts`
pins what the worker may reach). The overlay draws through `stores/accountSuspension.svelte.ts`, a `$state` mirror fed
by `onAccountSuspensionChange`.

**The shared worker** (`SHARED_WORKER_MLS_COMPILED`, false today) would hold the chat socket for every tab, out of reach
of a page's store. Its flag stays off until the suspension crosses the port as a type and notes the page's store:
`mlsHost/sharedWorkerSuspension.test.ts` fails if the flag is flipped before the host names `AccountSuspendedError`.

**What an already-open socket does** (the gateway holds no database and no suspension fact of its own, and a mirror in
Redis would be a second truth to reconcile, so the close is an EVENT, never a poll and never a re-verify per socket):

- The compliant client closes every socket the moment it learns of the suspension (`noteAccountSuspended` runs the
  stoppers registered with `onAccountSuspended`): the chat socket (`pauseSocket`, its timers and watchdogs stopped),
  the call (ended locally, signalling socket closed, no notice sent), and the mail relay socket. Every reconnect
  loop refuses while the suspension stands (`scheduleReconnectImpl`, `attemptReconnectImpl`,
  `resumeConnectionImpl`, the call's `connectSignalling`, the mail transport) and the chat loop stops BY TYPE on
  `AccountSuspendedError` (no log-out, no redirect, no wipe). The client learns of it from its first refused request
  or refresh, and the revocation of its sessions makes that quick: its next token renewal is refused.
- **The server closes the chat socket itself (2026-12-24).** `POST /api/users/:id/suspension` runs three steps: the
  column and journal (one transaction), the end of every session, then `SuspendedSocketsService.announce`, which calls
  chat-delivery-service `POST /api/internal/users/:userId/suspended`; that publishes `{ "userId" }` on the Redis channel
  `chat:account_suspended`. Every chat-gateway subscribes (`subscribers.rs`, `ACCOUNT_SUSPENDED_CHANNEL`) and calls
  `state::close_sockets_of_suspended`: each socket of that account on the process receives an in-band order
  (`CLOSE_ACCOUNT_SUSPENDED`, a string no JSON frame can equal) that its send task answers with a Close frame, code
  `4403`, reason `ACCOUNT_SUSPENDED`, then ends the socket (its `ConnectionGuard` leaves routing and presence as for any
  end). The order is `send().await`, not `try_send`, so a slow reader's full channel still gets it. A client that
  receives the 4403 takes it as the answer (below), so the seat of the 2026-12-22 reading learns of the suspension without a
  request of its own (to read on dev).
- **The failure rule (a suspension never answers an error after it committed).** `POST /api/users/:id/suspension` answers
  200 with `socketsClosed`: `false` only when core-service could not tell chat-delivery (ERROR in its log). The person
  page then shows an error toast and the suspended person's block offers "Fermer ses connexions ouvertes", which calls
  `POST /api/users/:id/sockets/close`: global admin only, 409 for an account that is not suspended, idempotent, and it
  writes NOTHING (no second journal row, no second end of sessions, the suspension untouched); the 409 carries the typed
  code `ACCOUNT_NOT_SUSPENDED` (Paraglide `refusal_account_not_suspended`); a failure of that explicit retry is the 503. `receivers: 0` (no gateway subscribed) is a WARN, not a refusal.
- **What covers what.** (1) Every gateway that is subscribed when the event is published closes the account's sockets at once.
  (2) A gateway that was alive but cut off from Redis misses the event while PUBLISH still counts the other gateways and the
  admin sees success: so each time a gateway (re)subscribes to `chat:account_suspended` it asks core-service
  (`POST /api/internal/users/suspended-among`, internal secret, `users."suspendedAt"` is the durable fact) which of the
  accounts it holds sockets for are suspended and closes those with 4403 (`suspended.rs`, `close_suspended_held`).
  Subscribe comes first and the question after, so a suspension falls on one side or the other, never between. Event-driven,
  no clock. (3) A gateway restarted after a missed event holds no socket of the account (they died with it and each upgrade
  is refused). (4) A catch-up question that FAILED (core-service
  down) sets a `pending` flag (ERROR in the gateway log); the next socket admission or the next pub/sub message claims the
  flag and asks once more, and a retry that fails arms the next one (`suspended.rs`, `CatchUp`; no timer). What is NOT
  covered: a gateway that sees no admission and no message at all after a failed question (the admin's "close their open
  connections" is the manual answer), and the two sockets below. The gateway needs `CORE_SERVICE_URL` and
  `INTERNAL_SECRET` (both compose files and both estates carry them); like `DELIVERY_SERVICE_URL` and `INTERNAL_SECRET` for
  presence, a missing one is accused at ERROR at BOOT and the gateway keeps serving messages (the relay's config, by contrast,
  stops the gateway because an open relay is a door; a missing catch-up is a hole of one rare case).
- **A lift followed at once by a re-login can race a late event**: an event delayed past the lift (Redis delivers in
  milliseconds, so the window is that long) would close the person's fresh socket with 4403, and the client would note a
  suspension that no longer holds; the note is cleared by the next sign-in or sign-out (`auth.ts`, `clearAccountSuspension`),
  and the person's ordinary requests are not refused meanwhile. Accepted and named: it costs one extra sign-in, never data.
- **What is NOT closed.** The call service's signalling socket and the mail relay socket (`/api/mail/relay`) are not in the
  chat gateway's `connected_users` map and are not reached by this event; both are authenticated at the upgrade only, so a
  hostile client that kept either keeps that one connection until it drops ([backlog](../backlog.d/suspended-account-call-and-mail-sockets.md)).
- **The client** takes close code 4403 as the answer (`WebMlsService` `onclose` -> `noteSuspensionFromCloseCode`): the
  suspension path runs at once and no reconnect is dialled to be refused with a 403 (web service only; the native service
  reaches the same state through the refused reconnect and the probe).
- Tests: `chat-gateway` `handlers.rs` (`a_suspended_account_socket_is_closed_with_its_code_and_a_neighbour_is_not` and
  `a_resubscribing_gateway_closes_the_socket_of_an_account_suspended_while_it_was_cut_off`, real sockets and a stub core; the
  mutations that drop the send-task arm or the catch-up close fail them), `suspended.rs`, `PersonModerationTab.suspension`,
  `WebMlsService.suspensionClose`, `subscribers.rs` (`suspended_user_of`),
  chat-delivery `internal.controller.suspension.spec.ts`, core `suspended-sockets.service.spec.ts` and the order and
  retry cases of `account-suspension.controller.spec.ts`.

## Who may, and what is refused

Global admins only: `POST /api/users/:id/suspension` `{ reason }` (a REQUIRED reason, at most 500 characters, shown to
the person), `DELETE /api/users/:id/suspension`, `GET /api/users/admin/people/:id/suspension`, `POST /api/users/:id/sockets/close` (the socket-close event again, for a suspended account only). Never one's own account
(403 `SUSPENSION_SELF`), never a platform admin's (403 `SUSPENSION_OF_ADMIN`, decided under the row lock: the flag is
removed first, which is itself journaled); the sessions of another platform admin are not ended from the panel either
(403 `SESSIONS_END_OF_ADMIN`), and a suspended account is not made an admin (403 `ADMIN_OF_SUSPENDED`, read under the same
row lock) - the two states never meet. `POST /api/users/:id/sessions/end` is the S8 end-sessions action (the person
signs in again; an admin's own call keeps the calling session). The person page's Moderation tab carries the three
buttons, each asking first with a confirmation that names the consequence and buttons labelled by outcome.

## The inventory, asserted rather than believed

`.github/scripts/tests/suspension-coverage.test.mjs` (`make test-ci-scripts`) parses the nginx file and fails on:

1. an nginx location proxying to a service with no `auth_request` that is not declared in `OUTSIDE_VERIFY` with its
   reason (public showcase, a signed capability, a machine caller with its own key, or `/api/auth`, whose doors
   core-service guards itself); a stale declaration fails too;
2. the order inside `check` and `requireAccessToken` (suspension before the session), `refreshToken` (before the
   rotation), `issueSession` (before the session is created) and `restoreAssertion` (before the key is consumed);
3. a missing `error_page 403 @api_error_403` carrying the code, or an `auth_request` location with an `error_page` of its
   own (which drops the inherited one);
4. a new reader of the platform's JWT (a `jsonwebtoken` import in any service) not declared in `TOKEN_READERS` with the
   door it sits behind. **Checked 2026-12-22**: chat-delivery takes the identity from the `auth_request` headers only
   (`HeaderAuthGuard`) and its room tokens (five minutes) are minted on a route behind verify; media-service verifies
   the Bearer itself but only on `/api/media`, an `auth_request` location (verify has refused a suspended account
   before the request arrives), and social-service reads guest tokens only; the call socket is upgraded through the
   `/api/call` location, so a suspended account never reaches the room-token join.

`auth-request-coverage.test.mjs` keeps asserting that a route behind `auth_request` carries its own authorization.
Unit specs: `auth.controller.suspension.spec.ts` (every door, and the order), `socket-credential.spec.ts`,
`account-suspension.service.spec.ts`, `account-suspension.controller.spec.ts`; the client half in
`frontend/src/lib/stores/auth.suspension.test.ts` and the admin specs beside the Moderation tab.

## GDPR rights during a suspension

A suspended person has no session: the suspension ends them and the sign-in is refused, so no self-service route can
be reached, whatever its guard. An exemption in code would be dead. The rights are served by the by-hand procedure of
[data-subject-requests](../compliance/data-subject-requests.md) (access, portability and erasure by e-mail, 30 days:
the owner's decision of 2026-10-16, and the admin performs the same erasure fan-out as `DELETE /api/users/me`), which a
suspension never touches. Decision and reasoning: [design page](../decisions/2026-12-17/account-suspension-design.md#gdpr-rights-during-a-suspension).

## Read on dev (2026-12-22, `1.12.2-alpha.4`)

Two web seats on dev, a platform admin and a test account. The admin suspends the account from the person page (Moderation tab, a reason, one confirmation); the other seat, already open, kept its page and drew nothing until its next request - a reload then showed the one non-dismissible screen (the date, the reason, "Me deconnecter"), with the stored identity kept. The admin page then read "Ce compte est suspendu", and "Lever la suspension" (one confirmation) cleared it; the suspended seat's next load met the login page (a lift does not restore the sessions the suspension ended), and the ordinary password sign-in worked again, the PIN gate passing without a reset. The seat that is already open is the case the server-side socket close below now covers (built 2026-12-24, not yet read on dev). Screenshots stay on the lead's machine.

## Data and erasure

Register row C44 ([register](../compliance/register-of-processing.md)); the privacy policy's moderation section names it. The
account's erasure deletes `account_suspensions` rows about the person and blanks `actorId` where the erased account
was the admin (`CORE_ERASURE_STATEMENTS`).

## The observatory's two remaining pieces (same pull request)

- **Active in the last 30 days**, `GET /api/admin/usage` -> `active30d { from, to, people }`: ONE `PFCOUNT` over the
  30 daily `usage:people:{day}` sets (today and the 29 Paris days before). A HyperLogLog union counts a person once
  however many days they came, and the daily sets already live 40 days, so **no state was added and no clock
  decides**: the window is a list of days (`readActivePeople`, `usage/usage-read.ts`). See
  [usage-dashboard](../usage-dashboard.md).
- **A tile per service**, `GET /api/users/admin/service-health` (global admin): core-service asks its own database, the
  others answer their liveness route over the Docker network, each probe on its own with a 2.5 s bound; a failed probe
  is a measured `ok: false`, logged, never an absent tile. `/admin/status` draws them, and says "not measured" when
  the read itself fails.
