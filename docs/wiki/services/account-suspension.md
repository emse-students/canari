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
| the WebSocket upgrades (`/api/ws`, `/api/call`, `/api/mail/relay`) | the same verify, reading the socket credential (`auth/socket-credential.ts`: the `canari_ws_token` cookie or `?token=` of `X-Original-URI`) | 403 at the upgrade | nothing is upgraded |
| the refresh | `POST /api/auth/refresh` | 403 `{ code, suspendedAt, reason }` | the rotation: the session is not touched, no cookie is cleared |
| the sign-in and the restore | `issueSession` (shared); the restore asks first, before it consumes the key | 403 `{ code, suspendedAt, reason }` | any session row exists |
| the session routes | `requireAccessToken` | 403 | the session's liveness |

**Verify asks the suspension before the session**, because a suspension ends the sessions: the other order would
answer the ended session's anonymous 401, which logs the client out, instead of the 403 that keeps its identity.
The refusal costs one primary-key read of two columns per request; it is said at `warn` once per account and
process (a client sends several requests before it settles on its screen), then at `debug`.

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

**What an already-open WebSocket does** (the design said it would be closed by the push that ends sessions; no such
close exists in the gateway, so this page states what is true): the client closes its own socket on its first
refusal; a modified client that kept one would still receive ciphertexts addressed to it - which the server keeps
for the account anyway and hands over at a lift - and could send nothing (every request is a 403) and reconnect
nowhere (the upgrade is refused). The gateway holds no database and no suspension fact of its own, and a mirror in
Redis would be a second truth to reconcile.

## Who may, and what is refused

Global admins only: `POST /api/users/:id/suspension` `{ reason }` (a REQUIRED reason, at most 500 characters, shown to
the person), `DELETE /api/users/:id/suspension`, `GET /api/users/admin/people/:id/suspension`. Never one's own account
(403 `SUSPENSION_SELF`), never a platform admin's (403 `SUSPENSION_OF_ADMIN`, decided under the row lock: the flag is
removed first, which is itself journaled). `POST /api/users/:id/sessions/end` is the S8 end-sessions action (the person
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
