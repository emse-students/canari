# Account suspension, in Canari only: the design, and what is still open (2026-12-17)

**Status: BUILT 2026-12-22, see [account-suspension](../../services/account-suspension.md) (what was built, the inventory its gate asserts, and two corrections: an already-open WebSocket is closed by the client, not by a push; and a suspension is typed at one client seam so no 403 reader takes it for a membership verdict).** Written as a design on 2026-12-17: The 2026-11-19 decision ([decisions](../owner-decisions-of-2026-11-19.md))
fixes the policy: a suspension, stronger than the mute, in Canari only (MiConnect and the sites untouched), by
the platform admin alone (never a BDE, [moderation-authority](../../moderation-authority.md#sanctions)),
reversible and journaled. The backlog entry listed five things "to build" and left two open (what the person
sees, whether conversations show anything). Both are settled below with the recommended option, but the
**enforcement inventory is not verified against every route**, and an enforcement that misses one door is worse
than none; so this slice is not built in the same pull request as the people page.

## Settled here (reversible, recommended options)

1. **One choke point, not a check per screen.** Every authenticated request already passes `GET /api/auth/verify`
   (nginx `auth_request`, which also checks the session's liveness and hands `X-Session-Id` on). A suspension is a
   column on `users` (`suspendedAt`, additive nullable; migration number to be given by the lead) read by:
   `verify` (answers 403 with the code `ACCOUNT_SUSPENDED`), the refresh route, the WebSocket token mint
   (`canari_ws_token`) and the chat-gateway connection check. A WebSocket already open is closed by the same
   push that ends sessions on an admin removal (`session-push-end`).
2. **Sessions end on suspension**, like on the removal of the admin flag; a lift does not restore them: the person
   signs in again.
3. **What the person sees**: a status code is an ANSWER, so the client branches on the code (never on a message),
   draws one Paraglide screen on sign-in and on any request ("Ton compte est suspendu", the date, and how to reach
   the administrators), and a suspended session is NOT logged out by a transport failure (only 401/403 logs out,
   and `ACCOUNT_SUSPENDED` is a 403 that keeps the stored identity, so the lift needs no re-enrolment).
4. **The devices' encrypted state is kept, never wiped** (charter principle 2, the essential is never lost): the
   MLS state, the keys and the local history stay on the device; nothing in the suspension touches them.
5. **Conversations show nothing to the others** (charter principle 1): no "suspended" marker, no system message.
   Their messages still reach a suspended device when the account is lifted (the server keeps the ciphertexts as
   it always does); while suspended the account neither sends nor receives live.
6. **Journal**: `account_suspensions` (actor, target, `suspended` / `lifted`, a REQUIRED reason shown to the
   person, the time), written in the same transaction as the column, like `admin_flag_changes` (register C38 is
   the model); GDPR register row and the privacy policy's moderation section updated in the same pull request.
7. **UI**: the person page's Moderation tab gains "Suspendre le compte" (a confirmation naming the consequence,
   buttons labelled by outcome) and "Fermer les sessions" (the S8 end-sessions action, no sessions tab).

## GDPR rights during a suspension

Decided 2026-12-22 (charter principle 1, *tes messages sont a toi*: what is yours stays reachable). A suspension
refuses the sign-in and ends every session, so a suspended person holds no credential that could reach
`DELETE /api/users/me`; exempting that route at verify would be dead code. The rights (access, portability, erasure)
are answered by hand within 30 days ([data-subject-requests](../../compliance/data-subject-requests.md)), the admin
performing the same erasure fan-out, and nothing in a suspension delays them. A self-service export does not exist
(owner, 2026-10-16). If a self-service path for suspended people is ever wanted, it needs a narrow credential, which
is a new design, not an exemption.

## Still to do before it is built

- **The inventory of every authenticated route**, with a spec that walks the controllers of the five services and
  fails on a route that reaches a handler without the verify path, so "every route refuses a suspended account"
  is asserted and not believed (the pattern of `request-body-leaves.baseline.json`).
- chat-delivery and media-service: confirm each takes the identity from `verify` only (no cached identity that
  outlives a suspension), and the call-service token.
- The migration number and its replay line, from the lead.
