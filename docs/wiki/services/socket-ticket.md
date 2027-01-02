# The single-use socket ticket (2026-12-26)

A WebSocket upgrade carries no `Authorization` header, so a client that cannot keep the `canari_ws_token`
cookie (every native socket, and a web tab behind a proxy that drops it) used to put the account's ACCESS
token in the URL (`?token=`). A URL is read by proxies and logs; the access token in it opens every route.
The ticket replaces it: a credential that opens ONE upgrade and nothing else.

## The shape

1. **Mint**: `POST /api/auth/socket-ticket` with `{ deviceId }`, authenticated like every session route
   (`requireAccessToken`: a live session, a suspended account refused). Answers `{ ticket, expiresIn }`,
   `expiresIn` = 30 s. Throttled per account. `deviceId` must be what the gateway accepts (`[A-Za-z0-9_-]`,
   1 to 256), or 400. **What the device binding is, exactly:** the mint accepts ANY well-formed `deviceId` the
   caller names and does not check it against the session's device. The binding therefore only stops a ticket
   being used by ACCIDENT on another socket (another tab, another device); it is not proof of which device
   asked, and a caller holding a live access token could mint a ticket for any id. That is not a loss: the
   same caller can already open a socket under any id with the token itself. The account is the token's, never
   the body's.
2. **The ticket** is a JWT of the SAME issuer key as an access token (`signAccessJwt`: the ES256 rollout is
   untouched), claims `sub`, `type: "ws_ticket"`, `jti`, `dev` (the device), `sock: "ws"`, `exp` = 30 s.
   `type` is not `access`, so `isAccessTokenType` (an allowlist, read by core-service, media-service,
   chat-gateway and call-service) refuses it wherever an access token is read: a ticket lifted from a URL
   opens this upgrade and nothing else. The claim is `sock`, never `aud`: a JWT library given an `aud`
   demands an expected one of every verifier.
3. **Redeem**: `/api/ws?device_id=...&ticket=...` (no `token`). The chat gateway (`socket_ticket.rs`)
   verifies it, checks `type`, that it has not passed `exp` (NO 60 s leeway: that is an access token's),
   `sock == "ws"` and `dev == device_id`, and only then spends it: `SET canari:ws-ticket:<jti> 1 NX EX <exp - now + 180>`
   on the gateway's Redis. `nil` means already spent, so a replay is refused; an unreachable Redis refuses
   the upgrade with a 503 (single use cannot be proven, so it fails closed). A wrong-device attempt is
   refused BEFORE the spend, so a thief cannot burn the owner's ticket.
4. **Suspension**: nginx's `auth_request` reads `ticket` as it reads `token`
   (`socketCredentialsOf`), and `answerSuspendedSocket` accepts a `ws_ticket` for that refusal.

## What the expiry means

**Single use comes from durable state (the Redis key), never from a clock.** The 30 s expiry is only a
CEILING on how long an unused ticket may wait, checked strictly (the verifier's 60 s leeway does not apply to
a ticket). The ledger entry lives the ticket's remaining life ON THE REDEEMER'S CLOCK plus 180 s
(`EX = max(exp - now, 0) + 180`), so the key outlives the ticket whatever the skew with the minter: a clock
behind the minter's sees the ticket valid for longer and the key lives just as much longer. The guarantee,
exactly: a ticket the redeemer still judges unexpired is never redeemed twice while Redis keeps its keys (an
eviction or a flush of the ledger, like an outage, is outside it; the outage fails closed). A clock that
is wrong makes a ticket live a little longer or die earlier. The cost of a wrong ceiling is one 401 and a
new mint, never a replay. The mail relay shares the gateway's `redeem`, so it has the same rule.

## The client (`frontend/src/lib/mls-client/socketTicket.ts`)

The caller that fetches the access token (`initializeConnection`, and the reopen a device-identity
rotation asks for) mints right after, pairs the ticket with the device it was minted for, and hands it to
`connect`. The open sends the ticket INSTEAD of the token when it still fits the device (a rotation between
the mint and the open drops it, with a warning). Every successful mint logs
`[WS|MAIL-RELAY|CALL] socket ticket minted in N ms` into the stored app log (the round trip to read on a
weak link). **The ticket is sent whenever a mint succeeds; a failed mint (a status, a transport error, a
body with no ticket) throws a typed `SocketTicketMintError` (one ERROR) and opens NO socket - since
2026-12-31 every server REFUSES a `?token=` (401, one WARN), so the caller's own reconnect path retries the
mint**; never a sign-out. There is NO retry with the token after the gateway refuses a
ticket: a fall-through would make the ticket a second door and hide a broken mint. Two consequences, accepted:

- **A skewed rollout gives a permanent 401.** A client that mints but meets a gateway that does not know
  `?ticket=` (it would read neither `token` nor cookie and answer 401 "Missing auth token") never connects until
  the gateway is deployed. So the gateway ships BEFORE any client that mints, and the order is a release
  precondition, not a hope.
- **A Redis outage gives a 503 retry loop.** The ledger cannot answer, so the upgrade is refused (fail closed)
  and the client's ordinary reconnection backoff retries, minting a fresh ticket each time (30 per minute per
  account at most; the mint then answers 429 and the open falls back to the token for that attempt).

**The web build mints too**, although a web tab has the `canari_ws_token` cookie: the web opener also puts the
token in the URL as the fallback for a proxy or ITP that drops the cookie, and that URL token is exactly what
the ticket removes. The extra round trip is the price of one URL with no account credential in it.

## The measured number

The gateway counts every member upgrade by credential kind, anonymously: one Redis counter per kind and UTC day,
`canari:ws-credential:<ticket|cookie>:<YYYY-MM-DD>` (INCR, kept 40 days; a failed count logs a WARN
and never blocks the socket). The `query_token` kind is gone: the refusal of 2026-12-31
([legacy-compatibility](../legacy-compatibility.md#the-sweep-of-2026-12-29-nothing-written-for-an-app-older-than-1124-stays-owner-2026-12-29))
was taken on the floor alone, by the owner's standing order, without waiting for that number; old `query_token` keys age out in 40 days.
The client logs one WARN per mint that failed, and the gateway logs a refused ticket, so each fallback leaves a
line on both sides.

## The `?token=` refusal (2026-12-31)

`choose_credential` of the gateway (`/api/ws`, `/api/mail/relay`) and of call-service (`/api/call`) takes a ticket, then the
cookie, and nothing else: a `?token=` alone is no credential, so the upgrade answers 401 and logs one WARN. **One exception,
on `/api/ws` only: a CanaQuiz GUEST pass** (receive-only, a derived key, no account; a guest has no cookie and no ticket
mint) still opens from `?token=`; an account's access token there is refused like the others. A guest pass counts under its own
credential kind (`guest_query`). `socketCredentialsOf` (core-service) no longer reads `token`, since no socket would honour it.
`/api/ws` keeps its `crit` `error_log` because of that pass; `/api/mail/relay` and `/api/call` carry a 30 s single-use ticket only
and run at the server default (the calendar feed and the auth subrequest keep `crit`). The client no longer falls back to `?token=` on a failed mint
(`socketTicket.ts`: `SocketTicketMintError`, reasons `status`, `no-ticket`, `transport`, `stale-device`): the chat socket, the
mail relay and the call socket open nothing, and the existing reconnect, mail ladder and call resume retry the mint. A ticket
minted for a device a rotation has since replaced is the same typed failure.

## Never logged

The ticket is a secret. The gateway's refusals print reasons and device ids, never the ticket or its claims
(`no_log_line_can_carry_a_ticket` scans the source); core-service logs user and device only; the client
masks it (`ticket=***`) and the access log drops the whole query of `/api/ws` and of `/api/mail/relay` (the relay since 2026-12-27: a refused
upgrade is logged by nginx before the gateway ever redeems)
([logging](../infrastructure/logging.md#the-error-log-of-a-websocket-location)).

## The mail relay takes it too (2026-12-27)

`/api/mail/relay` reads `?ticket=` FIRST and ALONE, as `/api/ws` does (`choose_credential`, the one chooser of both
routes), and redeems it through the same `redeem` against `sock: "mail"`. That socket has no device id, so the mint is
`POST /api/auth/socket-ticket {"sock": "mail"}` and the ticket carries NO `dev`: it is bound to the account and to the
relay, and a mail ticket opens no chat socket (wrong audience, refused BEFORE the spend, so it is not burnt), nor a chat
ticket the relay. No `sock` in the body means `ws`, as before; an unknown `sock` is a 400. The web client
(`platformTransport`, `mintMailRelayTicket`) mints at every open and sends the ticket, the token only when the mint
failed (one WARN); the native mail client talks TLS itself and opens no relay socket. The relay counts ALL its upgrades (ticket, cookie) under its OWN key,
`canari:mail-credential:<kind>:<day>`, so it never inflates the `/api/ws` adoption number below.

## The call socket takes it too (2026-12-27)

`/api/call` (`apps/call-service`) reads `?ticket=` FIRST and ALONE, as the other two routes do
(`choose_credential`, `authenticate_upgrade`), against `sock: "call"`. That socket has no device id, so the mint is
`POST /api/auth/socket-ticket {"sock": "call"}` and the ticket carries NO `dev`: a ticket that names a device, or any
other `sock`, is refused BEFORE the spend, so a chat or mail ticket opens no call socket and is not burnt. call-service has
its own copy of the verifier (`decode_signed`, ported from the gateway) and its own ledger, `SET canari:call-ticket:<jti> 1
NX EX <exp - now + 180>` on `REDIS_URL`; with no Redis a ticket is a 503 (single use cannot be proven), as a down ledger is. **Redis is now a hard dependency of the call socket too**: an outage gives a 503 to every client that minted, as for `/api/ws`. Upgrades are
counted under `canari:call-credential:<ticket|query_token|cookie>:<YYYY-MM-DD>` (its own family, so it never inflates
`/api/ws`). The client (`callSocketQuery`, `mintCallSocketTicket`) mints at every open and resume of the signalling
socket and sends the ticket, the query token only when the mint failed (one WARN). nginx drops the whole query of
`/api/call` from the access log (`/api/calls/...`, the REST routes, keep theirs). **Rollout invariant:** call-service must be at
least as new as core-service. An OLD core refuses `sock: "call"` with a 400 and the client falls back to the token;
only a NEW core with an OLD call-service gives a 401 (it does not read `?ticket=`). A resume attempt has ONE deadline
for the mint, the open and the join (`withinDeadline`): a mint that never answers falls back to the token at the
attempt's own deadline and never extends it. The ES256 wire shape is pinned by
`libs/contracts/call-socket-ticket-es256.json`, read by the core spec and the call-service test.

## What is not built yet

The phone measurement (a ticket
round trip on a weak link) is owed; its outcome decides nothing but whether `Sec-WebSocket-Protocol` is ever worth building.
