# The single-use socket ticket (2026-12-26)

A WebSocket upgrade carries no `Authorization` header, so a client that cannot keep the `canari_ws_token`
cookie (every native socket, and a web tab behind a proxy that drops it) used to put the account's ACCESS
token in the URL (`?token=`). A URL is read by proxies and logs; the access token in it opens every route.
The ticket replaces it: a credential that opens ONE upgrade and nothing else.

## The shape

1. **Mint**: `POST /api/auth/socket-ticket` with `{ deviceId }`, authenticated like every session route
   (`requireAccessToken`: a live session, a suspended account refused). Answers `{ ticket, expiresIn }`,
   `expiresIn` = 30 s. Throttled per account. `deviceId` must be what the gateway accepts (`[A-Za-z0-9_-]`,
   1 to 256), or 400.
2. **The ticket** is a JWT of the SAME issuer key as an access token (`signAccessJwt`: the ES256 rollout is
   untouched), claims `sub`, `type: "ws_ticket"`, `jti`, `dev` (the device), `sock: "ws"`, `exp` = 30 s.
   `type` is not `access`, so `isAccessTokenType` (an allowlist, read by core-service, media-service,
   chat-gateway and call-service) refuses it wherever an access token is read: a ticket lifted from a URL
   opens this upgrade and nothing else. The claim is `sock`, never `aud`: a JWT library given an `aud`
   demands an expected one of every verifier.
3. **Redeem**: `/api/ws?device_id=...&ticket=...` (no `token`). The chat gateway (`socket_ticket.rs`)
   verifies it, checks `type`, that it has not passed `exp` (NO 60 s leeway: that is an access token's),
   `sock == "ws"` and `dev == device_id`, and only then spends it: `SET canari:ws-ticket:<jti> 1 NX EX 180`
   on the gateway's Redis. `nil` means already spent, so a replay is refused; an unreachable Redis refuses
   the upgrade with a 503 (single use cannot be proven, so it fails closed). A wrong-device attempt is
   refused BEFORE the spend, so a thief cannot burn the owner's ticket.
4. **Suspension**: nginx's `auth_request` reads `ticket` as it reads `token`
   (`socketCredentialsOf`), and `answerSuspendedSocket` accepts a `ws_ticket` for that refusal.

## What the expiry means

**Single use comes from durable state (the Redis key), never from a clock.** The 30 s expiry is only a
CEILING on how long an unused ticket may wait. If a clock is wrong, a ticket lives longer or dies earlier;
it is never usable twice, because the ledger entry (180 s) outlives the ticket's life plus the verifier's
60 s leeway. The cost of a wrong ceiling is one 401 and a new mint, never a replay.

## The client (`frontend/src/lib/mls-client/socketTicket.ts`)

The caller that fetches the access token (`initializeConnection`, and the reopen a device-identity
rotation asks for) mints right after, pairs the ticket with the device it was minted for, and hands it to
`connect`. The open sends the ticket INSTEAD of the token when it still fits the device (a rotation between
the mint and the open drops it, with a warning). **The query token is the primary path until the version
floor covers tickets**: a mint that fails (a status, a transport error, a body with no ticket) logs one
WARN and the open uses `?token=` exactly as before. Never a sign-out: a mint failure is not an answer about
the account.

## Never logged

The ticket is a secret. The gateway's refusals print reasons and device ids, never the ticket or its claims
(`no_log_line_can_carry_a_ticket` scans the source); core-service logs user and device only; the client
masks it (`ticket=***`) and the access log already drops the whole `/api/ws` query
([logging](../infrastructure/logging.md#the-error-log-of-a-websocket-location)).

## What is not built yet

The mail relay (`/api/mail/relay`) and the call socket (`/api/call`) still take `?token=`; the same ticket
(with `sock: "mail"` / `"call"`) is the follow-up, [backlog](../backlog.d/auth-refresh-sign-out-and-sessions.md).
The gateway REFUSING the query path waits on `minClientVersion`:
[legacy-compatibility](../legacy-compatibility.md#the-websocket-query-token-2026-12-26-refused-once-the-floor-covers-tickets).
The phone measurement (a ticket round trip on a weak link) is owed; its outcome decides nothing but whether
`Sec-WebSocket-Protocol` is ever worth building.

See also [chat-gateway](chat-gateway.md), [core-service](core-service.md), [sessions](../sessions.md).
