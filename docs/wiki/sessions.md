# Sessions, in every application

Canari, Sky, MiGallery and Le Cercle all sign users in, and by 2026-08-04 all four run the same
session model. This page is the shared part - what a session IS, and the rules that were paid for in
one application and apply to the other three. Per-application detail lives with the application:
[core-service](services/core-service.md) for Canari, `../MiGallery/docs/wiki/authentication.md`,
`../le-cercle/docs/wiki/authentication.md`.

## The house model

**An opaque token in the cookie, and one server-side row holding everything else.** Sky's model, now
MiGallery's and the Cercle's.

Canari is the one variant, deliberately: its 1 h access token is a signed JWT the six services never
look up. The row backs the REFRESH token, and carries `sid` + `jti`
(`apps/core-service/src/auth/auth-sessions.service.ts`) - and since 2026-10-25 the verifier every
`auth_request` location runs, `/api/auth/verify`, also reads that row by `sid`, so through those
locations an access token lives no longer than its session ([below](#an-access-token-is-only-as-alive-as-its-session-2026-10-25)). The
verifier's other read, the platform config for the maintenance check, is ONE query and shared by
every request in flight at once IN THIS PROCESS (`PlatformService.getConfig`, 2026-11-11: never a
TTL cache, and a config write drops the shared read - another replica of core-service may still
answer from a read it started before the write, for the time of that one query). On Android a session may also
own ONE restore key, which dies with the row and moves the session to a new phone rather than adding
one ([account-restore](account-restore.md)).

## What a cookie is, and is not

- **A cookie whose content IS the identity it claims is not a credential, it is a form field.**
- `httpOnly` stops other people's JavaScript from READING a cookie. Nothing stops the holder from
  WRITING one. It is an XSS mitigation, never an authentication mechanism.
- "Hard to guess" is not a defence for an id that an ordinary endpoint hands to any logged-in user.
- A logout that only clears the cookie has revoked nothing. Deleting the row is the whole point.
- **And deleting the row ends Canari's session, not MiConnect's.** The identity provider keeps its
  own cookie, which answers the next sign-in as the account that left. A sign-out somebody chose
  ends that one too, through end-session, with the id_token the OIDC callback hands the client for
  that ONE use - not a credential anywhere, see
  [auth](frontend/modules/auth.md#signing-out-ends-the-miconnect-session-2026-10-14) (2026-10-14).

## Rotation, replay, and the race

A refresh token rotates: each use issues a new one. That creates three problems, and they have to be
solved together.

**A replayed token is TWO holders of one cookie: revoke the session.** Detecting a replay and only
LOGGING it rotates the token for whoever presented it - the theft succeeds, with an alarm attached.

**But that rule is unsafe without a grace.** Two tabs share one cookie, so exactly one wins the
rotation and the loser is one generation behind through nobody's fault; and a client whose rotation
ANSWER was lost still holds the token it sent. Keep the replaced `jti` answerable and hand back the
CURRENT token, rotating nothing. Rejecting a replay without revoking is not a safer middle ground: it
signs out whoever LOST the race and leaves the session to whoever won, and the loser is as likely to be
the real user. **How long the replaced `jti` stays answerable is decided by a FACT, not a clock** - see
[the next section](#the-previous-token-is-answered-until-the-current-one-is-proven-received-2026-12-02).
In Canari, Sky, MiGallery and the Cercle it was ~60 s until 2026-12-02; Canari no longer is.

**Settle the race in SQL** - one conditional `UPDATE ... WHERE "tokenId" = :presented` - never by
reading the row and then writing it. Read-then-write is not a narrow window when something SLOW sits
between the halves: the Cercle had a network call to Canari there.

**Put revocation and expiry in that same `WHERE`**, or a session revoked mid-request is rotated back
to life by the request that was already in flight.

**The grace is also what makes claiming the rotation BEFORE issuing the token safe:** if
signing then fails, the browser still holds the `jti` just recorded as previous, so the next request
is reissued instead of being read as a replay.

**No rotation inside 60 s of the last one (KILL-2, owner decision 2026-12-21).** A refresh that
presents the CURRENT token while `rotatedAt` is under `MIN_ROTATION_INTERVAL_SECONDS` (60,
`auth-sessions.service.ts`) is answered with the same token (`reissued`, a fresh access token and the
same refresh credential, nothing written). The condition is in the rotating `UPDATE`'s `WHERE`
(`ROTATE_WHERE`), so two refreshes racing inside the window cannot both rotate. Why: a browser killed
without a clean shutdown right after a rotation lost its cookie commit and relaunched with a token one
or two generations behind, which read as a replay; if nothing rotates in the window the client cannot
fall two generations behind in it. **What replay detection keeps:** only the CURRENT token skips the
rotation. Any other token - the previous one, or one rotated out earlier - goes through the same
classification as before, so a reuse of a rotated-out token is still a replay (an `older` token still
revokes the session, inside the window too). **What it widens:** a stolen CURRENT cookie, used inside
the window, gets an access token without invalidating the owner's copy (before, its rotation made the
owner's copy the previous token). Bounded by the window, and the first use of the access token it mints
records the receipt as ever. Log line: `Refresh answered without rotating`. **Read on dev 2026-12-23** (`1.12.3-alpha.2`): [KILL-2](cross-client-campaign-1-4-1.md#kill-2-read-on-dev-after-the-rotation-floor-2026-12-23).

**Every refusal of a refresh LOGS WHICH ONE IT WAS, at `warn`, because every one ends in a
sign-out** - the token does not verify (with the error's class), the wrong token type, no session in
the token, a replay, and the session row missing or expired. Until 2026-09-28 three of them were
silent, and a dev sign-out right after dev's database was replaced from production's could only be
explained by correlating the 401's body length with the refresh job's clock.

**What a refusal carries, so its causes can be told apart (2027-01-02, the two unexplained KILL-2
cases).**

- **`no such session` / `session expired`** adds `user=`, `tokenAge=` (since the presented token was
  signed), `ip=` and the account's five newest sessions (`createdAgo`, `usedAgo`, `sameUa`,
  `openedAfterToken`). A session of the same user agent opened AFTER the token means the browser signed
  in again and then presented an older cookie (its jar went back). With none, `no such session` means
  the session was ended (grep `[PUSH_SESSION_END] ... session=<first 8 of the sid>` for the cause) or
  the database was replaced; `session expired` means neither, the row is still there (and is listed)
  with its deadline passed.
- **An empty cookie jar** is an anonymous first visit or a lost credential, and only the client knows
  which: a refresh sent while a non-visitor user is saved carries `held=1`, and the server then says
  `Refresh refused for a client that held a signed-in user` at `warn`, with the cookie names, the
  header state, `ua`, `origin` and `ip` (a native shell's line already warns and now states nothing
  more). It does not separate a cookie that aged out (idle past 30 days) or was cleared by the user from
  one an engine failed to send, so a user back after more than 30 days warns too: the client keeps no
  age of its last refresh to send, and nothing else on that line separates them.

## The previous token is answered until the current one is proven received (2026-12-02)

**Measured (production `1.8.4`, 48 h to 2026-12-02):** nine `Refresh token replay detected ...
presented=previous` lines, none `older`, `rotatedAgo` from 728 s to 237006 s - six iPhones, one
Android phone, two web devices. `previous` with a large `rotatedAgo` is a client exactly ONE
generation behind: the server rotated, the answer never reached the awaited store write, and the
device came back - when the user next opened the app, hours later - with the token it had sent. The
60 s grace (`ROTATION_GRACE_SECONDS`) read that as a theft and revoked the session: a real sign-out,
about 4 % of the iPhones on `1.8.3` in two days.
iOS freezes the process with the request in flight; nothing on the client can guarantee a next
refresh inside any fixed window.

**The rule.** For EVERY client (since 2026-12-06 - see [one rule for every client](#one-rule-for-every-client-the-declaration-is-a-label-2026-12-06)), the replaced `jti` (`previousTokenId`) is answered with the current token, rotating
nothing, **until the current token has been proven RECEIVED, and never for less than the 60 s clock**;
past both it is a replay, as before. A token two or more rotations old (`older`) stays a replay
unconditionally. One predicate, `isPreviousTokenAnswerable`
(`apps/core-service/src/auth/auth-sessions.service.ts`), shared by the refresh and a restore-key
registration racing it ([account-restore](account-restore.md)).

**The proof is the first USE of the access token minted beside it.** A refresh answers ONE response
carrying both tokens, and every access token now carries `rti` - the `jti` of the refresh token
minted with it. `sessionOfToken` (`/api/auth/verify` and every session route) already reads the row
by `sid`; when the token's `rti` equals the row's `tokenId` and no receipt is recorded, it writes
`tokenReceivedAt` (migration 038) with ONE conditional `UPDATE ... WHERE id = :id AND "tokenId" =
:rti AND "tokenReceivedAt" IS NULL`. Once per rotation; the rotating `UPDATE` clears it in the SAME
statement that changes `tokenId`, so a receipt can only ever name the token it was written for - a
receipt racing a rotation either lands first (and is cleared) or matches no row
(`refresh-receipt.integration.spec.ts`, 25 concurrent rounds on a real PostgreSQL). A failed receipt
write is logged at `warn` and swallowed: its only consequence is the safe one, the previous token
stays answerable until the next use.

**Received means DURABLE, and the client makes it so.** `_doRefresh` (`frontend/src/lib/stores/auth.ts`)
publishes the new access token - to `getToken`, the socket cookie, the avatar token - only AFTER the
awaited `writeNativeRefreshToken` (iOS) and `flushAndroidCookies` (Android). A caller arriving
mid-write joins the refresh in flight. Published first, a request could prove a receipt that a
process death during the write then undoes; and a write that throws now leaves no access token
published, so the next refresh presents the stored token, is answered from the grace, and writes
again - it converges. **A native client older than this release** published the access token BEFORE
its awaited write, so on those builds a receipt can precede durability. Until 2026-12-06 that was why
they were judged by the bare 60 s clock; since then they are judged by the same rule as every client
([one rule](#one-rule-for-every-client-the-declaration-is-a-label-2026-12-06)), and the one case the
order still costs them - a receipt recorded, then the write lost - is a replay under either rule, fixed
only by updating.

**Why not the refresh token's own next presentation as the proof.** Presenting the current token
ROTATES it, so "previous answerable until the current is presented" collapses into "one generation
behind is always answerable" - and a reissue hands the current token to whoever presented the previous
one. Two holders then stay in LOCKSTEP for ever: each rotation's loser is reissued the winner's token,
and only a holder who misses two rotations is ever caught. The access token is a use that does NOT
rotate, made by whoever actually received the answer.

**Threat model.**

- **A copy of the previous token used AFTER the receipt** is a replay once the 60 s floor has
  passed - never before, the floor holds whatever the receipt.
- **A copy used BEFORE the receipt** (the gap between the rotation and the legitimate client's first
  use of its answer) is answered with the current token. Inside the gap the two holders are
  indistinguishable - exactly as they were inside the 60 s - and the gap is now as long as the
  legitimate client stays away: milliseconds for a live client, hours for a suspended phone. **What the
  thief gains is bounded by the next use of either copy:** the first holder to USE the current token
  records the receipt, and the other's next refresh with the previous token is a replay that revokes
  the session - the thief cannot ride along in lockstep, because the reissue it got is the same `jti`
  the legitimate client holds, and the legitimate client's previous token (if its answer was lost) is
  refused once the thief has used it. Either way the fork is detected at the latest at the
  legitimate client's next refresh, and the session dies for both. Today's clock gave a thief who
  stole the previous token and presented it within 60 s the same reissue; the change extends that
  window only while nobody has used the current token, which is precisely the case where the clock
  signed the real user out.
- **A thief holding the CURRENT token** (stolen after the receipt): its rotation makes the legitimate
  client's copy the previous one, and the thief's first use of its access token records the receipt,
  so the legitimate client's next refresh is a replay that revokes the session - the same detection
  as before. If the legitimate client refreshes first it is reissued the thief's token, as inside
  today's 60 s; the next rotation's first use then refuses whichever holder is behind, so the two
  never stay in lockstep for more than one round.
- **The receipt belongs to the token LINEAGE, not to a holder.** Whichever holder first uses the
  current token ends the previous token's acceptance for every holder - a thief's own use included,
  which therefore kills the copy of the previous token the thief kept as well as the owner's.
- **The durable-state bound.** However long nobody uses the current token, the previous one is
  answerable at most until the session's `expiresAt` - 30 days idle (`SESSION_TTL_SECONDS`). A reissue
  WRITES NOTHING, so it does not push `expiresAt` forward: only a rotation does. A stolen previous
  token is therefore never worth more than the idle session it belongs to, and an idle session dies
  on its own clock as before. The window was raised from 7 to 30 days on 2026-12-14: a stolen idle refresh token is now worth up to 30 days ([decision](decisions/2026-12-14/session-idle-lifetime-one-month.md)).
- **`rti` sits in every access token, and that is harmless.** It is the `jti` of a refresh token, but
  no endpoint accepts a bare `jti`: the refresh endpoint verifies a SIGNED refresh JWT
  (`type: 'refresh'`, `sid`, `jti`), and the access token's `rti` is only compared with the row's
  `tokenId` to record a receipt. Reading it from an access token grants nothing a holder of that
  access token did not already have.
- **Binding the grace to the device (`deviceId`) narrows nothing**: the refresh carries no device
  proof, and the device id lives beside the credential in the same storage - a thief holding one holds
  the other.

**Concurrent tabs (web): ONE refresh across tabs, by a Web Lock.** Two tabs that refreshed at the
same moment presented one cookie; the winner rotated, and if it USED its answer before the loser's
request was read, the loser was a second holder and the session died. That is a race the grace would
only heal, so it is removed instead: `refresh()` runs `_doRefresh` inside
`navigator.locks.request('canari-refresh', ...)` (`withRefreshLock`, `frontend/src/lib/stores/auth.ts`).
A second tab waits for the first to finish; its request then leaves after the winner's `Set-Cookie`
reached the shared jar, so it presents the CURRENT token and rotates normally - no tab ever presents
the previous one. ONE lock name for the origin, not one per account: what it guards is the refresh
COOKIE, and a browser profile holds one whatever account each tab shows. `_pendingRefresh` stays the
single flight inside a realm. A waiting tab says so (`refresh lock: another realm is refreshing`),
from the lock manager's own answer (`ifAvailable`), not from a measured delay.

**Both sides of the lock are bounded, by the deadline classes every request already has.** THE HOLD:
each head under `REFRESH_DEADLINE_MS` (one re-send), and - since the head deadline stops at the head -
the body read under `REFRESH_BODY_DEADLINE_MS` (`readRefreshBody`: the exchange's signal stays alive
through the read and is aborted on expiry, and the read races the timer so an engine that ignores the
signal is bounded too). A body that never comes is a `RequestDeadlineError`: a transport failure, the
answer unreceived, so the server keeps answering the previous token. THE WAIT:
`REFRESH_LOCK_WAIT_MS`, the holder's own worst case (two heads and a body, 60 s), passed to
`locks.request` as a signal; a waiter that outlives it fails with a `RequestDeadlineError`, never a
sign-out, and its next caller asks again. Refreshes are SERIAL across tabs: N tabs opening at once take
N round trips on a live link, and at worst N x `REFRESH_LOCK_WAIT_MS` for the last one. The browser
releases a lock whose tab is closed or discarded. **A sign-in in another tab while one waits** changes
nothing here: the waiting tab's refresh then answers for another account than its local identity and
is refused as an `IdentitySplitError`, as it already was without the lock.

**Without `navigator.locks`** the refresh runs unlocked, correct for a single realm, and says so once
per realm, for what it is: in a native shell (WebKitGTK on Linux lacks the API) it is EXPECTED, said
at `log`; on a web origin it is a real gap, said at `warn` - two tabs then keep the race, answered only
while the winner has not used its token.

**HISTORY, 2026-12-04 to 2026-12-06 - a client that did not declare the receipt kept the 60 s clock (review
of #4394). Superseded by [one rule for every client](#one-rule-for-every-client-the-declaration-is-a-label-2026-12-06),
below; kept because it is the reasoning for the FLOOR.** The receipt rule is safe only for a client that
publishes its access token after the durable write AND refreshes under the lock - and a tab still
running the bundle loaded before the deploy does neither. **It is not reloaded on a version change**
(read 2026-12-04): `pollInterval: 0` (`frontend/kit.config.js`) leaves only SvelteKit's check of
`/_app/version.json` on a resume (`visibilitychange`, `focus`), and a `true` there makes a full page
load only of a navigation that FAILS to load; `staleBuild.ts` OFFERS a reload only after a lazy
`import()` fails; no code reads `updated`. So every web user with a tab open across the deploy would
run it: the new tab rotates and USES its answer, the old tab presents the cookie it read before -
the previous token after its receipt, a replay revoking every tab of the browser, where the clock
answered it. **So the rule is chosen by what the client's OWN code declares, never by a version the
server guesses:** the refresh carries `receipt=1` (a query parameter like `clientVersion`, so no CORS
allowance; `REFRESH_RECEIPT_PARAM` in `frontend/src/lib/stores/auth.ts` and its twin in
`apps/core-service/src/auth/refresh-transport.ts`), sent by the same code that does the durable write
and takes the lock. `refreshProtocolOf` reads that exact value as `receipt` and ANYTHING else,
absence included, as `clock`; `isPreviousTokenAnswerable(row, presented, protocol, now)` then applies
to the first the receipt rule - until received, AND NEVER SHORTER THAN THE CLOCK - and to the
second EXACTLY the rule every release applied before:
the previous token for `LEGACY_ROTATION_GRACE_SECONDS` (60) after `rotatedAt`, whatever the receipt,
never with no `rotatedAt`, never longer. The same holds for a native build older than the protocol,
which keeps today's behaviour until it updates. **Never shorter than the clock, the mirror race
(review of `e3affe0e2b`):** an undeclared old tab, without the lock, may rotate and USE its answer
while a declaring tab, inside its own lock, presents the same previous token - the receipt alone
would revoke every tab where every release answered inside 60 s. **Never wider than the union of the
two, so dropping or adding the declaration buys a thief nothing:** without it a stolen previous token
gets the 60 s every release gave; with it, until the current token is used (the owner's next request)
or those same 60 s, whichever is longer - two rules anyone could already pick. The order rule (`isCurrentTokenReceived`) is read on the receipt path only; the clock path
reads no receipt. A restore-key registration, which carries no declaration, is judged by the receipt
rule: anyone may declare it on a refresh and be handed the current token, so the registration grants
nothing more. A clock reissue is said at `debug` as `Concurrent refresh accepted ... protocol=clock`,
as before, and every replay line names `protocol=`. Proven by `auth-sessions.service.spec.ts` (the
predicate on both sides of 60 s with and without a receipt, for both rules; an undeclared old tab
racing a new tab that proved receipt, and its mirror - a declaring tab racing an old tab that rotated
and used its answer: answered inside 60 s, a replay after; a client dropping the declaration: no
more than 60 s), `refresh-receipt.integration.spec.ts` (both races on PostgreSQL 18),
`auth.controller.spec.ts` (`receipt=1` is `receipt`; absent, `0` or `true` is `clock`) and
`auth.nativeTransport.test.ts` (every refresh declares it); a mutation giving the clock path the
receipt rule fails four of them, and one dropping the clock from the receipt rule fails five. **The
rig and the bench are declaring clients too:** `tools/cross-client-harness/chat.mjs`
(`PAGE_REFRESH_SOURCE`, which `seed-bench.mjs` shares) and `tools/live-bench/bench.js` refresh inside
the same `canari-refresh` lock as the app's tabs, read the token before releasing it, and only then
send `receipt=1`; a page without `navigator.locks` sends no declaration and is a clock client, so a
rig replay line is read by its `protocol=` like any other.

### One rule for every client: the declaration is a label (2026-12-06)

**Measured (production `1.8.7`, the first 35 h, read-only, 2026-12-06):** six `Refresh token replay
detected ... presented=previous` lines, every one `protocol=clock currentReceivedAgo=never`,
`rotatedAgo` 1788 s to 56375 s, every session a native device (`PUSH_SESSION_END ... device=tauri-...
cause=replay`); not one `protocol=receipt` replay and not one `Refresh answered from the previous token`
line. That is exactly the lost answer this page fixes - the current token never used - arriving from
native builds older than `1.8.7`, which do not declare the receipt and were therefore still judged by
the bare clock. A phone updates when its owner lets the store update it, so the fix reached none of the
phones it was built for until they did.

**Read after the stable carrying it (production `1.10.0`, ~34 h, read-only, 2026-12-11):** zero `replay detected` lines; eight `Refresh answered from the previous token` lines, all `protocol=receipt`, four with `rotatedAgo` over 60 s (309 s to 24290 s) - the lost answer, now answered instead of ending the session.

**The declaration had stopped deciding anything worth deciding.** Once the receipt rule took the floor
("never shorter than the clock", review of `e3affe0e2b`), it was the union of the two rules: answered
inside 60 s whatever the receipt, answered past them while nothing used the current token. Against the
clock it differs ONLY in that second arm, and that arm is (a) exactly the lost answer, and (b) already
given to anyone who sends `receipt=1` - which a holder of a stolen token can. So applying it to an
undeclared client buys a thief nothing and spares the owner the sign-out. What the declaration guarded
when it was introduced - an old tab presenting the previous token after a new tab USED the current one -
is the received case, where both rules give the same answer (the floor, then a replay). **So
`isPreviousTokenAnswerable(row, presented, now)` takes no protocol**, and `protocol=` survives only as a
LABEL on the answer and replay lines (`refreshProtocolOf`), saying which builds a line came from.

**What an old build still loses, and why the server cannot save it.** A native build older than `1.8.7`
published its access token BEFORE its awaited write, so on those builds a receipt can precede
durability: answered, published, USED (receipt recorded), then killed before the write - its next refresh
presents the previous token after a receipt, past 60 s a replay under either rule. The server cannot
tell that from a fork without giving up fork detection; that build is fixed by updating. Such a line
reads `protocol=clock currentReceivedAgo=<s>` - a number, not `never`.

**The one outcome that changes for an old build** (security review of #4504). A thief holding a
copy of an old build's token T0 rotates first, to T1, and has not used T1's access token yet; the
old-build owner then presents T0. Until 2026-12-06 that was a replay at once past 60 s, revoking the
session for both. Now the owner is reissued T1 - the same token the thief holds - and the fork is caught
at the next rotation, about one access-token lifetime later: the first use of T1's access token by
EITHER holder records the receipt, and the other holder's next presentation of a spent token is a
replay that revokes the session. The thief gains nothing meanwhile: it already holds T1 and its access,
and its first request records the receipt that ends the grace. This is the trade-off already accepted
for declaring clients ([threat model](#the-previous-token-is-answered-until-the-current-one-is-proven-received-2026-12-02)),
which any thief could already choose by sending `receipt=1`.

**Which arm answered is in the line** (dev reading of 2026-12-04: one line for both claimed "never used"
eleven seconds after the receipt was recorded). Not received: `Refresh answered from the previous token
sid=... protocol=<label> rotatedAgo=<s>` at `log` - the measured line. Received, inside the floor:
`Concurrent refresh accepted ... protocol=clock (60 s floor)` at `debug` for an old tab without the
lock, and `... protocol=receipt (60 s floor) ... currentReceivedAgo=<s>` at `log` for a declaring client
- a race the lock did not cover (an old sibling tab, or a deadline-abandoned refresh arriving after its
re-send), whose count says whether the floor still earns its keep.

**The client's half, unchanged and pinned:** a rotation whose answer never arrives (`TypeError: Load
failed` when iOS kills the connection of a frozen app) is a transport failure - never a sign-out - and
touches neither the stored credential nor the published token, so the next refresh presents the SAME
credential it sent and is answered from the grace (`auth.nativeTransport.test.ts`, "keeps the
credential it sent when the rotation answer is lost").

**Proven by** `auth-sessions.service.spec.ts` (the predicate for every client: the floor, the receipt
past it, an unreceived rotation 237006 s old; an undeclared client that lost its answer 56375 s ago is
answered, labelled `protocol=clock`; one that drops the declaration after a receipt is a replay; the
floor's line names the floor) and `refresh-receipt.integration.spec.ts` on PostgreSQL 18 (an undeclared
previous token past 60 s: answered while unreceived, a replay once received). A mutation restoring the
protocol gate (the bare clock for `clock`) fails one test in each; one giving every client the bare
clock fails five and three; a client that clears its stored credential on a lost answer fails the client
test.

**Native shells are a single realm**: Tauri runs one webview, and no worker, Rust or Swift/Kotlin
path calls `/api/auth/refresh` (the paths cleared by reading on 2026-10-06, below) - the lock costs
them nothing and decides nothing. `auth.crossTab.test.ts` runs two module instances of the store over
one jar and one lock manager, and its control shows both presenting one cookie without the lock.

**The cookie and the `X-Canari-Refresh` header** are two transports of one `jti`; the rule reads the
`jti`, so both behave alike. **The desktop browser that loses its cookie COMMIT after using the new
token** ([KILL-2](cross-client-campaign-1-4-1.md#kill-2-read-on-dev-after-the-rotation-floor-2026-12-23))
is NOT covered past 60 s: it proved receipt, then reverted on disk - a replay, exactly as under the
clock. Inside 60 s it is answered, as the clock answered it: the receipt rule is never shorter.

**The answer to a repeated presentation is the SAME current token, never a newly minted one.** Minting
on each presentation of the previous token would orphan the current one - held by the winning tab, or
by an answer still in flight - and turn the race into a sign-out; it would also let a holder of the
previous token displace the current holder at will while unproven. Returning the same `jti` writes
nothing (the row is untouched, so a receipt racing the read serializes either way: the answer is then
the one that came first), every retry of a lost answer converges on one token, and the access token
of the reissue carries that same `rti`, so its use proves the receipt like the original's would.

**The migrations: 038 is plain, 039 is HELD.** 038 adds one nullable `TIMESTAMPTZ` with no default -
a catalog change, no table rewrite - under `SET lock_timeout = '5s'` (every verify and every session
route reads `auth_sessions`), idempotent (`ADD COLUMN IF NOT EXISTS`). 039 is its BACKFILL, kept apart
so 038 stays schema-only for the local replay: `SET "tokenReceivedAt" = now()` on a row naming a
previous token whose last rotation is more than 60 s old OR has no `rotatedAt` at all (the clock
required one, so such a token was never answered), and nothing is recorded yet - one statement under
the same `lock_timeout`, idempotent (NULL rows only), measured read-only on production on 2026-12-02
at 552 rows, 494 with a rotation older than 60 s (the NULL arm uncounted, bounded by 552), so no
batching. The judge does not match an `UPDATE`, so 039 carries
`-- canari:hold-for-owner` by the author's call ([cicd](cicd.md#a-migration-the-owner-must-approve-is-held-2026-11-01)):
it is approved after a pass on dev. `now()` is the database's clock and `rotatedAt` core-service's,
on the same host: a skew moves only a rotation at the 60 s edge.

**A receipt counts only for the rotation it follows - an order of events, not a duration.** A
release that predates the column ROTATES without clearing it: the old core-service still serving
between the deploy's migrations and its `up -d`, or after a rollback. A row backfilled by 039 and then
rotated by that code would carry a receipt OLDER than its rotation, and its previous token - a client
whose answer was lost - would be an immediate replay. So `isCurrentTokenReceived` reads a receipt only
when it is not older than `rotatedAt`, and the receipt write's `WHERE` re-records one that is
(`"tokenReceivedAt" IS NULL OR "tokenReceivedAt" < "rotatedAt"`). This release clears the column in its
rotating statement anyway; the order is what makes the overlap and a rollback safe
(`refresh-receipt.integration.spec.ts`: a backfilled row rotated by a plain `UPDATE` that leaves the
column, whose previous token is still answered). **What the order costs: a rollback, or the deploy's
own overlap, is safe against sign-outs but LOOSENS FORK DETECTION.** A row the old code rotated
counts as not received, so its spent previous token is answerable again (with the current token,
rotating nothing) until the client uses an access token carrying `rti` - its next request for an
active session, up to the 7-day expiry for an idle one. Accepted: the other order fails toward the
sign-out this fixes.

**Both sides of the backfill.** WITHOUT it, NULL reads as "not yet proven", so every session's spent
previous token would become answerable again at the deploy - for an idle session up to its 7-day
expiry: a deploy resurrecting credentials the clock had already retired. WITH it, a rotation made
before the deploy keeps exactly today's verdict: older than 60 s, its previous token is a replay; younger,
it is answered until the receipt, as the clock would have answered it. **The accepted cost:** a phone
already stranded before the deploy (its answer lost more than 60 s earlier) is signed out once, as it
would have been without the fix. The receipt is then written by `/api/auth/verify` and every session
route (`requireAccessToken`), so an active session is under the rule within one request of the new
release, and an idle one at its next rotation.

**How it is measured.** A previous token answered past a race is said at `log`: `Refresh answered
from the previous token sid=... protocol=<label> rotatedAgo=<s>` - each line with `rotatedAgo` over 60 s
is a sign-out the clock would have caused. A replay line now carries `currentReceivedAgo=<s>|never`, which separates a fork after receipt
from an `older` token. The reading after the stable: two days of `grep -c 'presented=previous'`
against the nine above, and the count of `answered from the previous token` lines FILTERED to
`rotatedAgo` over 60 s - since 2026-12-06 an old-bundle sibling race inside 60 s with the current token
unused also logs that line at `log`, so an unfiltered count measures races, not lost answers. A
deadline-abandoned refresh arriving seconds after its re-send rotated and was used is ANSWERED by the
60 s floor (`Concurrent refresh accepted ... (60 s floor)`); only one arriving past 60 s is a
`presented=previous` replay with a `currentReceivedAgo` close to its `rotatedAgo` - the accepted case
of [the re-send](#every-first-party-request-has-a-deadline-the-refresh-and-the-sign-out-included-2026-10-16). `protocol=clock` lines are old bundles and
old native builds, judged by the same rule since 2026-12-06 and labelled only.

## Every first-party request has a deadline, the refresh and the sign-out included (2026-10-16)

Until 2026-10-16 `apiFetch` bounded its response head and the two auth calls did not: `_doRefresh`
and `clearAuth`'s `POST /api/auth/logout` were plain `fetch`es. `apiFetch` awaits `getToken()` first,
so on a stalled or captive link at a cold open every request waited behind a refresh held for the
engine's own timeout (minutes), and a sign-out hung with no feedback. Both now go through
`trackedFetch` (`frontend/src/lib/utils/trackedFetch.ts`), the one place a deadline and the
connectivity signal are applied, and an expiry is a `RequestDeadlineError`: a transport failure,
never an answer, so it can never log anyone out.

**The refresh's number comes from the rotation, not from the link.** The server rotates on RECEIPT,
so a deadline can abandon a refresh it already executed and lose the new token. That loses the
response, not the session: the replaced `jti` is answered with the CURRENT token, rotating nothing,
until that current token is proven received - and an abandoned answer never is (see
[above](#the-previous-token-is-answered-until-the-current-one-is-proven-received-2026-12-02); until
2026-12-02 this held only for 60 s, and a cold start's swallowed failure, the no-network gate or a
backgrounded app could let the window pass and turn the next refresh into a replay - adversarial
review of #1966, 2026-10-16).

**So a refresh whose head missed its deadline is re-sent ONCE, at once, with the SAME credential**
(the stored copy where the client carries it in `X-Canari-Refresh`, the jar's current cookie
otherwise), inside the shared single-flight promise. The server makes that safe by construction: if
the first request never arrived, the re-send rotates normally; if it did, the re-send gets the grace
answer. Never a double rotation. `REFRESH_DEADLINE_MS` is the read class's 20 s, and the call is
labelled `read`, because what the policy needs is a call that may be re-sent once without a second
effect - what a GET is, and what this POST is while its answer is unreceived. The re-send is kept
since the receipt rule: it is what spares a merely slow link a trip to the login screen. **One case
is accepted:** an abandoned original delivered to the server more than 60 s AFTER the re-send rotated,
the client having used that answer, reads as a second holder and revokes the session (inside 60 s the
floor answers it); any retry of a rotating request
has that case, and no deadline removes it. A second deadline rejects as a `RequestDeadlineError`, and
a 401 on the re-send is the dead session it always was.

**The sign-out is awaited, under `LOGOUT_DEADLINE_MS` (the write class's 30 s), and the local sign-out
completes whatever the server did.** The button says it is busy for that wait and ignores a second
tap, which would send a second logout (`Navbar.svelte`). Awaited because the web sign-out navigates the document to
MiConnect's end-session next ([auth](frontend/modules/auth.md#signing-out-ends-the-miconnect-session-2026-10-14)),
which would abort a request in flight. A sign-out past the deadline, or answered with a non-2xx, says `the server did NOT revoke
the session` at `warn`, because the row then lives on: where the cookie is the credential (web,
Android) it is still in the jar, since only the server's `Set-Cookie` clears an HttpOnly cookie. On
the native transport (iOS) the stored copy is cleared locally either way.

## The rotation has to reach DISK, and on Android nothing guarantees that

Rotation makes the credential's durability part of the protocol: from the first use of the access
token the server answered with, the ONLY acceptable token is the one it just set, and the previous one
is a replay (60 s after the answer until 2026-12-02). A client that uses the answer and then loses the
new value therefore does not merely fail to refresh - it gets its session revoked.

On Android the refresh token lives in exactly one place: the WebView's Chromium cookie store, which
is committed to disk on a lazy timer. `CookieManager.flush()` is the only way to force it, and
`MainActivity` called it from `onPause`/`onStop` only. A process death with no lifecycle callback
(`am force-stop`, a crash, an OS kill, an APK reinstall) therefore reverted the on-disk cookie to the
generation BEFORE the last rotation, and the next cold start presented it. Inside the 60 s grace
window the reissue hides the problem completely; outside it, the server reads a replay and deletes
the session row - permanently, and correctly, by the rule above.

Proven on production 2026-08-06 (WP-ANDROID-SESS-1), in both directions, using the grace window
itself as the instrument: force a rotation with the app foregrounded, kill it, relaunch inside 60 s
and read the row back. Without a flush the row had not moved, so the phone had presented the
superseded token; with a HOME press before the kill it had rotated again, so the phone had presented
the current one. The server's own log for the original failure says `Refresh token replay detected
sid=… - session revoked`, in the same second as the phone's `refresh 401`.

**A desktop browser has the same hole and no flush to close it** (KILL-2, 2026-10-25): Chrome
commits its cookie store about every 30 s, and a hard kill inside that window, after two rotations,
reproduced the replay and the sign-out. It is an open P2 in [backlog](backlog.md), with its
reproduction and a candidate server-side fix.

Two rules come out of it, and they generalise past Android:

- **A rotating credential must be durably written before it is relied upon.** Every response that may
  carry a `Set-Cookie` for the refresh cookie - login, refresh, logout - is followed by an awaited
  `flush_webview_cookies` (`frontend/src/lib/utils/androidCookies.ts`, a Tauri command that reaches
  `android.webkit.CookieManager` over JNI). Awaited, not fire-and-forget: returning before the bytes
  are on disk leaves exactly the window it closes.
- **A dead session must be visible.** The 401 is reached in one place, so the reaction is announced
  from that one place (`setSessionExpiredHandler` in `frontend/src/lib/stores/auth.ts`) rather than
  re-decided by each caller. `apiFetch` used to swallow the error and retry the request
  unauthenticated, which turns "you are logged out" into "there is nothing here" - the app rendered
  its ordinary shell, empty, with no login screen. Only a TRANSPORT failure now earns the anonymous
  attempt.
- **A verdict reached before anything is listening is QUEUED WITH ITS TARGET, never answered by a
  redirect of its own.** The reaction is owned by the app shell, which registers it on mount - and on
  a cold start the first refresh 401s before that. `notifySessionExpired` latches the verdict and
  keeps the page in flight (`SessionExpiredTarget`); `setSessionExpiredHandler` hands both to a
  handler that arrives after it. There is no fallback redirect: it skipped `dismissAuthPrompts()` and
  `clearAuth()`, so Android landed on `/login` with the encryption PIN modal still open OVER the
  sign-in button (measured 2026-08-06), and it dropped the page a tapped push was going to (Mi 9T,
  2026-11-15, see [two ways that target was still lost](#two-ways-that-target-was-still-lost-mi-9t-2026-11-15-2-of-4-taps-signed-in-to-the-wrong-page)). The general form: a
  one-shot announcement and a late subscriber are a race, and a fallback that "covers" it is only
  equivalent if it does everything the real handler does - which it never does, or it would BE the
  handler. So the announcement is queued, and the shell's handler reacts.

Both halves were verified on an Android device on 2026-08-06, against production. Persistence: two
rounds of rotate -> `am force-stop` -> wait past 60 s -> relaunch, and in both the row's
`previousTokenId` was exactly the token the app had flushed, so the phone presented the current one
and the session lived. Visibility: revoking that session from another client's "Connexions actives"
panel and cold-starting the phone put it on `/login`, with `session dead -> logout` and
`session expired on GET … - no anonymous retry` in its log.

## Third-party cookies, and the shell that is not the backend

The refresh cookie is FIRST-party on the web and THIRD-party in every native build, and nothing in
the code says so - the asymmetry lives entirely in what the browser considers the document's origin.
On `canari.emse.fr` the page and the API share a host, so `canari_refresh` is an ordinary same-site
cookie. In a Tauri build the document is `tauri://localhost` (iOS, macOS, Linux) or
`http://tauri.localhost` (Android, Windows) and the cookie belongs to `canari.emse.fr`: a
cross-origin `Set-Cookie`, which is exactly the class every modern engine blocks by default.

- **Android**: blocked by default and opted back in, in ONE line, with the reason written next to it -
  `CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true)` in
  `MainActivity.onWebViewCreate` (`frontend/src-tauri/gen/android/app/src/main/java/fr/emse/canari/MainActivity.kt`).
  This is why Android sessions survive a restart at all, and it is the counterpart to the flush above:
  one line makes the jar ACCEPT the cookie, the other makes it KEEP it.
- **iOS**: WKWebView applies the same block through ITP and exposes **no public API to lift it**. There
  is no line to add, so there is nothing to audit - which is precisely how this stayed invisible while
  the parity table above was being maintained.

**What it costs if ITP does drop the cookie, and why login still looks fine.** The access token comes
back in the response BODY and is kept in memory, so the sign-in the user just performed succeeds and
the app works for that whole session. Only the NEXT cold start pays: `POST /api/auth/refresh` arrives
with no cookie, and the server can only answer 401. The failure is therefore separated from its cause
by an app restart, and presents as "it logs me out every time" rather than as anything about cookies.

**MEASURED, both sides, 2026-08-27, and the two devices answer differently on the same server in the same
minute.** The 401 has two indistinguishable causes - a person who genuinely has no session, and a jar
that refused the cookie - so the branch in `auth.controller.ts` (`@Post('refresh')`) prints the cookie
NAMES it received, the `Origin` and the user agent, and warns rather than debugs when that origin is a
native shell, because a native client only asks for a refresh once it believes it has a session. What
it printed settles the question:

| Device | `POST /api/auth/refresh` | Cookies presented |
|---|---|---|
| iPhone, iOS 18.7 | **120 x 401** in 45 minutes | `cookies=[]`, `origin=tauri://localhost` |
| A1 (Pixel 6a), after `am force-stop` | **1 x 200** in 218 ms, then `[PIN] Device key restored` | the cookie |
| Web | 401 on anonymous loads only | `cookies=[cf_clearance]` |

**The line grew a third field once the header transport shipped, because the 401 grew a third cause.**
A client too old to carry its own credential and a client whose store write FAILED both arrive with no
cookie AND no header - a body-transport client with an empty store correctly sends none - so nothing
above separates them, and one is expected while the other is a defect. The refresh request therefore
states its own version as a `clientVersion` query parameter, exactly as `users/me/announcement` does
and for the same reason (nothing in a request carries it; a query parameter also needs no CORS
allowance on four services, which a second custom header would), and the refusal prints it as
`client=`, or `client=unstated` for a build older than the parameter. The header's own state is three
values, not two: `absent`, `empty`, and `ignored` for an origin whose policy is to keep its cookie -
calling that last case `empty` accuses a healthy request, which is what the first version of the field
did.

So Android's opt-in works and survives a kill; WKWebView's refusal is total. There is no iOS flag to
add, no entitlement, no `Info.plist` key - and the two ways to make the cookie first-party both cost
more than they buy (serving the app from `https://canari.emse.fr` inside the WebView would end
offline launch, and Tauri has no https-origin mode on iOS anyway).

**A replay line says WHICH replay it was (2026-10-06).** Three `Refresh token replay detected` events in
30 h of production came from one native iPhone, and nothing could separate the two causes that end in
that revocation. The line now carries `presented=previous|older` and `rotatedAgo=<s>`:
`previous` outside the then 60 s window is a client that LOST the response of its last rotation (iOS
suspended between the server's rotation and the client's awaited store write, so the stored copy is
one generation behind); `older` is a token spent two or more rotations ago, a real fork. **Paths
cleared by reading, 2026-10-06:** no second JS context refreshes (the Rust side and the Swift/Kotlin
code never call `/api/auth/refresh`; `bench.rs` only deletes the stored key), `_pendingRefresh` is set
synchronously and cleared only after the awaited store write, every other caller goes through
`refresh()`. **A lost response older than the grace window is revoked as a replay - OBSERVED
2026-12-02:** nine `presented=previous` lines in 48 h of production `1.8.4`, `rotatedAgo` from 728 s
to 237006 s, seven of them native (six iPhones), none `older`. The fix named here - end the grace on
proof of receipt rather than on a clock - is built:
[the previous token is answered until the current one is proven received](#the-previous-token-is-answered-until-the-current-one-is-proven-received-2026-12-02).

## The cookie's own attributes are a DEPLOYMENT fact, not a per-request one

`secure` and `sameSite` decide whether a refresh credential crosses the network protected. Until
2026-09-01 `auth.controller.ts` decided them per request, from `Origin` or `Referer`:

```ts
if (this.isProduction) return false;
const origin = req.get('origin') || req.get('referer') || '';
return origin.includes('localhost') || origin.includes('tauri.localhost');
```

**Two things were wrong with that, and the second is why it had to change now.**

- **`Origin` is written by the caller.** Outside production, anything sending
  `Origin: http://localhost` was handed a refresh cookie with `Secure` off and `SameSite=lax`, on the
  strength of a header it chose itself. Production was safe - `isProduction` short-circuits - so the
  exposure was confined to any deployment whose `NODE_ENV` was not `production`, which is exactly the
  state a new environment starts in.
- **A SECOND HTTPS ENVIRONMENT WAS UNREPRESENTABLE.** The only way to ask for production's attributes
  was to *be* production. `dev.canari-emse.fr` is served over HTTPS behind the same tunnel and must
  keep them, so the domain could never be the discriminator - and the rewritten
  `docker-compose.dev.yml` had in fact left `NODE_ENV` off all four NestJS services, which would have
  put a live HTTPS environment straight into the origin-sniffing branch.

So the decision is now read once, from configuration, and there is deliberately **no default**:

- `NODE_ENV=production` forces the safe attributes, and `ALLOW_INSECURE_COOKIES=true` alongside it is
  a startup **error** rather than something silently overridden - a deployment that believes it asked
  for one thing should not be told nothing.
- Whenever `NODE_ENV` is anything else, `ALLOW_INSECURE_COOKIES` must be explicitly `true` or
  `false`, or the controller refuses to start and names both values in the message. A variable nobody
  set is not an answer to "may this credential travel unprotected".
- `true` belongs to `infrastructure/local/` alone, which is served over plain HTTP on localhost where
  a `Secure` cookie is never sent back. Every deployed estate uses `false`, and CI's
  `boot-nest-apps` job sets `false` so it exercises the same branch.

`clearCookie` reads the same field, because the browser only drops a cookie when the attributes
match - a second copy of the decision would be a way for logout to silently stop working.

Two derived tests hold the wiring: `compose-wiring.test.sh` requires every NestJS service in a
deployed compose file to declare `NODE_ENV`, with the service list read out of `apps/*/package.json`
rather than written down, and `auth.controller.spec.ts` asserts the attributes are identical for
`Origin: http://localhost` and `Origin: https://canari.emse.fr`.

## The credential a client carries itself

Where the cookie cannot live, the credential travels explicitly: sent in `X-Canari-Refresh`, returned
in the response body, and kept between launches in a store file. Both halves decide from the SAME TWO
FACTS - the request's `Origin` and `ALLOW_INSECURE_COOKIES` on the server (`refresh-transport.ts`),
the document's scheme and the API's scheme on the client (`nativeRefreshToken.ts`) - so neither side
infers the other's platform, and nothing is learnt by being refused.

- **Two reasons a cookie cannot be kept, and they are not the same reason.** The ENGINE:
  `tauri://localhost` is WKWebView, which blocks the third-party class through ITP and publishes no
  opt-in, so those clients carry the credential on every deployment including production. The
  DEPLOYMENT: `setRefreshCookie` can issue `SameSite=None; Secure` over HTTPS and only
  `SameSite=Lax` over plain HTTP - `None` requires `Secure`, `Secure` requires TLS - and **a `Lax`
  cookie cannot be SET in a third-party context at all**.
- **So `http(s)://tauri.localhost` - Android and Windows - takes the cookie path wherever one can be
  issued, which includes production and `dev.canari-emse.fr`.** Its durability there is proven on
  hardware (WP-ANDROID-SESS-1) and that is not re-decided. Against a PLAIN-HTTP deployment it takes
  the header path, because there is no cookie for it to keep.

  **Measured 2026-09-04, on the local estate.** `Network.getAllCookies` returned 0 matching cookies
  on the phone against 3 in a browser; the server logged `no canari_refresh cookie. cookies=[]
  x-canari-refresh=absent origin=http://tauri.localhost`; `auth_sessions` held three Android rows
  created and never used again, `rotatedAt` NULL and `lastUsedAt` equal to `createdAt`. The device
  logged itself out before it had published a key package, so it could be added to no group - which
  blocked every phone row of the campaign, on the estate rather than on the product.

  **Serving the local estate over TLS was tried first and does not work**, which is why the fix is
  here instead: the phone's API calls go through the Tauri http plugin, which is Rust `reqwest`
  built against `webpki-roots` with no platform verifier, so it trusts the bundled Mozilla root set
  and nothing else - not the Android system store, not a user CA, not a network security config. A
  private certificate cannot be made to work on that client at all.
- **The guard is in `_doRefresh`, the one place every refresh passes (2026-12-20).** Where no cookie can exist
  (`onlyCarriedCredentialCanExist`: iOS, and a `tauri.localhost` shell against a plain-HTTP API) and the store
  PROVABLY holds no credential, nothing is sent: the refresh ends as the server's 401 would have (dead
  credential latched, announced to a saved user, a `SessionExpiredError`), logged `refresh✗not sent ...
  cause=`. `recoverSessionWithoutSavedUser` covers only the cold start; a resume or push-wake `getToken` of a
  1.10.0 iPhone reached the server with `x-canari-refresh=absent` (3 of 92 lines in 34 h, 2026-12-11).
  macOS and Linux desktop builds keep asking (their cookie was never measured). To confirm: re-count that
  line on the first production window after the fix.
- **ABSENT AND UNREADABLE ARE TOLD APART AT THE SOURCE (2026-12-21), because an empty store is false
  evidence.** `tauri-plugin-store` loads with `let _ = store_inner.load();`: a failed read leaves `{}`,
  cached for the process, and `{}` reads exactly like a sign-out. On iOS `auth-native.json` is under Data
  Protection (complete until first user authentication), so a push that launches the app after a reboot and
  before the first unlock cannot read it; acting on the empty map ended a live session, and the sign-out's
  `save()` on the cached empty map overwrote the valid file after the unlock (a trap that existed before the
  guard, through the server's 401). The native command `native_credential_probe`
  (`src-tauri/src/commands/native_credential.rs`) reads the file itself and answers `absent` (no file, or no
  credential, with the last event `written` or `cleared`), `present`, `unreadable` (kind and errno) or
  `corrupt` (unparsable, a lost credential). Only the first two are evidence. On `unreadable`: nothing is
  sent, no verdict, no latch (`NativeCredentialUnreadableError`, re-read at the next resume or process);
  `openProvenStore` refuses to open the plugin store at all, and refuses again when the opened map
  disagrees with the file, so `clearNativeRefreshToken` and `writeNativeRefreshToken` can never save an
  unloaded map over the real file (a sign-out that cannot clear logs an error and goes on).
  Every read, write and clear of the file goes through ONE queue in `nativeRefreshToken.ts`, because the
  plugin's `save()` is a truncate-then-write: a probe landing mid-save would read a torn file as `corrupt`,
  which is taken for a lost credential. A store that disagrees with a readable file is reloaded ONCE and
  compared again before the refusal, so a stale cached map does not fail every later sign-in.
- **The cookie is still SET for everyone**, including the clients that will drop it. It is unreadable
  by the page's own JavaScript, so it stays the better credential wherever it survives - and
  `tauri://localhost` is also macOS and a Linux desktop build, where nobody has measured whether it does.
  Reading it when no header arrives is therefore a shim over an UNKNOWN population, not just an old
  one, and it is registered as such in
  [`legacy-compatibility.md`](legacy-compatibility.md) with a removal condition that requires that
  measurement first.
- **The header wins when both are present.** A client that sends one is maintaining its own copy and
  rotating it; the cookie beside it is a value it stopped updating.
- **The write is AWAITED, and that is the whole design.** Rotation makes durability part of the
  protocol, exactly as it does on Android: from the first use of the access token the server
  answered with, the previous value is a replay, which deletes the session row - and the client
  publishes that access token only once this write has returned. So `autoSave` is OFF on that
  store - a debounced write is precisely the hazard - and `writeNativeRefreshToken` does not return
  until `save()` has. The Android incident above is what this is copying.
- **An empty store is NOT proof of no session** (and an UNREADABLE one is not an empty store, above). On the same origin a desktop build may hold a working
  HttpOnly cookie that this code cannot see by design, so the request is still made; the header is
  added only when a copy is actually held. **Except where no cookie can exist at all** - iOS, and a
  `tauri.localhost` shell against a plain-HTTP API (`onlyCarriedCredentialCanExist`): there the empty
  store IS the answer, so a cold start with no saved user sends no recovery refresh
  (`hasStoredSession`, 2026-11-13); macOS and Linux still ask, their cookie never measured.
  **Both askers go through ONE decision, `recoverSessionWithoutSavedUser` (2026-12-02).** The
  2026-11-13 guard lived in `hasStoredSession`, which only the login screen calls; the root `load`
  of a cold start on any other path called `refresh` directly, so a signed-out iPhone still sent a
  refresh with nothing to carry at every launch. Production `1.8.4`, 48 h: 62 `Refresh refused for
  the NATIVE app: no canari_refresh cookie. cookies=[] x-canari-refresh=absent`, 54 of them from
  `tauri://localhost` (iPhones and iPads, 43 of those on `1.8.3`). Each is a device already signed
  out - its saved user was empty, so `notifySessionExpired` (gated on one) signed nobody out - and
  about half are followed within minutes by a sign-in, several of them minutes after the same
  account's `Refresh token replay detected` (the entry linked above). The eight Android lines are
  the cookie path's own witness (an empty jar the page cannot see) and stay.

**Read again on 2026-12-06 (production, ~40 lines a day, `tauri://localhost` and `http://tauri.localhost`).**
The launch guard above first shipped in `1.8.6-alpha.1`, so a `tauri://localhost` line whose `client=`
is older (or `unstated`) is the known behaviour of a build that cannot be fixed from here, and
`isPreGuardNativeRefresh` (`refresh-transport.ts`) now logs it at DEBUG with that sentence. A build at or
past the floor stays a WARN: it is the one cause that is a client defect (a store that came back empty
while a session was believed), and `#4504` (the lost rotation answer) does not touch it - that is a
replay question, not a missing credential. The `http://tauri.localhost` lines are the cookie path's own
witness and stay. The count by build is not readable from the repository: the next reading counts
`Refresh refused for the NATIVE app` by `client=` and expects zero below the floor to be gone from WARN.

**What it costs, stated plainly:** on those platforms the credential is readable by the app's own
JavaScript instead of being `httpOnly`. It is the same trade Android already makes in substance - its
refresh token sits in the Chromium cookie file inside the app sandbox - and the file used here has the
same protection class (iOS Data Protection, app container). Moving it into the platform keychain
without biometric flags is a strict improvement on BOTH platforms and is filed as one
([`backlog.md`](backlog.md)); it needs a new command in the vendored plugin, so it is not this change.

The general rule: **a cookie a native shell depends on is third-party by construction, and whether it
survives is decided by TWO parties.** The question is never "does the server set the cookie" but "can
this deployment issue one this engine will keep" - and where the answer is no, for either reason, the
credential stops being a cookie there. Asking only about the engine is what left the Android client
correct on production and silently sessionless everywhere else.

## One session per device, enforced where the device becomes KNOWN

A session and a device are two records of one physical thing, held by two services. Canari joins them
on `auth_sessions."deviceId"`, written once per app start by `PUT /auth/sessions/current/device`
(2026-08-17). Two results came out of doing it, and both generalise.

**The login endpoint cannot be the place that supersedes the old session.** It creates a row and
overwrites the cookie, so the previous row is unreachable from that browser the instant the callback
returns - and yet it stays valid for the full idle lifetime. The obvious fix, deleting the user's
other sessions at login, is wrong: at that moment the only discriminator the server holds is the
USER, which would also sign the phone and the desktop out. The discriminator that separates them
arrives later, at unlock. So the decision moves to where the fact is known rather than the fact being
guessed where the decision is convenient.

**A second live session naming one device is unreachable BY CONSTRUCTION, so it can be destroyed
without a heuristic.** A browser profile holds exactly one refresh cookie and one device identifier;
so does an app install. Whatever else claims that device is either abandoned - cleared cookies, a
reinstall, a login that never signed the old one out - or held by somebody else. Both readings end
the same way, which is why `bindDevice` deletes them and logs it as a WARN rather than reporting a
count nobody reads. Measured before the change: 47 users with a live session, 13 holding several,
and 2 pairs sharing one user agent.

**A null device is a state, not a gap.** A session is opened by the OIDC callback, before the client
can name a device, and a holder who never unlocks MLS never names one at all - which is the shape a
stolen cookie takes. The settings panel gives such a row its own entry instead of hiding it under a
device it cannot claim.

## An access token is only as alive as its session (2026-10-25)

**`/api/auth/verify` answers an access token whose session has ended exactly as it answers an expired
one: anonymous.** Every location nginx guards with `auth_request` runs that verifier, and every
guarded route behind it reads the `X-Logged-In` it sets, so from the commit that deletes a session
row - a sign-out, the owner removing it from the device panel, "sign out the others", a replay, a
restore, an owner's device revocation (below) - every request through those locations carrying a
token minted for it is a 401. The client meets that 401, renews, is refused the refresh, and signs
out.

- **One rule, one implementation.** `AuthController.sessionOfToken` decides it for `check` (the
  verifier) and for `requireAccessToken`, the reader of core-service's own `/api/auth` routes that
  take the bearer token themselves. `AuthSessionsService.isLive(sid, sub)` is a primary-key read
  beside the platform config the verifier already reads. Every ending of a session DELETES its row,
  so absence is the ended state; `expiresAt` is compared too because an idle-expired row may not have
  been swept yet. No cache and no clock: the deletion is what flips it.
- **A token naming no session is REFUSED, like an ended one (since 2026-11-17).** The one issuer
  (`signAccessToken`) has written `sid` since 2026-10-25 and a token lives one
  `ACCESS_TOKEN_TTL_SECONDS`, so no legitimate token lacks it; the hour's acceptance kept for that
  deploy is gone. Answered anonymous with no session read, logged at `warn`.
- **An ended session is said once.** The refusal is logged at `warn` the first time per session per
  process (a bounded set of 4096 ids), then at `debug`: a client sends several requests before its
  refresh is refused, and the refusal is one fact.
- **A failed read is not an answer.** It propagates as a 5xx - nginx fails the request, and a client
  keeps its session on a 5xx; it is never turned into "anonymous" (which would sign a user out on a
  database hiccup) nor into "logged in" (which would let an ended session through).
- **Exactly what it covers.** (1) Every HTTP route behind an `auth_request` location - in particular
  every device-creating call: device registration, key-package and prekey publication, commits and
  external joins, add locks, Welcome requests, invitation accepts, push registration. (2) The
  `/api/auth` routes that read the bearer token themselves through `requireAccessToken`: the session
  list, a session's revocation, "sign out the others", binding the current session to its device,
  the account-restore registration, and the adminer session.
- **Exactly what it does not.** Three families verify the access token THEMSELVES and do not read
  the session: media-service's own token check, call-service's claim decoding, and the gateway
  WebSocket, which authenticates its `canari_ws_token` cookie at the upgrade (a socket open, or
  opened within the token's hour, is not cut by an ending). None of them creates a device. Their
  liveness is tracked privately ([backlog](backlog.md)). The push-secret background routes are not
  behind the verifier either: a session's ending deletes its push registration and with it the secret
  those routes check (below). The settings panel says all three in as many words
  (`settings_sessions_delay_note`).

**An owner's device revocation ends that device's sessions server-side.** When chat-delivery records
an OWNER's ban on a device id (`DELETE /mls/devices/:userId/:deviceId`,
[chat-delivery](services/chat-delivery.md)), it asks core-service
(`DELETE /api/internal/sessions/users/:userId/devices/:deviceId?exceptSession=`, internal secret)
to end every session of that user BOUND to that device (`auth_sessions."deviceId"`, written by
`bindDevice`) except the caller's own, through `AuthSessionsService.endDeviceSessions` - the same
`DELETE ... RETURNING` + push-ending transaction as every other ending, cause `revoked-by-owner`. If
that call fails the delete answers 503 (`DeviceSessionsNotEndedError`, never swallowed), after the
ban is written and the device signalled; the device panel signs the row's logins out itself on any
answer (`removeDeviceRow`), and a login that survives stays listed as its own row for the user's
retry. A retirement (`reason=retired`) ends none - the id
was the caller's own install's. Not covered, stated: a session bound to NO device, or to a different
id - the panel's own session revocation (`DELETE /api/auth/sessions/:id`) ends those.

**And an owner's revocation never bans the caller's own device** (2026-11-17). Before anything is
purged, chat-delivery asks core-service which device the CALLING session of that user is bound to
(`GET /api/internal/sessions/users/:userId/sessions/:sessionId/device`, internal secret,
`AuthSessionsService.boundDevice(userId, sid)`) and refuses with a typed `409 OWN_DEVICE` when it is
the id asked; an unreadable binding answers 503 (`SessionBindingUnknownError`) and a request naming
no session a typed `400 SESSION_UNNAMED` - never a 401/403, and nothing destroyed in either. A
retirement is exempt, for the reason above
([auth](frontend/modules/auth.md#a-removed-row-whose-device-the-server-no-longer-lists)).

## A refresh refused because the device was revoked says so (2026-10-25)

**Ending the device's sessions destroyed the only fact the device could still learn its revocation
from.** Measured on the rig (DEV-2, `1.4.1-alpha.4`): the `device_revoked` frame arrived; the frame's
own check, `GET /api/mls/devices/:u/:d/revoked`, was asked with the access token the revocation had
just killed (the verifier reads the session, above), its renewal was refused, and the client read
that as "unreachable - NOT revoked" and logged `the server disagrees`. The device left only through
the generic expiry sign-out, which keeps every local store by design. A device offline during the
revocation (DEV-3) got no frame at all, and the same sign-out. Both came with the server-side session
ending of the same release; `v1.4.0` and older do not end the device's sessions, so their check is
answered and the frame wipes.

**The cause is carried to where the device decides, from where it is known.** `endDeviceSessions`
writes one `device_revoked_sessions` row per session it deletes (core-service migration 017), in the
same transaction. A refresh whose session row is missing reads it by `sid` and is refused
`401 { statusCode, code: 'DEVICE_REVOKED_BY_OWNER', userId, deviceId }` - the code from the shared
refusal registry, the session's own account and device NAMED, and Nest's envelope kept, so an older
client reads the 401 it always read. Every other ending (logout, the panel's session revocation, "sign out the
others", a replay, expiry) stays the plain 401: the record answers ONE question, "did an owner's
DEVICE revocation end this session".

**Kept exactly as long as it can be asked.** A refresh token naming the session expires at most
`SESSION_TTL_SECONDS` after its last rotation, which came before `endedAt`; past `endedAt + TTL +
CREDENTIAL_SKEW_SECONDS` it fails to verify before the session is looked up, so the hourly session
sweep deletes the record then - a proof, not a guess. Erased with the account.

**The client** (`stores/auth.ts`) types the refusal at its throw as
`SessionEndedByDeviceRevocationError` (a `SessionExpiredError`, so every consumer that stops on a
dead session still stops - by `instanceof`, never by name, which is what let the subclass through to
a reconnect ladder) and latches the device it names beside the dead-credential verdict
(`revokedDeviceOfEndedSession`); a new credential clears both. A refusal that names no device, is not
JSON, or carries neither Nest's envelope nor a registry code (an edge page) is no revocation. Three
things read it, and they converge on ONE reset ([auth](frontend/modules/auth.md#erasing-a-revoked-device-and-the-125-s-that-undid-it)):

- the session-expired reaction (`handleSessionExpired` -> `settleSessionEndByRevocationImpl`) reads
  the LATCH, not its caller, and resets ONLY when the named device is this install's current device
  id of the saved account - a session bound to an id the install has since rotated away from, or to
  another account, is the plain sign-out that keeps the stores. Order of arrival never matters, and
  the offline return (no frame) is covered by the same line;
- the frame's check (`isDeviceRevoked`) answers `true` on that typed refusal when it names the device
  asked about, `false` on another device, any other dead session or a transport failure;
- `wipeRevokedDevice` runs once per device: a discoverer during the run joins it, and one after it
  finds the device in the page's completed-reset record and erases nothing again.

**What a rig row must observe** on the revoked device: `[A] session dead: a device was revoked by its
owner → reset if it is this one`, `[SECURITY] Revoked-device reset starting.`, `[RESET] done - nothing
of this device remains`, and on the live variant also `revocation check: the server ended this
session BECAUSE the device was revoked` and `Revoked-device reset already running - joined`. Never
`the server disagrees`, and no `[WS] Gateway connection failed` after it (`Gateway inaccessible`
before 2026-10-30).

**Designed outcomes of that end, and how they log (2026-10-26).** The reset's own `clearAuth` IS the
device's one sign-out: `endExpiredSession` (the session-expired handler's decision) skips its own
sign-out when the frame path says `alreadySignedOut` or the reset answers `true` - a reset already
running or done is joined BEFORE the identity comparison, which reads the key the wipe deletes. A reset
that throws before its `clearAuth` still signs out once (never zero); one that throws after it costs a
second logout, the accepted case. A pending fetch refused with the typed error naming THIS device ends
with one info line (the server deleted the backlog; nothing remains to drain), never an error claiming
it stays queued, and no drain-waiter line. A Decline that wins the race against an Add is an info line
only when the Add carried a seat generation; without one the refusal is a client read failure and warns.

**The cases this record does not reach** are a design limit, listed with what covers them in
[the readings owed](plan.md#readings-owed). Tests:
`auth-sessions.service.spec.ts`, `auth.controller.spec.ts`, `session-push-end.integration.spec.ts`,
`auth.deviceRevoked.test.ts` (the named body, an HTML and an edge 401), `BaseMlsService.revokedFrame.test.ts`,
`session/revokedDeviceReset.test.ts` (both orderings, the offline return, a late discoverer, a
rotated device id, another account, a transport failure, a plain expiry),
`startGatewayHandshake.test.ts` and `signOutInProgressReconnect.test.ts` (the reconnect stops).

## A session that ends takes its device's push registration with it (2026-10-22)

**Order of a sign-out, and ONE owner of the push deregistration (2026-11-29).** The sign-out handler (`endSessionImpl`) releases the socket and tears the live session down; `clearAuth` drops the identity and sends ONE request, `POST /api/auth/logout`. The client sends NO `DELETE /api/mls/push/unregister/:deviceId`: the revocation deletes the session in a transaction that also writes a `session_push_endings` row, and `SessionPushEndService` drains it against chat-delivery (the session's row, and the device's row when no live session is bound to it). History: the client call was first refused `HTTP 401` because it raced the revocation (Mi 9T, `1.6.7-alpha.3`; fixed 2026-11-08 by awaiting it before the revocation), then still `E [Push] FCM token deregistration refused: HTTP 401` at EVERY sign-out on the iPhone 12 (`1.8.4-alpha.1`, dev): the call carried the session context's `authToken`, set at login and never refreshed, while the 15-minute access token had rotated in `auth.ts` (edge log: the 401 came 11 minutes after the last refresh, the two sign-outs 1 and 3 minutes after a login answered 200). Two owners of one fact, one of them with a credential that can be stale - so the client's was removed rather than patched with a token read: a refresh at sign-out is refused by design (`_signOutGeneration`). The same applies on Android and desktop (the call was Tauri-only; the web never sent it). The server route stays for clients older than `1.8.4`. The latch `noteAccountErasedOnServer` that spared an account deletion the call went with it. Pinned by `signOutTimeline.test.ts` (socket, then exactly one request, no `/push/` call) and `auth.test.ts`. **The copy itself is gone (2026-12-07)**: `globalSession.authToken`, `setAuthToken`, the `MessagingContext` copy and the `authToken` prop chain (chat, posts, reels, comments) were deleted; the layout's "session established" gate reads `isLoggedIn && userId && !isOfflineSession`, and every media path asks `getToken` at the request. Pinned by `sessionTokenOwner.svelte.test.ts` (the session exposes no copy) and `PostMedia.loading.svelte.test.ts` (a card mounted with no token still downloads).

**One destination, one owner (2026-11-29).** A shared iPhone whose previous account signed out offline kept a row naming the install's APNs token and PushKit `voipToken`; when the next account signed in, that account's calls rang on the new account's screen (ids only, but it says who is being called - principle 1). `POST /mls/push/register` and `POST /mls/push/refresh-token` now delete other accounts' rows naming the same `token` or `voipToken` in the write's own transaction (`claimDestination`, served by migration 059's two indexes, the second partial), warn once per row (`took over a destination still listed for user=...`) and sweep the evicted device's push envelopes; the user's own rows under another `deviceId` are covered below. **Refused: ending the push of an idle-expired session.** The sweep (`deleteExpired`) drops a session after 30 idle days; queueing its push ending would silence a member who only reads previews for a month (principle 2), and the eviction already closes the shared-phone hole, so the sweep is unchanged. **Same account, rotated `deviceId` (2026-12-07).** A reinstall or a device-key reset mints a new `deviceId` and left the old row naming the same token (a push or a ring sent twice, or to a token FCM/APNs had retired). The same two doors now also delete THIS user's rows under another `deviceId` naming the same `token` or `voipToken` (`claimDestination`: the registering row is the only exclusion, so the allowlist is the token itself and the user's other devices, holding other tokens, stay), in the same transaction, warned as `the same user under device=...`. No migration: migration 059's indexes serve it. Pinned by `push.controller.register-session.spec.ts` and the PostgreSQL suite `059_push_token_destination_indexes.integration.spec.ts`.

**A reader that loses its session to a revocation stands down (2026-11-18).** `SeenHelps.#load` classifies by TYPE: `SessionExpiredError` (its subclass for a revoked device included) and `SignOutInProgressError` end the read at info level; the end has its own announcement and reaction (the logout or the full reset). Any other failure still logs `[seenHelps] reading the seen set failed` at error level.


**After any sign-out, the device stops being a push destination for the account that left - on
both sides, and neither depends on the other.**

**Server.** Every path in `AuthSessionsService` that deletes a session deliberately ends the push
registrations it leaves behind: `revoke` (the logout), `revokeOwned` (the owner revoking a device),
`revokeOthers`, and the replay that revokes in `rotate` - and so does the one deletion OUTSIDE it, a
restore consuming its key (`RestoreCredentialsService.consume`, cause `restored`), which ends the old
phone's session in its own transaction and enqueues through the same `SessionPushEndService.enqueue`
([account-restore](account-restore.md)). A new deletion of `auth_sessions` that skips the enqueue
leaves a sold or lost phone receiving the account's notifications. Three facts make it exact and
durable by construction:

- **The registration names its session.** An access token carries `sid`, the session it was minted
  for (`signAccessToken`); `/api/auth/verify` answers it as `X-Session-Id`, nginx forwards it on every
  authenticated location (and empties a client's own), and `POST /mls/push/register` stores it in
  `push_token."sessionId"` (chat-delivery migration 037) on every registration. A registration naming
  no session is refused, typed `400 SESSION_UNNAMED` (never a 401/403), since verify answers a token
  without the claim as anonymous (2026-11-17). A row written before the column, or before that
  refusal, holds NULL; there is no backfill, and `ifBoundTo=none` still reaches it.
- **The ending is part of the session's deletion.** The same transaction that deletes the session
  writes one `session_push_endings` row (core-service migration 016) for EVERY deliberately ended
  session, with the device it named or NULL (`DELETE ... RETURNING` for `revokeOthers`). A failure
  rolls both back.
- **One pass deletes exactly what the session left.** `DELETE /api/internal/push/users/:userId/
  sessions/:sessionId` deletes the row that session registered, on whatever device - a session that
  registered before `bindDevice` named its device is covered. When the session named a device, the
  pass first READS that device's binding (`GET /api/internal/push/users/:userId/devices/:deviceId`),
  then judges it in core-service: NULL, or a session absent from the live `auth_sessions`, is stale;
  the ending session itself, or a live session, is left. A stale binding is sent back as
  `?device=&ifBoundTo=<session|none>` and deleted only if the row still names it - so a re-sign-in
  that registers between the read and the delete changed the binding, and is never reached. A
  device whose earlier session died without an ending therefore loses that stale row with its
  current session's sign-out.

**A final pass, because a request can be in flight across the ending.** Since 2026-10-25 an access
token whose session has ended is answered anonymous at the verifier
([above](#an-access-token-is-only-as-alive-as-its-session-2026-10-25)), but a registration whose
`auth_request` answered just before the session's deletion committed still reaches chat-delivery
afterwards, carrying the ended session's id - and a node rolled out before that change does not check
at all. So a pass that succeeded before `endedAt + ACCESS_TOKEN_TTL_SECONDS +
CREDENTIAL_SKEW_SECONDS` keeps the row, due at that instant, and the row is deleted only after a pass
that STARTED after it - the account erasure's `afterSuccess` rule, a termination proved by the
token's own expiry. `SessionPushEndService` drains the outbox exactly as `AccountErasureService`
drains `account_erasure_jobs` ([account-erasure](account-erasure.md)): right after the commit,
unawaited - a slow chat-delivery never turns a logout into a refusal - and every 60 s, a claim under
`FOR UPDATE SKIP LOCKED` with a lease, `INTERNAL_SECRET` on each call. A 2xx (`removed: 0` included:
the second call of an idempotent end) advances the row as above; a 5xx or a transport failure keeps
it with its attempts and last error, retried with backoff (30 s doubling, 6 h cap) and logged at
ERROR with `[PUSH_SESSION_END]`, its attempts and its age; a 400 - an address chat-delivery refuses,
which no retry can change - is accused once at ERROR and the row dropped. `bindDevice` refuses any
device id outside `libs/contracts/device-id.json`, the pattern chat-delivery accepts, so a session
cannot name a device whose ending would be refused.

Deleting the `push_token` row removes the destination AND the push secret on it, so every
PushSecret-authenticated background path is refused from then on, and `refresh-token` only ever
updates a row, so nothing on the device can bring it back. `bindDevice`'s strays never record an
ending: they name the very device being bound, whose registration is the live session's.

**Device.** `clearAuth` - which every sign-out calls - runs `endPushRegistration`
(`PushNotificationService.ts`) whatever happened before: a dead credential, a refused network, no
registration marker in the tab, no app shell. Through `end_push_registration`
(`src-tauri/src/commands/push_registration.rs`) the OS token is deleted natively, the push secret
erased, `push_context.json` reduced to the device's identity (`userId`, `deviceId`, `locale` - an
allowlist), and the iOS extension's copies removed; a push still in flight is then dropped by the
native handlers instead of shown. The mechanism, and the two durable marks it leaves, are on
[mobile](frontend/mobile.md#a-sign-out-ends-this-devices-push-registration-2026-10-22).

**What each side guarantees on its own.** The device's deletion of its OS token makes FCM refuse
that token, and the dispatcher drops the row at the next send (`registration-token-not-registered`).
The server's deletion needs nothing from the device, and is recorded with the session's own
deletion: a chat-delivery that is down delays it, and a registration made with a still-valid access
token after the first pass is taken by the final one.

**Scope.** Every delete is keyed on the account, and then on the ending session or on a binding read
and judged stale, so it cannot reach another account's registration nor a live session's. A session
that EXPIRES (30 idle days, `deleteExpired`) is not a revocation and leaves the push registration as
it is - **decided by the user, 2026-10-23: only an explicit sign-out (or a revocation) ends it, never
an expiry alone**, so an idle phone keeps its notifications, as WhatsApp's does.

**The rolling deploy, and the order accepted (2026-10-23).** The release that brings this rolls
nginx, core-service and chat-delivery-service one at a time, with no shim between the old and new
shapes (a compatibility path would be a fallback). For the minutes the three disagree: an OLD
core-service calls the removed `devices/:deviceId` delete, chat-delivery answers 404, and that
session's server-side ending is lost (the device still deletes its own token); a NEW core-service
calling an OLD chat-delivery reaches routes that do not exist yet, so its rows stay queued and are
retried until it is deployed; an OLD nginx does not yet empty a client's own `X-Session-Id`, so a
registration in that window can carry a session id the client chose - for its own account only,
since the account comes from the verified token. That window is the order accepted.

## A dead session sends the user to `/login` carrying where they were going (2026-10-09)

A post push tapped from a KILLED app whose session had been deleted server-side landed on a bare
`/login` (Mi 9T, 2026-10-08): the deep link's `goto('/post/<id>')` ran the root layout's `load`, whose
refresh answered 401, and `handleSessionExpired` (`ChatBackgroundService`) then went to `/login`
without a `returnTo` - and while that navigation is in flight the page SHOWN is still `/`. The
handler now reads `navigating.to?.url` (else the current location) through `loginAfterSessionExpiry`
(`utils/internalPath.ts`, tested) BEFORE `clearAuth` awaits, so the same `returnTo` the layout's own
redirect would have built survives; the root and the sign-in pages stay bare. Source guard:
`sessionExpiredRelease.test.ts`. The hardware reading is [check H](device-checks-push.md#h-deep-link-from-an-os-notification-tap), step 4.

### Two ways that target was still lost (Mi 9T, 2026-11-15: 2 of 4 taps signed in to the wrong page)

- **The verdict before its handler (a race).** On a cold start the first refresh 401s before the shell
  registers `setSessionExpiredHandler`. `notifySessionExpired` used to `goto('/login')` bare as a
  fallback, and the late handler replayed from a location that was already `/login`, so `returnTo`
  was gone. Now the verdict is QUEUED with the page in flight, captured AT the verdict
  (`SessionExpiredTarget` in `stores/auth.ts`), and the app shell's handler (`handleSessionExpired`, the
  only reaction that also clears auth and the PIN modal) is handed it on registration (`navigating.to`, else the verdict's target, else the
  location). The fallback is deleted: a fallback is a signal, never a path. The two other bare
  `/login` jumps of the session composables (no `onSessionExpired` wired, a socket reconnect that met
  a dead session) go through `gotoLoginAfterExpiry` (`navigation/gotoLoginAfterExpiry.ts`, tested) and carry the
  target too; both it and the handler build the path with `loginAfterSessionExpiry`. Tests:
  `auth.test.ts` ("a verdict that arrives before its handler").
- **A login page already mounted.** A second redirect to `/login?returnTo=<new>` reuses the mounted
  `LoginPage`, which read `returnTo` once in `onMount` and signed in to the PREVIOUS page. It is now
  `$derived` from `page.url`, so the sign-in carries the url of the moment (still through
  `safeInternalPath`, the same-origin gate below). Test: `LoginPage.returnToFollowsUrl.svelte.test.ts`.

## A sign-out names who decided it (2026-11-15)

**Every `clearAuth` names its cause** (`SignOutCause`, `frontend/src/lib/stores/signOutCause.ts`: `chosen`,
`pin-gate`, `platform-gate`, `account-suspended`, `identity-split`, `account-deleted`, `session-expired`, `device-revoked`,
`account-deleted-in-another-tab`), printed on the `[A] clear (<cause>)` line and handed to the native
`end_push_registration`, whose first line is `[PushEnd] sign-out decided by: <cause>` - mapped in Rust onto the same closed list (`sign_out_cause_label`), anything else printing `unknown`, so the native log carries nothing a caller wrote. A label for the
log, never read to decide anything; a closed union so the compiler makes every exit name itself.

**Why the NATIVE line has to carry it.** A store build forwards no WebView console to logcat, so on a
phone the only sign-out lines a reader has without an inspector are the native ones (`[PushEnd]`,
`endForSignOut`, `[MLS] ending the native MLS session (sign-out...)`) - and they are the SAME for a
button somebody tapped and for a session the server ended. On the Mi 9T (`1.7.0-alpha.1`, dev,
2026-11-15) a reading filed "a page reload, then a tap on a bottom tab, signed the account out" (2 of
2) as a P2 and suspected a refresh rotated twice across the reload. Re-run with the console and the
network captured over CDP: the reload re-armed the PIN gate (the vault path off: `[PIN] No device key
in vault for this account - auto-login impossible`, by design - a new document holds no key), and the
gate's own "Se deconnecter" button is drawn at CSS 158-279 x 875-905, inside the "Discussions" tab's
218-327 x 873-921 underneath. The tap a minute later landed on it: `[AUTH] Sign-out from the PIN
gate`, the client's own `POST /api/auth/logout` answered 200, then MiConnect's end-session in the
in-app browser - which a dead session never opens (`leaveSignedOut` is for a sign-out somebody chose).
Every refresh across the reload answered 200; no request answered 401 or 403. The session rules held;
what was missing was a log that said so.

**The rig's lesson:** a phone tap goes through `cdp.mjs click`, which waits in `stablePoint` while its
target is covered and FAILS naming it as covered if it stays so - a bare `adb shell input tap` at a
tab's coordinates taps whatever is drawn there, and after a reload that is the PIN gate.

## "Stay signed in" on the PIN gate: ticked by default in the app, unticked on the web (owner, 2026-11-16)

**The decision.** The PIN gate's "Rester connecté sur cet appareil" box (`PinModal.svelte`,
`data-stay-signed-in`) opens, on an install that never recorded a choice, TICKED in the iOS,
Android and desktop app and UNTICKED in a browser tab (decision 24, answering a principle-1 review
note: a browser may be a shared computer, where a forgotten sign-out leaves the refresh cookie alive
and the PIN as the last barrier). The platform is `isTauriRuntime()`, the discriminator the rest of
the client already uses. Otherwise it shows the recorded choice - ticked or unticked. Ticked, the PIN submit keeps the device-key
vault in `localStorage` so a restart opens without the PIN; unticked, the vault is session-scoped and
every cold start asks for the PIN.

**Where it lives.** `pinGateStaySignedInDefault()` (`frontend/src/lib/utils/deviceKeyVault.ts`) is
what the box shows when the gate opens (`ChatBackgroundService.svelte`). It is NOT the mode:
`isDeviceKeyPersistenceEnabled()` still answers false until a choice is recorded, so nothing is
persisted because a box was drawn. Only a PIN submit records the choice (`setDeviceKeyPersistence`),
and it records it even when the mode does not change: before this, an unticked first submit wrote
nothing (the mode was already session-scoped), and the next gate in the app would have read that
absence as its ticked default. The Settings toggle (`SettingsSecuritySection.svelte`) shows the mode, so on an
install that has not passed the gate yet it reads off.

Tests: `deviceKeyVault.test.ts`, `pinGateStaySignedInDefault`.

## A passing-computer session ends its device (owner, 2026-12-03)

A web sign-in with « Ordinateur de passage » ticked opens a session with `visitor = true`: a 12-hour
lifetime counted from the sign-in that no refresh moves, a refresh cookie with no `Max-Age`, and an
ending that also retires the device the session is bound to, through the same outbox as the push ending
(unless another live session of the account is bound to that device). "Rester connecte" is never
offered there, and the browser erases the account's local copy - that account only - at the sign-out or
at the next refused refresh. The whole
chain: [visitor-sign-in](visitor-sign-in.md).

## Work a session's ending cancels says one line, never an error (web readings of 2026-12-04)

A session ending (expiry, a revoked device, a sign-out under way) is an OUTCOME the session store reports once. Background work it cancels (a presence beat, a post page's access token, an attached form's read) classifies it by the verdict the error CARRIES (`isSessionEnded` in `tokenVerdict.ts`, set at the throw by `SessionExpiredError`, its revocation subtype and `SignOutInProgressError`; never a name or a message) and says one `log` line instead of an error (the request itself is still sent); any other failure of the same work still accuses at `error`. `identity-split` is a defect, not an ending. A refused passing sign-in (`OidcSignInError`, `failure === 'visitor-refused'`) is a designed outcome already said at `warn` by `[VISITOR] passing sign-in refused`: the callback page shows the person's sentence and logs one `info` line, while `verifier-lost` and `code-refused` still log at `error`.

## A sign-out keeps "Rester connecte sur cet appareil", by design (2026-11-16)

**What a reading sees, and why it is not a defect.** With the box ticked (the app's default since the owner's
decision of 2026-11-16, [above](#stay-signed-in-on-the-pin-gate-ticked-by-default-in-the-app-unticked-on-the-web-owner-2026-11-16)), a member who signs OUT and signs back IN as the SAME account gets no PIN gate,
then or at the next cold start: `[PIN] Device key restored from PinVault - auto-login` on a vault
device, `[PIN] Stay signed in on a hardware-held key - keystore unlock, no prompt` on a phone whose key
is hardware-held. Read on the iPhone 12 (`1.7.0-alpha.5`, TestFlight) and earlier on the Mi 9T; the web
behaves the same (the slot lives in `localStorage`). This is the contract
([auth](frontend/modules/auth.md#one-sign-out-sent-two-logouts-and-the-vault-logged-the-user-back-in-during-it---fixed-2026-10-17):
"a deliberate sign-out keeps the vault slot... Only a NEW sign-in of the same account reopens it without
the PIN"), and the reasons are these:

- **The box is a property of the DEVICE, not of the session.** Its label says so ("sur cet appareil",
  "A reserver a un appareil personnel"): the member declared this device trusted to open their local
  state without the PIN. A sign-out ends the SESSION - server revocation, credentials, identity, push
  registration ([above](#a-session-that-ends-takes-its-devices-push-registration-with-it-2026-10-22)) -
  and keeps what the PIN protects ("deconnecter seulement, garder l'etat", the user's words for the
  PIN gate's exit, `handlePinSignOut`). Unticking the box, in Settings or at the PIN gate, is how a
  member withdraws that trust; it drops every slot (`setDeviceKeyPersistence`).
- **A signed-out device opens nothing by itself.** `clearAuth` drops the saved identity before its first
  `await`, so no unlock trigger fires and a cold start lands on `/login`
  ([durable-rules](durable-rules.md)). The slot is reached only after a NEW sign-in, which the server
  checks, and only by the account it names: the slot is bound to its account as AEAD additional data,
  and the hardware path reads that account's own at-rest marker and keystore alias
  ([the vault names its account](frontend/modules/auth.md#the-vault-names-its-account---fixed-2026-10-14)).
  An identity-provider sign-in is a stronger proof of the person than the local PIN it replaces.
- **On a hardware-held phone there is no key to drop.** The keystore entry IS the at-rest key that
  seals `mls.bin`, the messages and the caches, and the push reads it on a locked phone
  ([auth](frontend/modules/auth.md#where-the-key-lives)); deleting it at a sign-out would lose the local
  history, which a sign-out keeps on purpose. Only the device-wide flag could go, and it would take every
  other account's "Rester connecte" on the install with it.

**The boundary, stated so nobody rediscovers it.** The re-sign-in is a proof only while the
identity provider asks for one. A sign-out ends the MiConnect session too
([auth](frontend/modules/auth.md#signing-out-ends-the-miconnect-session-2026-10-14)); when that end is
logged as NOT done (`MiConnect session NOT ended (<reason>)`: offline, no id_token, an iOS sheet
cancelled), the next "Se connecter" may come back without a password, and the ticked box then opens the
local state with no factor beyond the device - which is exactly the trust the box declares. A member who
lends or leaves a device unticks the box. Making a sign-out also end "Rester connecte" would be a
product change (one more PIN entry after every sign-out, and on a hardware-held phone a flag shared by
every account), not a repair; it is the owner's to ask for.

## A return target is held to the page's origin (2026-10-28)

A `returnTo` or `redirect` query parameter is of unknown origin, and its consumers include a plain
`<a href>` as well as `goto` and the stored sign-in return. `safeInternalPath`
(`utils/internalPath.ts`) is the ONE gate. A target must start with `/` and, resolved by the URL
parser against a fixed reserved origin, keep that origin - for a value starting with `/` that is
the same as keeping the page's own, whatever the page. It is the parser's verdict, not a reading of
the first characters. Control characters (C0, DEL, C1), the line and paragraph separators and
backslashes are refused at any position, and a value that is not a string is refused. A refused
value falls back to the caller's default and logs its length, never the value. `gotoAppPath` holds
a full-page load to the page's origin a second time, at the load itself. Tests: `internalPath.test.ts` (the function) and
`routes/forms/create/page.backLink.svelte.test.ts` (a rendered link).

## A token that names another account than the local identity is refused (2026-10-10)

The MLS identity (`canari_saved_user`, the `userId` the WASM client is initialised with) comes from
local state; the session the server sees is the access token's `sub`. Two writers, nothing
comparing them: a bench phone ran with Alpha's identity and Delta's credential, the gateway
registered the socket as Delta carrying Alpha's device id, every send/history/seed request answered
`403 AUTHZ FAIL caller != requester`, and live frames were routed to an offline account.

**One comparison, where a token is obtained** (`_doRefresh` in `stores/auth.ts`, through
`checkTokenIdentity` in `stores/tokenIdentity.svelte.ts`, ids compared case-insensitively). With no
local id, or an unreadable token, there is nothing to compare and the token is used. On a mismatch:

- the token is **not published** (no memory copy, no `canari_ws_token` cookie) and the rotation is
  still persisted, so the sign-out that follows can revoke the session;
- the verdict is **latched** and `refresh()` throws `IdentitySplitError` without asking the server
  again (a request would only rotate the credential for the same verdict); `apiFetch` does not
  retry anonymously, the reconnect ladder stops, `loginImpl` stops, `promoteOfflineSession` stays
  offline, and the outbox's `canFlush` gate reads it;
- the console line **accuses** with both ids and nothing else (`IDENTITY SPLIT: ...`);
- **nothing is wiped.** The MLS state belongs to whoever signs in as the right account;
- `IdentitySplitOverlay` (mounted in the root layout) blocks the app with ONE action, the ordinary
  sign-out (`clearAuth()` then `/login`). `clearAuth` and a new OIDC callback lift the latch.

**A 403 on a send is an answer, classified at the throw.** `postApplicationMessage` raises
`SendForbiddenError` (an `ApiRefusalError`, status 403) for every 403 that is not
`sender_not_active`; the outbox reads the status from the type, keeps the entry (nothing the user
wrote is lost), parks it for that controller's life and logs it as an error. A restart earns one more
attempt per entry, a sign-in builds a new controller. A 5xx still climbs the backoff ladder. Tests:
`auth.test.ts`, `tokenIdentity.svelte.test.ts`, `mlsDeliveryApi.forbidden.test.ts`,
`outbox.test.ts`. HOW the split is produced is open: [backlog](backlog.md).

## Access tokens are signed with a private key (2026-12-24)

Owner, 2026-12-24: *"Cle publique / privee"*. The access token is ES256: **core-service alone holds the private key
and signs**, and media-service, chat-gateway and call-service (and core-service's own routes) verify with the public
key, so a break-in at a verifier can read a token and never mint one. The refresh token stays HS256 and core-service's
alone. Nothing changes for a person: an access token lives one hour, and during the rolling window (`open` until the
signer is deployed, then until `ACCESS_TOKEN_LEGACY_HS256_UNTIL`) every verifier still accepts a token signed the old
way, so nobody is signed out.
The enumeration of every verifier, the three-step rollout, the one-off key generation for the lead and the proof are in
[access token keys](access-token-keys.md); the dated shim in
[legacy-compatibility](legacy-compatibility.md#access-tokens-signed-hs256-2026-12-24-code-removed-from-2027-01-08).

## The avatar token

**A user's photo (`GET /api/users/:id/avatar`) is asked for by an `<img>` or a cache `fetch`, and
neither carries the access token** - an `<img>` cannot send a header, the refresh cookie is scoped to
`/api/auth`, and on `tauri://localhost` there is no cookie at all. So the viewer proves itself IN THE
URL, as `?t=<avatar token>`, decided owner 2026-11-02.

- **What it is.** `<sessionId>.<day>.<mac>`: the UTC day it was minted in (days since the epoch) and
  the base64url HMAC-SHA256 under `AVATAR_TOKEN_SECRET` of `avatar-v1|<sessionId>|<day>`
  (`apps/core-service/src/auth/avatar-token.ts`). Core mints it beside EVERY access token - the
  sign-in, a restore and every refresh (`avatar_token` in the body) - for the same session. It has
  exactly ONE spelling: a non-canonical last base64url character, or a day with a leading zero, is
  `malformed`.
- **What makes it valid is durable state, not the clock.** It is honoured only while the session it
  names is LIVE (`AuthSessionsService.isLiveSession`, the same row and the same two conditions as
  [an access token's liveness](#an-access-token-is-only-as-alive-as-its-session-2026-10-25)). Ending a
  session deletes its row, and every avatar URL minted for it is refused at its next request.
- **The day bucket is a cache-friendliness choice, NOT a termination proof.** It keeps one URL per
  face per day, so the browser's HTTP cache and its ETag revalidation keep working. The day TRAVELS
  IN THE TOKEN: core checks the MAC over the day the token names, then honours yesterday, today and
  tomorrow by its own clock (midnight, and a clock a little ahead, refuse nothing). A genuine token of
  another day is `stale`, a forged one `bad-signature` - two reasons in the log, never one. The client
  reads the day too, and does not send a token older than yesterday (a session that has not
  refreshed for a day): it loads the face unsigned until the next refresh rather than earning a 403
  and initials.
- **A face refused while unsigned is retried once, on the adoption of a token** (client half of
  phase 2, `userAvatarCache.ts`). A `403` on a request built with no token (cold start, or a token
  older than yesterday) is not an answer about the face: the load parks on `nextAvatarTokenChange()`
  and, when `setAvatarToken` adopts a token, asks again ONCE, signed. Never a clock; one retry per
  adoption (the retry is flagged and never parks again; the waiter list is emptied at each change);
  a session that never adopts a token keeps the initials and asks nobody; a sign-out (even with no token held) wakes it with no
  retry. One accusing warn per episode (first unsigned 403 until the next adoption), the per-face lines
  at debug. The parked promise is shared, and each mount of that face (`Avatar.svelte`) adds one
  `then` and one `finally` closure to it until it settles: bounded by the mounts in the window, freed
  at the adoption or sign-out, and a cancelled mount's closure does nothing. A signed `403` is a refused token and is not retried, only warned. The token is never persisted.
- **Phase 2 is a switch, off by default (`AVATAR_REFUSE_UNSIGNED`, core-service, a GitHub variable per
  environment).** Only `1` refuses a request carrying no token: a bodyless `403`, `no-store`, logged
  `outcome=refused access=unsigned via= origin=` and still counted as `unsigned`, so the measurement
  keeps seeing the residue. Every other answer to a VIEWER is then `private` instead of `public`: an
  edge entry would outlive the session behind its URL, and the URL carries one viewer's token, so
  sharing it saves nothing. A service's answer stays `public` (the anonymous public roster forwards it).
  Unset, nothing changes. A link card builds its photo URL at the draw and rebuilds it at a token
  adoption. Accepted: a card drawn before the token costs one extra signed request at the adoption.
  Accepted: that wait is one-shot, so on a skewed clock, where the adopted token already reads as too
  old to send, the card keeps its unsigned URL until it is drawn again. The carte poster, the trombinoscope print, the mail notification icon and the
  `Avatar.svelte` fallback have no retry on a `403`, and rely on a token being held by then.
- **Its cost is a cold face once a day, from phase 1 on.** The token is a pure function of (session,
  UTC day) - every refresh of the day answers the same one - but it differs per viewer and per day,
  so each viewer's first load of each face each day misses the edge and the browser cache. The Mi 9T
  community-open reading with cold avatars is owed BEFORE the phase-2 stable (phase 1 shipped in v1.6.3)
  ([backlog](backlog.d/avatars-and-media-credentials.md#the-cold-avatar-cost)).
- **Who is exempt: a service, by credential.** chat-delivery's notification face
  (`GET /api/mls/push/avatar/:id`) and social-service's public roster relay ask core on behalf of a
  caller they authenticated themselves, with `x-internal-secret` - the credential every
  service-to-service call to core already carries ([api-surface](protocols/api-surface.md#internal-cross-service-calls)).
  The exemption is that credential, never a network position.
- **Every answer to a wrong credential is a bodyless `403`, `no-store`**: a malformed token, a
  forged one, a stale one, one of an ended session, a wrong internal secret. The client says a 403
  at `warn`, since a token too old to be honoured is never sent.
  Bodyless for the reason every non-image answer of that route is
  ([core-service](services/core-service-avatars.md#the-proxy)). A session store that does not answer
  is a bodyless `503`, never a verdict.
- **The phase-2 gate is read from a table, not a log.** The route counts every request by (UTC day, access, and via/origin when unsigned) in memory and adds it to `avatar_access_daily` every minute and at shutdown (additive rows, no user id; migration 052, `avatar-access-daily.service.ts`). `tools/read-only-sql/avatar-unsigned-streak.sql` reads the streak of completed days under 1 % (7 opens the gate) and flags any `via=direct` day ([backlog](backlog.d/avatars-and-media-credentials.md#the-measurement-that-lifts-the-gate-owner-2026-11-03)).
- **The cold-start gap is decided (2026-12-24): faces wait for the first refresh answer, the token is never persisted.** The client retries an unsigned `403` once, on token adoption, never on a clock ([backlog](backlog.d/avatars-and-media-credentials.md#the-cold-start-no-token-until-the-first-refresh)).
- **The rollout has two phases and no date.** Phase 1: clients send the token, and
  a request carrying none is still answered, its one `[AVATAR]` line saying `access=unsigned
  via=<nginx|direct> origin=<native|web|none>` - the evidence that separates an old build from a
  builder that bypasses the helper or a service missing its secret. Phase 2 (the switch above) refuses
  it; the lead turns it on once that count says the old builds are gone
  ([backlog](backlog.d/avatars-and-media-credentials.md#p2---signed-avatar-urls-phase-2-is-built-behind-avatar_refuse_unsigned-off-until-the-measurement-says-the-old-builds-are-gone)).
- **One client builder, and every cache keyed by the PERSON.** `avatarUrl(userId)`
  (`frontend/src/lib/utils/avatarUrl.ts`) is the only place the URL is built; the token is in memory
  only, adopted by `auth.ts` with the access token and dropped at a sign-out or a proven-dead session
  (a transport failure keeps it). `userAvatarCache.ts` keys its blobs, its in-flight loads and its
  known absences by user id and builds the URL at the request, so a token that rotates never splits
  one face in two. `avatarUrl.test.ts` fails if a raw `/api/users/${id}/avatar` builder reappears in
  `frontend/src`.
- **Pinned by** `avatar-access.spec.ts` and `users.avatar-log.spec.ts` (core: current and previous
  day, an older day, an ended session, a tampered token, another session's mac, the internal
  exemption, the phase-1 count, and the phase-2 refusal behind its switch), `push.controller.avatar.spec.ts` (chat-delivery sends its secret),
  `avatarUrl.test.ts` and `userAvatarCache.test.ts` (client).

## The sign-in handoff to the MiConnect sites (2026-11-08)

**Canari, signed in, opens a sibling site that signs in through MiConnect (MiGallery first, then Sky
and Le Cercle) already signed in**, instead of the site asking for a MiConnect login the browser has
long forgotten. Decided by the owner on 2026-11-07; the design, the threats and the per-site work
are in [the design note](backlog.d/ecosystem-sign-in-handoff-sky-cercle-migallery.md#p2---one-tap-from-canari-signs-the-user-into-its-miconnect-sites-and-migallerys-notifications-go-through-canari-owner-2026-11-07-decided-canaris-half-of-the-handoff-built-2026-11-08-migallerys-flag-on-2026-11-14-le-cercles-and-skys-2026-12-03),
which also holds **the contract a site implements**. This section is what Canari does.

- **The mint.** `POST /api/auth/handoff { aud, dest }` -> `{ url, expiresInSeconds }` on
  core-service (`auth/handoff/handoff.service.ts`, the route in `auth.controller.ts`). It needs a
  LIVE access token (`requireAccessToken`, [the session's liveness](#an-access-token-is-only-as-alive-as-its-session-2026-10-25)
  included), so an ended Canari session mints nothing, and neither does a sid-less token, which names no
  session at all; the subject is the token's, never the body's. Throttled per account (20 a minute). One audit line per mint,
  `[HANDOFF] minted aud=<site> user=<sub> jti=<jti> dest=<pattern>`, and **the token itself is never
  logged**.
- **The token.** A compact JWS, `ES256`, header `typ: canari-handoff+jwt` and `kid` (RFC 7638),
  payload `iss` (the origin of `FRONTEND_URL`'s first entry), `aud` (the site id), `sub` (the
  MiConnect sub, which IS `users.id`), `jti` (128 random bits), `iat`, `exp = iat + 60`, `dest` (a
  path). Its own key, `HANDOFF_SIGNING_KEY`, never `JWT_SECRET`: a separate key and an explicit type
  keep it from ever being taken for an access token (see [Keys](#keys)). Sub only: no claim
  rides in it (the design note's `preview_user` read is not wired).
- **MiConnect still decides who enters (F3-bound, 2026-11-11).** Before signing, the mint asks
  MiConnect, through the READ-ONLY service account `miconnect-canari-handoff-reader`
  (`infrastructure/authentik/blueprints/55-handoff-reader.yaml`, token `MICONNECT_READER_TOKEN`),
  the INPUTS of the target application's access decision (`auth/handoff/handoff-access.ts`,
  `miconnect-reader.client.ts`): the account by `users.miconnect_uuid` must be active, the
  application (`miconnectApplication` in the registry) must have no enabled policy binding - nor
  its provider's authentication and authorization flows, nor any stage binding of them - the
  MiConnect user's `uid` must be the account's own id (the OIDC `sub`), the authorization flow must
  ask no more than a signed-in user, and the tenant flag `core_default_app_access` must not be false (unset is authentik's default, true).
  That is exactly when authentik's `check_access` answers passing; `check_access?for_user` itself
  cannot be asked, because authentik 2026.8 honours `for_user` for a superuser only. A bound
  application is REFUSED, never evaluated in Canari - except the bindings on an ALLOWLIST of policy,
  stage, group and application names (`miconnect-reader.client.ts`), each answered from what the
  reader reads: the two bindings of the terms-of-use flow (`miconnect-authorization`), from the
  person's `cgu_version` ([authentik](infrastructure/authentik-terms-of-use.md));
  and since `1.8.0` the Alumni rule (D42-D44, lead 2026-11-23): on the same flow the link step's
  reminder (skippable, so it never stops a mint) and its block, and on MiGallery and Le Cercle the
  gate in its exact shape (engine mode `any`, the policy `miconnect-access-window-post-or-cotisant`
  and the group `acces-<app>`, nothing else). Those two are answered by `alumni-access.ts` from the
  profile's cursus and posts, `attributes.alumni`, the user's direct groups and, only when it can
  change the answer, whether an Alumni user-source connection exists. **Why a second implementation
  of the rule:** the same as for the terms - authentik answers `check_access?for_user` for a
  superuser only. **Why it cannot drift:** `libs/contracts/alumni-access.json` holds the constants
  and a case table that BOTH run - `alumni-access.spec.ts` here, and `test-consent-flow.py` through
  the real flow and policy engine - with a case on each side of every date constant. A membership
  inherited through a child group is not read; such a person is refused, and MiConnect, which
  reads it, lets them in through the plain open. Refusals are typed and logged
  `[HANDOFF] refused class=<class> aud=<site> user=<sub>`: `not_linked`, `unknown_miconnect_user`,
  `inactive`, `identity_mismatch`, `policy_bound`, `flow_restricted`, `default_access_off` (403
  `HANDOFF_ACCESS_REFUSED`, at warn); `terms_not_accepted`, `alumni_link_required`,
  `alumni_cotisant_required` - a page MiConnect shows the person first, the terms, the Alumni link
  step or why the Alumni gate stops them - each with its OWN 403 code
  (`HANDOFF_TERMS_NOT_ACCEPTED`, `HANDOFF_ALUMNI_LINK_REQUIRED`, `HANDOFF_ALUMNI_COTISANT_REQUIRED`)
  at info on both sides: the client opens the site THROUGH ITS MICONNECT SIGN-IN ENTRY, returning
  to the destination (owner, 2026-11-25, below), which is that person's PRIMARY path, not a
  fallback; and
  `miconnect_not_configured`, `miconnect_unreachable`, `miconnect_refused` (503
  `HANDOFF_MICONNECT_UNAVAILABLE`, at error) - a MiConnect failure never mints. **The watch:** each
  boot logs one `[HANDOFF_ACCESS]` line per handoff application, at warn when it has gained a
  binding outside the allowlist (its handoff is then refused until authentik can answer for a
  non-superuser), at log when its bindings are all allowlisted, naming what they ask. The
  account's real API is proven in CI by `test-handoff-reader.py` (reads work - a user's group names,
  their Alumni connection, the names on every allowlisted binding; a binding added later on the
  application, a flow or a stage is seen; another application, any write, any binding change, a
  connection change and a group change are refused). Production only: dev holds no reader token and refuses
  `miconnect_not_configured`, by design.
- **The registry is closed and server-side.** `libs/contracts/ecosystem-sites.json`, copied by
  core-service (`handoff-sites.ts`) and by the client (`ecosystemSites.ts`), each asserting its copy
  equals the file. The client names a site by id; **core-service composes the URL**
  (`<origin>/auth/handoff#<token>`), so the route is no open redirect. `dest` must equal one path
  of the site's allowlist exactly (`{uuid}` one lowercase UUID segment; no query, no fragment, no
  normalisation) - one rule in two byte-identical files, `handoff-dest.ts` here and the client's `handoffDest.ts`
  (a declared duplicate), its cases in `libs/contracts/handoff-dest.cases.json`, run by both sides' specs.
  The audit line names the dest by its allowlist pattern (`/albums/{uuid}`), never by an album id.
  Each MiConnect site also declares its own sign-in entry, `signIn: { path, returnParam }`
  (MiGallery `/api/auth/login` reading `redirectTo`; Sky and Le Cercle `/auth/login`, reading no
  return path). A site is minted for only while its `handoff` flag is true; **MiGallery's is true since 2026-11-14, Le Cercle's and Sky's
  since 2026-12-03, Portail-etu's is false** (it signs in through nothing). A flag goes on only when core-service runs MiConnect's access check at mint (F3-bound,
  above - without it a handoff bypasses MiConnect's decisions), the site's provider `sub_mode` was read as `hashed_user_id`, and the site's
  redemption is live with handoff sessions MARKED and stepped up through a MiConnect sign-in before
  any state-changing action - the answer to login CSRF ([the design note](backlog.d/ecosystem-sign-in-handoff-sky-cercle-migallery.md#p2---one-tap-from-canari-signs-the-user-into-its-miconnect-sites-and-migallerys-notifications-go-through-canari-owner-2026-11-07-decided-canaris-half-of-the-handoff-built-2026-11-08-migallerys-flag-on-2026-11-14-le-cercles-and-skys-2026-12-03),
  sections 0 and 3.7).
- **The fragment.** The token rides after `#`, which no browser sends to a server, so it stays out
  of every access log and `Referer`. The site's landing page removes it at once and redeems it with
  a same-origin POST.
- **The JWKS.** `GET /api/auth/handoff/jwks`, public, `Cache-Control: public, max-age=60`. A site
  refetches on an unknown `kid`. **A rotation is a hard cut at Canari** (one variable, no "previous
  key", the rule of [Keys](#keys)): the tokens of the last 60 s are refused `invalid` and the user
  taps again. **At a site it is bounded by its cache**: each site sets `cacheMaxAge` to 60-120 s, so
  a rotated-out key verifies for two minutes at most; after a compromise the operator also restarts
  each site right after the deploy.
- **Fails closed.** No key: `HANDOFF_NOT_OFFERED` (404) on both routes, said once at boot. A key
  that is set but unreadable (a PEM, another curve, garbage), or no issuer: said at `error` at boot,
  closed, never weaker. Dev holds no key (manifest `silent`) until a site test instance trusts dev's
  issuer: a dev token would be `wrong_issuer` at every production site.
- **Single use is the SITE's.** Canari's mint is stateless; the site's ledger (`jti` as a primary
  key, the INSERT is the decision) is where a replay lands, so the site owns it.
- **The tap route.** A push can open a site through `/ecosystem/<site>?dest=` (the MiGallery new-photos notice), the site and the path read through the same registry allowlist ([migallery-notices](migallery-notices.md#the-tap-route-2026-12-27)).
- **The client: one opener.** `openEcosystemSite(id, dest)` (`frontend/src/lib/navigation/openEcosystemSite.ts`)
  is the only place a sibling site is opened: the launcher (`EcosystemLauncher.svelte`), the
  profile-photo button and the profile-photo prompt (`profilePhotoLink.ts`). A flagged site mints
  then opens the URL: the system browser on the native shells, on the web a tab opened `about:blank`
  in the click itself (a popup blocker drops a window opened after an `await`), cut from its opener,
  then pointed at the URL. **A site without the flag is opened plainly**, today's behaviour. **A
  refused or failed mint opens the site plainly and says so at `warn` with its class** (the code and
  status, or the error's name): the primary path failed. **A refusal that is a page MiConnect must
  show the person first** (`HANDOFF_TERMS_NOT_ACCEPTED`, `HANDOFF_ALUMNI_LINK_REQUIRED`,
  `HANDOFF_ALUMNI_COTISANT_REQUIRED`) **opens the site's sign-in entry
  instead** (`signInSiteUrl`), with the destination as the return path only when the site reads
  one, it is not the home, and it is on the site's `dests`: the person sees MiConnect's page once
  and lands signed in where they were going (owner, 2026-11-25; before, 21 of 27 production mints
  in four hours landed signed out after the terms of 2026-11-24). Said at info. `HANDOFF_NOT_OFFERED` is the estate's
  configured state and is said once at info. A minted URL not on the site's origin is refused
  (`HandoffUrlMismatchError`). The launcher's anchors carry `data-ecosystem-site`, which the global
  link handler leaves to their own `onclick`. **A link inside a message or a post is handed off
  only when it names a flagged site and a path of its `dests`** (owner, 2026-11-25):
  `openExternal`, which every path opening a written link funnels through (the Tauri capture
  listener, `AppLink` in message and post text and GIFs, `LinkPreviewCard`, the conversation's
  shared-links tab), runs its Safe Browsing gate, then `openEcosystemSiteLink`, which matches with
  `ecosystemSiteLink` - the exact origin, no query, no fragment, no credentials, the normalised
  path on the allowlist - and otherwise opens the link as before. Why a link someone else wrote may
  do this, and why it cannot leak the token: [the design note, section 3.7](backlog.d/ecosystem-sign-in-handoff-sky-cercle-migallery.md#p2---one-tap-from-canari-signs-the-user-into-its-miconnect-sites-and-migallerys-notifications-go-through-canari-owner-2026-11-07-decided-canaris-half-of-the-handoff-built-2026-11-08-migallerys-flag-on-2026-11-14-le-cercles-and-skys-2026-12-03).
- **Pinned by** `handoff.service.spec.ts` (the mint, refusals, fail-closed, the audit line, the token
  in no log line), `handoff-redeem.contract.spec.ts` (a reference verifier, the contract's steps in
  order, run over the vectors `libs/contracts/handoff-token.cases.json` and over minted tokens:
  single use, replay, expiry, audience, a forged `sub`, another issuer, another key),
  `auth.controller.handoff.spec.ts` (a live session only, the body's `sub` ignored, the JWKS),
  `handoff-sites.spec.ts` and `ecosystemSites.test.ts` (the contract file, `signIn` included, and
  the dest cases; `ecosystemSiteLink`'s matched and unmatched links), `openEcosystemSite.test.ts`
  (flagged, unflagged, refused, transport failure, foreign URL, not offered, the web tab, each
  refusal class to the sign-in entry or the plain open, a return path off the allowlist never
  passed, message links matched and not, and a scan that fails if any module but
  `ecosystemSites.ts` writes a registered origin), `openExternal.test.ts` (the gate runs before the
  handoff, a refused link never reaches it). The vectors are
  written by `bun tools/handoff-vectors/generate.ts` with core-service's own signing code.

## Keys

- **An empty key can fail OPEN or CLOSED and you cannot guess which.** `crypto.createHmac('sha256','')`
  signs happily, so anyone can forge; jose refuses a zero-length key. Decide explicitly rather than
  inheriting whichever behaviour the library happens to have.
- `TextEncoder().encode(undefined)` is NOT the key `"undefined"` - the WebIDL default makes it ZERO
  bytes. It only fails open where the value is STRINGIFIED first, because `"undefined"` is a valid
  9-byte key.
- **One key signing two token KINDS means each verifier must check the kind.** A refresh token
  verifies wherever an access token does, so without a `type` guard it authenticates its holder for
  30 days.
- **Never `JWT_OLD_SECRET`.** Its second step - removing the old value - is invisible and never
  taken, and it is backwards for the case you rotate in. Rotating the signing secret is the hard cut;
  the everyday lever is the session row.

## The native refresh credential could live in the platform keychain, on both platforms (2026-08-27)

Not a defect, a strict improvement deliberately not bundled with the fix that needed shipping; the open line is in [backlog](backlog.md). Today the credential sits in a file inside the app sandbox - the Chromium cookie file on Android, a `@tauri-apps/plugin-store` file on `tauri://localhost` (see the credential section above). Both are protected by the OS at the container level and neither is encrypted as a secret. iOS Keychain and Android Keystore / `EncryptedSharedPreferences` are better, and the same argument applies to each.

**What blocks it from being trivial**: `patches/tauri-plugin-keystore` already reaches the iOS keychain, but builds `SecAccessControlCreateWithFlags` with BIOMETRIC flags because it guards the MLS device key - reading it raises Face ID, which cannot sit in front of every cold start. It needs a second, non-biometric command in the vendored plugin (`kSecAttrAccessibleAfterFirstUnlock`), Kotlin parity so the Android build still links, a permission entry and an iOS build to verify - none of it measurable from a workstation. **Do not start it as a security fix**: the current posture is the one Android has always had and the user has accepted; do it when native work is happening anyway.

## Impersonation

**It belongs in the session ROW, never in a second cookie.** A parallel credential outlives the logout
of the first, and nothing can then prove who really acted.

Authorise STARTING one on the effective user and STOPPING one on the real user - that split is the
design. An audit trail names the account that ACTED, so it reads the real user, not the worn identity.

## Implementation traps

- A SvelteKit `redirect()` is not an `Error`, so `catch (e) { if (e instanceof Error) ... }` swallows
  it and answers 500 on a handler that worked. Throw redirects OUTSIDE the try.
- An id generated by the DB drags an extension in (`uuid_generate_v4()` needs `uuid-ossp`), so TypeORM
  `synchronize` in dev and the prod migration stop describing the same table. Generate it in Node.
- **Take the client IP from the LAST `X-Forwarded-For` entry.** nginx APPENDS the connecting address
  to whatever the client sent, so the head of the list is attacker-controlled.
- **An upload that meets a 401 refreshes and retries ONCE; it never ends the session.** The media
  upload takes a token its caller read BEFORE a long encryption, so a 401 is usually a stale copy.
  `fetchUpload` in `frontend/src/lib/media.ts` (every `MediaService` upload route) obeys the one rule
  below. Prod 2026-10-06: 9 `POST /api/media/upload` 401 in 30 h from a web client, each followed by
  logout and sign-in. The salon branch's stale `ctx.authToken` copy (#1472) and the post forms (#1477)
  fixed WHO hands the token; this fixes the token expiring between the hand-over and the request, for
  every caller including reels and avatars. Test: `media.uploadRefreshRetry.test.ts`.

## A 401 renews the token and sends the same request once - one rule, every caller

**The pending pull's two edges (2026-11-23).** A non-2xx page ends the pull with a typed `PendingPullIncompleteError` (status, origin), and a page of one row that never arrives - the page-halving ladder run out - with a typed `PendingPageNeverArrivedError`; neither is ever a return that reads as a drained mailbox. `BaseMlsService` logs the first as a warn and the second as an error, leaves the mailbox flag unset, and - **the failed pull being the proof** - settles every drain wait on that event with `MailboxListingIncompleteError`. So does EVERY other ending that did not empty the mailbox, at its own level: a deadline (a token renewal's included) or a transport failure while the gateway socket stays open at warn, an unclassified throw at error; only a revoked device's pull settles nothing (its backlog is deleted and the wipe follows). each `whenGroupDrained` waiter is rejected, and so is the initial drain while no complete pull has resolved it (a fresh one takes its place, so `whenDistributionEpochSettled` rejects the same way). Waiting for "the next pull" instead was a wait on nothing: a quiet account whose history service answers 502 while the gateway stays up may see no pull for hours. Each caller says what an unknown mailbox means for it ([channel-encryption 4.5](protocols/channel-encryption.md#45-a-missing-seed-is-requested-and-said-out-loud)): a salon page decodes now (`pull-incomplete`); the epoch check, the seed and history asks, an admission rebuilt after a refused Add and a group-name statement or owed answer DEFER to the next complete pull (`untilListedWhole`, one line per deferral); the admission observation and the parked asks are armed again, never dropped. A wait registered after the settlement is settled by the next pull's end, whichever way it ends; the NEXT LIVE FRAME is one more trigger for that pull (`pullIncompleteOwed`), beside the reconnect's and any barrier's (`BaseMlsService.incompletePull.test.ts`). A resend after a 401 that stalls is tagged at its send and goes down the same page-halving ladder as the first ask, while a failed renewal is still thrown as itself and never halved (`mlsDeliveryApi.renewOn401.test.ts`).

ONE implementation, `frontend/src/lib/utils/renewOn401.ts`. On a 401 to a request that carried a
bearer: use the token in memory if another caller already renewed it (the single flight only joins a
refresh while it is PENDING), else renew through `refresh()`; send the SAME request once more; release
each unread 401 body (`plugin-http` holds the connection until then). The renewal is BOUNDED by the
request it serves - it is raced against the caller's signal, so a deadline (`trackedFetch`) ends the
request at the deadline, as a `RequestDeadlineError`, while a renewal error that settles in time
reaches the caller as itself. What the renewal threw is rethrown as it came - a dead cookie
(`SessionExpiredError`), a refresh answered 5xx (`RefreshFailedError`), a refresh that reached nobody
(a transport failure, never a logout) - unless the caller types it (`renewalFailed`): the MLS delivery
API turns the two that say only "no new token now" (`RefreshFailedError`, a transport failure) into
`DeliveryRenewalFailedError`, a 401 refusal, because the server DID answer and the request did nothing.
Read as "no answer", a commit used to be resubmitted into the same 401 and kept as unknown.

Two more guards, both decided on durable state, never a clock:
- **A renewed token the guard refused is never renewed again** (`RefusedRenewedToken`, the latest one
  latched per delivery API, replaced by any other token). A later 401 on that same token answers
  `DeliveryRefusedRenewedTokenError` at once: a guard refusing every renewed token would otherwise rotate
  the session once per request.
- **A request is never resent as another account.** When the refused token and the one to resend with
  both decode to a `sub` and the two differ (a sign-in to another account landed in between), the
  request is not sent again: `TokenAccountChangedError`, typed, not a logout.

**What a 401 on the RENEWED token means is the caller's to say, because it depends on whose guard
answered.** `apiFetch` and the media upload answer `SessionExpiredError`: core's guard IS the session
authority. The MLS delivery API answers `DeliveryRefusedRenewedTokenError` (an `ApiRefusalError`, status
401) - a failed request, NEVER a logout. `refresh()` has just proven the session alive, and the delivery
guard also answers 401 for its own faults (an internal shared secret unset, an internal signature
refused). A logout there would have reached the login's catch (`sessionAuth.ts`, which forgets the user
and clears the restore key on `SessionExpiredError`) through the unguarded delivery steps of
`syncConnectionAfterWsOpen` - the KeyPackage publication itself catches its failure.

**The premise that makes the resend safe is a fact of today's servers, not of HTTP.** On `/api/mls/*`
every 401 comes from the guard, before any handler. Social-service's handler-level 401s are
authentication only (its authorization refusals are 403s); a handler-level 401 added under `/api/mls`
would turn a commit's resend into a second submission (the gate would still answer it `duplicate`).
What each server answers a 401 for is below.

`MlsDeliveryApi` builds its own headers on an injected `fetch` (Tauri passes `plugin-http`) and takes
the rule as a `fetch` decorator, `renewingOn401`, applied once in its constructor
(`productionDeliveryApi`, the one construction that ships, pinned by its test). It covers every route
of that class through the injected `fetch`, except the pending pull, which applies the rule itself
(`resendAfter401`) OUTSIDE its page-halving ladder: a slow renewal is not a silent page, and a failed
one is thrown as itself rather than halved. Outside the rule: the delivery keepalive POST
(`deliveryKeepalivePost`, `null` on any failure) and the ACK queue (`ackMessagesWithRetry`, its own
ladder); and every request that still sends a raw bearer without either wrapper -
`ChatBackgroundService`, the fetches of `sessionAuth.ts`, `PushNotificationService`, `mediaBlobCache`,
`segmentedMediaReader`, `mediaTouch`, and the direct fetches of the associations and forms modules.

The MLS delivery API had no rule until 2026-10-25: a commit answered 401 ended an Add with the group at
its old epoch (TOK-1; what the commit gate makes of each outcome is in
[mls-protocol](protocols/mls-protocol.md)). Tests: `renewOn401.test.ts`,
`mlsDeliveryApi.renewOn401.test.ts`, `productionDeliveryApi.test.ts`, `apiFetch.test.ts`.

**What answers a 401 on the servers (2026-11-11, review of #2420).** An unset secret is the
service's own fault, read as "retry later": it answers a 500 logged at ERROR, never a 401, and the
three header guards ask it FIRST, so a request with no header gets the same 500 - in
chat-delivery's `HeaderAuthGuard` (`header-auth.guard.spec.ts`), the `NginxAuthGuard` of core- and
social-service (`nginx-auth.guard.spec.ts`, 2026-11-12) and media-service's bearer check on an unset
`JWT_SECRET` (`media.controller.verify-token.spec.ts`). An internal token that does not
verify stays a 401 on purpose: the guard cannot tell an nginx fault from a caller that reached the
container with forged headers, and the forged call is the one the 401 must answer. Social-service's
two remaining `UnauthorizedException`s are authentication (no user on a feed that needs one, no user
on a manage action); its authorization refusals are 403s (`refuseModeration`).


### One tap is one open: the handoff has an in-flight guard (owner's log of 2026-11-27, 1.8.4)

A link to a MiGallery album in a message reaches `openEcosystemSite` through `openEcosystemSiteLink`.
The mint takes seconds on a slow link and nothing on screen answered the tap meanwhile, so the same
link was tapped three times in four seconds: three `POST /api/auth/handoff` and three system-browser
launches, and the app then ended (the next start logged `the previous session ended while on screen`).
**What killed the app is NOT established**: the marker says the process died IN FRONT, which does not
fit Android reclaiming a backgrounded app, and the log cannot say more. The tap-triple is the proven
defect and is removed; whether it was the trigger is for the next log to say - the cause is owed by
[the exit-reason line](frontend/mobile.md#how-the-last-process-ended-is-written-at-the-next-start), written at the next start since 1.8.4.

The opener keeps the opens whose mint has not settled (`opening`, keyed site + destination): a second
tap on the SAME open is dropped with one info line, and the key is released only when the open has
settled - the mint AND the system opener's promise - success or failure. State, never a clock: nothing
expires, so a retry after a failed mint is immediate. The tap is acknowledged by a toast
(`ecosystem_site_opening`) driven by the same set, so the reader sees it was taken.
