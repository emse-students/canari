## P1 - a native client that lost the answer of its last rotation is signed out as a replay, hours later (production, 2026-12-02)

target: 1.8.6

**Measured (production `1.8.4`, 48 h of `core-service` to 2026-12-02 19:30 UTC, read-only).** Nine
`Refresh token replay detected sid=... presented=previous rotatedAgo=<s> - session revoked`, every
one `previous`, none `older`: `rotatedAgo` 728, 1145, 4020, 9073, 11424, 11871, 14652, 52710 and
237006 s. Seven sessions belonged to native devices (`PUSH_SESSION_END ... cause=replay` names the
device): six iPhones (five on `1.8.3`, one on `1.7.3`) and one Android phone (`1.8.3`); two to web
devices. That is five of the ~128 iPhones on `1.8.3` that hold a push registration, signed out in two
days. Several of the accounts sign in again within minutes (`[AUTH] sign-in` after the refusal).

**What `previous` with a large `rotatedAgo` means** ([sessions](../sessions.md#rotation-replay-and-the-race)):
the copy the device presents is exactly ONE generation behind, so it never stored the answer of its
last rotation - the server rotated, the response did not reach the awaited store write
(`writeNativeRefreshToken`), and the device kept the token it had sent. The 60 s grace
(`ROTATION_GRACE_SECONDS`, `isPreviousTokenInGrace` in
`apps/core-service/src/auth/auth-sessions.service.ts`) is a CLOCK: a client whose answer was lost and
that comes back after 60 s is revoked as if it were a stolen copy. On a phone the gap is the app's
suspension - iOS freezes the process with the request in flight, the connection dies, and the next
refresh runs when the user next opens the app, hours later. `sessions.md` predicted this line in
2026-10 and named the fix; it is now seen.

**The fix named then: end the grace on proof of receipt, not on a clock.** The previous `jti` stays
answerable (with the CURRENT token, rotating nothing - the grace path as it is) until the current one
has been PRESENTED once, which is the only proof the client received it; from that presentation on, the
previous one is a replay as today. A durable fact, no timer: the row already holds `tokenId`,
`previousTokenId` and `rotatedAt`, so this is one column (the current token presented, or when) or a
rule on `lastUsedAt` - decided in the design. `older` stays a replay unconditionally.

**What it costs, to be weighed in an Opus security review before it is built:** a copy of the
previous token stolen inside the gap is honoured until the legitimate client next refreshes (instead of
for 60 s), and it is handed the current token. Inside the gap the two holders are
indistinguishable - as they already are inside today's 60 s. The review must say whether that is acceptable
against signing out about 4 % of the iPhones on `1.8.3` (5 of 128) in two days, and whether binding the grace to
the device (`deviceId` on the row) narrows it.

**Not this entry:** the web browser's lost cookie commit
([KILL-2](p2-an-unclean-kill-of-a-browser-inside-30-s-of-a-rotation-signs-the-user-out.md)), whose
candidate fix ("no rotation inside the window") does not cover a gap of hours. The two web replays
above belong there.

**Proven by** a server spec (a `previous` presented after 60 s, the current never presented: answered
with the current token, session kept; the current presented once, then the `previous`: revoked) and
one production reading after the stable: `grep -c 'presented=previous'` over two days, against the nine
above.
