## P1 - Reading owed - A native client that lost the answer of its last rotation is signed out as a replay, hours later (production, 2026-12-02)

target: 1.10.1
reading-bucket: G
reading-when: now
reading-fixtures: read-only core-service log, last 48 h, counts only
reading-procedure: Count "replay detected ... presented=previous" split by protocol=clock/receipt and currentReceivedAgo=never; PASS = zero protocol=clock currentReceivedAgo=never from a 1.8.7+ build. Also count "Refresh answered from the previous token" with rotatedAgo over 60 s, record it in sessions.md. Riders: x-canari-refresh=absent by caller, DELIVERY_ALREADY_RAN counted.

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.7 shipped._

**2026-12-06: the rule now judges EVERY client; the declaration is a label.** Production's first 35 h on
`1.8.7` (read-only): six `presented=previous` replays, every one `protocol=clock
currentReceivedAgo=never` from a native device (`rotatedAgo` 1788 s to 56375 s), none `protocol=receipt`,
no `answered from the previous token` line yet - the lost answer, from builds older than `1.8.7` that the
declaration-gated rule never reached. With the 60 s floor, the receipt rule differs from the clock only
by answering an UNRECEIVED previous token past 60 s, which anyone sending `receipt=1` already gets, so
`isPreviousTokenAnswerable` no longer takes the protocol
([sessions](../sessions.md#one-rule-for-every-client-the-declaration-is-a-label-2026-12-06)). The
false P3 line below is fixed in the same change: each answering arm names itself. **Reading owed after
the stable carrying it (production, read-only):** `grep 'replay detected.*presented=previous'` over two
days - a `protocol=clock currentReceivedAgo=never` line there reopens this entry (it is exactly what
this change answers); `protocol=clock currentReceivedAgo=<s>` lines are old builds whose receipt preceded
their write, fixed only by updating; and the count of `Refresh answered from the previous token` lines
FILTERED to `rotatedAgo` over 60 s (inside it, the line also marks an old-bundle sibling race), split by
`protocol=`.

Built 2026-12-02 ([sessions](../sessions.md#the-previous-token-is-answered-until-the-current-one-is-proven-received-2026-12-02)):
the previous `jti` is answered with the CURRENT token, rotating nothing, until the current one is
proven RECEIVED - the first use of the access token minted beside it, which now carries `rti` (the
refresh `jti`); `sessionOfToken` records it in `auth_sessions."tokenReceivedAt"` (migration 038,
additive, `lock_timeout`, idempotent; migration 039 backfills rotations older than 60 s, and previous tokens with no `rotatedAt`, so the deploy
keeps today's verdict for them; 038 is plain, 039 is HELD for the owner's line after a dev pass), and the rotation clears it in
the statement that changes `tokenId`. On the web, one refresh runs across tabs under a Web Lock, so a
second tab presents the cookie the first one left, never the previous token. The client publishes the access token only after the awaited
store write and the Android flush, so "received" means durable. `ROTATION_GRACE_SECONDS` is now `LEGACY_ROTATION_GRACE_SECONDS` - since 2026-12-06 the 60 s FLOOR of the one rule, for every client.
A repeated presentation of the previous token gets the SAME current `jti`, never a newly minted one.
_History, 2026-12-02 to 2026-12-06 (superseded at the top):_ the rule applied to a client that
DECLARES it (`receipt=1` on the refresh); a web tab still on the bundle loaded before the deploy and an
old native build kept exactly the 60 s clock (review of #4394). Since 2026-12-06 every client is judged
by the receipt rule with its 60 s floor, which is what keeps the old-tab race with a new tab that proved
receipt - and its mirror - from being a sign-out.
Server specs (unit and PostgreSQL 18 integration), a client spec. What remains is the reading below,
after the stable.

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
is proven received; from then on the previous one is a replay as today. `older` stays a replay
unconditionally. **Decided in the design: the proof is the first use of the ACCESS token minted with
the current refresh token, not the refresh token's own next presentation** - presenting the refresh
token rotates it, so "until the current one is presented" collapses into "one generation behind is
always answerable", and a reissue then keeps a thief and the owner in lockstep for ever. The full
threat model (a copy used before and after the receipt, a thief holding the current token, concurrent
tabs, cookie versus header, the idempotent answer, why `deviceId` narrows nothing, the migration) is
in [sessions](../sessions.md#the-previous-token-is-answered-until-the-current-one-is-proven-received-2026-12-02).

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

**Proven by** server specs (`auth-sessions.service.spec.ts`: a `previous` presented 237006 s after
the rotation with the current never used is answered with the current token and the session kept; the
current used once, then the `previous`: answered inside 60 s, revoked past them; `refresh-receipt.integration.spec.ts`
on PostgreSQL 18: the migration over a live table, twice, and a receipt racing a rotation never marking
the token it issued) and one production reading after the stable: `grep -c 'presented=previous'` over
two days against the nine above, and the count of `Refresh answered from the previous token` lines
FILTERED to `rotatedAgo` over 60 s - each a sign-out the clock would have caused (inside 60 s the line
also marks an old-bundle sibling race). A refresh abandoned at its deadline that reached the server
seconds after its re-send rotated and was used is ANSWERED by the 60 s floor; only one past 60 s is a
replay ([sessions](../sessions.md#the-previous-token-is-answered-until-the-current-one-is-proven-received-2026-12-02)). `protocol=clock` lines are old web bundles and old native
builds, judged by the same rule since 2026-12-06 and labelled only.

**Read on dev, `1.8.7-alpha.1`, desktop Chrome, 2026-12-04 (web half; the production reading above is
still owed after the stable).**

- Every web refresh is `POST /api/auth/refresh?clientVersion=1.8.7-alpha.1&receipt=1`.
- The receipt follows the rotation: the row's `rotatedAt` then `tokenReceivedAt` 115 ms later, written
  by the first use of the new access token (core: `Refresh token received sid=... recorded=yes`); a
  second use logs `recorded=no (rotated or recorded since)`.
- The previous token, presented 12 s after a rotation whose token was already used: answered 200 on
  BOTH protocols (`protocol=clock`, and `receipt=1` through the never-shorter-than-the-clock floor),
  each time with the SAME current `jti` and the row's `exp`, nothing rotated.
- The previous token presented with `receipt=1` 70 s after the rotation, its token used: `Refresh token
  replay detected ... presented=previous protocol=receipt rotatedAgo=70s currentReceivedAgo=70s -
  session revoked`, 401.
- **A false line, P3 (fixed 2026-12-06, see the top):** the `receipt=1` presentation answered by the floor logged `Refresh answered
  from the previous token ... rotatedAgo=12s - the current one was never used, so its answer was lost
  or is still in flight` ELEVEN seconds after core had logged the current token's receipt
  (`recorded=yes`). The branch in `auth-sessions.service.ts` (the `log` after the `protocol ===
  'clock'` return) names one cause for two: the receipt rule (never received) and the 60 s floor
  (received, still inside the clock). The production reading counts only `rotatedAgo` over 60 s, so
  its number is unaffected, but the line asserts a fact the row contradicts; it must say which arm
  answered (`isCurrentTokenReceived` is already computed for it).
- **Migration 039 on dev** (applied 2026-12-04 14:26:08 UTC, read-only at 14:48): of 38 session rows,
  14 carry `tokenReceivedAt` = 039's own instant (one transaction), every one with a previous token and
  a rotation older than the deploy minus 60 s; none with `rotatedAt IS NULL` (that arm touched
  nothing); 20 rows never rotated (no previous token) stay NULL; 4 receipts were written later by use.
  One `GROUP BY` over the receipt's origin settles it, and it matches the statement exactly.

**Procedure for the lead (2026-12-10: the bench, the web and dev; nothing here needs the owner's hand).**

1. Lead, production read-only: read the core-service log of the last 48 hours (counts only, never ids), per the private operations notes.
2. Count `replay detected` lines with `presented=previous`, split by `protocol=clock|receipt` and `currentReceivedAgo=never`. PASS: zero `protocol=clock currentReceivedAgo=never` from a build at 1.8.7 or later (any such line reopens the entry).
3. Count `Refresh answered from the previous token` with `rotatedAgo` over 60 s, split by `protocol=`; each is a sign-out avoided; record the number in sessions.md.
4. Riders of the same sitting: `x-canari-refresh=absent` over 48 h named by caller (PASS: none from an iOS build carrying `recoverSessionWithoutSavedUser`); key_package rows from 1.8.7 or later live at least 42 days; `DELIVERY_ALREADY_RAN` counted with zero `arrived twice` for a Welcome.
