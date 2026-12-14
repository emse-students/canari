# The session idle lifetime goes from 7 days to one month (2026-12-14)

**Owner, 2026-12-14:** *"On peut passer à un mois pour l'expiration de session ?"* - the lead said yes.

## What changed

`SESSION_TTL_SECONDS` (core-service, `auth-sessions.service.ts`) is 30 days instead of 7. Everything
that depends on it derives from it: the refresh JWT `exp`, the refresh cookie `Max-Age`, a row's
`expiresAt` (moved by every rotation), the hourly sweep, the retention of ended-session records
(`endedAt + TTL + skew`), the previous-token acceptance bound. The passing-computer (visitor) session
keeps its absolute 12 h. No client keeps a copy of the number: the cookie carries it, the iOS
`X-Canari-Refresh` store holds the token and lets the server judge it.

## Existing sessions need no migration

A session open today has `expiresAt` at most 7 days out and a refresh token whose `exp` is the same.
Neither is rewritten at deploy. The next rotation stamps `expiresAt = now + 30 days` and signs a token
with the 30-day `exp`, so a session that is used at least once in its remaining week moves to the new
window by itself. A session already idle past its old deadline stays expired, as before. No data is
written by the deploy.

## The trade-off, stated honestly

A stolen refresh token that nobody uses (the owner's own device included) is worth up to 30 days
instead of 7: the same applies to the previous-token acceptance bound, which is the session's
`expiresAt` ([sessions](../../sessions.md)). Fork detection, one-use rotation and revocation (logout,
the session panel, device revocation) are unchanged, and a used session was never at risk from an
idle window. Related costs: `auth_sessions."lastIp"` and `"userAgent"` live up to 30 days + 1 hour
(was 7), and the nightly backup holding them adds that to its own retention
([logging](../../infrastructure/logging.md)); a deactivation at MiConnect now takes up to 30 days to
stop an idle Canari session; an idle-expired session's push registration is dropped after 30 days. The
register of processing (C2) and the privacy policy say 30 days.

## Charter

Principle 2 ("L'essentiel ne se perd pas", [principes](../../../principes.md#2-lessentiel-ne-se-perd-pas))
is served: a member away for two weeks is not signed out. Principle 1 (messages are yours) is the one
the longer window weighs on, which is why revocation paths and fork detection stay as they were.

## Two more costs

- **A stolen Android restore key** kept in the Google backup is bound to its session, so it is now usable for up to 30 idle days instead of 7.
- **Rollback.** Rolling back to the 7-day code leaves tokens and rows already issued with 30-day deadlines, and the old sweep would drop `device_revoked_sessions` records 7 days after the session ended, so a refresh of a device-revoked session inside that gap would get "no such session" instead of `DEVICE_REVOKED_BY_OWNER`. Accepted: the plain 401 is what an older client always read.
