# The mail client's transport - as built, lot 1

**What this page is.** The design of the school mailbox in Canari is [mail-client](mail-client.md)
(decisions D1-D12, shipped in the same pull request as lot 1). This page is what lot 1 BUILT of it:
the pipe that carries bytes from a Canari client to `partage.emse.fr` and back, with TLS ended IN THE
CLIENT (D3), so no Canari server stores a mail password, a session token or a message, and the relay
carries ciphertext only; and who may use it (D1). On the web the page that handles the password is
served by our server, so a compromise of it could capture passwords as they are typed: the threat
model is written in [mail-client](mail-client.md#what-it-is-and-for-whom), principle 1. **Nothing
in lot 1 is visible to a user**: no tab, no string, no route a page calls. Lot 2 builds the session
on top of it.

```
  web page                                          Tauri app (desktop, Android, iOS)
  ZimbraSoapClient   (JSON SOAP, frontend/src/lib/mail/soapClient.ts)
  Http1Connection    (HTTP/1.1 keep-alive on BYTES, http1.ts)
  TlsConnection      (rustls in WASM, tlsConnection.ts + frontend/mail-tls)
        |                                                 |
  relayTransport (WebSocket)                    tauriSocketTransport (native TCP)
        |                                                 |
  nginx /api/mail/relay -> chat-gateway          mail_socket.rs, ONE compile-time host:port
  (blind relay, ONE upstream)                             |
        +--------------------> partage.emse.fr:443 <------+
```

## The TLS client (`frontend/mail-tls`)

A sans-IO rustls `ClientConnection`, wrapped for wasm-bindgen (`src/wasm.rs`, `MailTlsClient`) and
usable natively as a plain Rust library (`src/lib.rs`, `MailTls`). The page feeds it what the
transport received (`feedCiphertext`), sends what it owes (`takeCiphertext`), and reads and writes
plaintext. It knows ONE name, `partage.emse.fr` (`SERVER_NAME`): the certificate must carry it, and
the ClientHello's SNI names it. A failure is TYPED at the throw, as `kind` on the error -
`certificate`, `peer_alert`, `incompatible`, `protocol`, `closed` - and the TypeScript side reads the
kind, never the message (`asMailTlsError`; anything else is `internal`). The rustls errors are
classified by VARIANT (`From<rustls::Error>`): an invalid certificate and NO certificate are both
`certificate`; a server offering nothing this client accepts (`PeerIncompatible`) is `incompatible`;
an alert the server sent is `peer_alert`; everything else is `protocol`.

**TLS 1.3 only.** The crate's rustls features are `ring` and `std`, and `tls12` is NOT enabled:
`partage.emse.fr` answers TLS 1.3, and a 1.2 code path nobody exercises is attack surface. A server
that ever offered 1.2 only would be refused as `incompatible`, typed.

**What the engine buffers, and why.** rustls caps the plaintext it holds unread at 16 KiB and stops
processing records past it, so a server answer larger than that would stall a sans-IO client that
reads only between feeds. `feed_ciphertext` therefore DRAINS: read_tls, process the records, move the
plaintext into the crate's own buffer, repeat until the input is consumed - so a feed of any size is
processed whole. On the send side `set_buffer_limit(None)` lifts rustls's 64 KiB cap on unsent
ciphertext, so a `write_plaintext` of any size is accepted in one call; a write failure is
`protocol`, never mistyped. The peer's `close_notify` is recorded (`peer_closed`), which is what the
HTTP layer needs to tell a complete connection-framed body from a cut one (below).

It is built exactly like `mls-wasm` and, like it, NOT committed: `bun run wasm:build` builds both
(`wasm-pack build mail-tls --target web --out-dir ../src/lib/wasm/mail-tls`, after `mls-wasm`, whose
out-dir is the parent), the CI action `.github/actions/build-mls-wasm` builds and verifies both, and
`frontend/src/lib/wasm/` stays gitignored ([mls-wasm](frontend/mls-wasm.md#why-it-is-not-committed)).
The page loads it with a DYNAMIC import (`loadMailTlsEngine`), so the module and its binary are their
own chunk, fetched when the first mail connection is made and never by a page that does not open one.
A load that fails is a `MailTlsLoadError`, typed `http_status` (the binary answered a non-2xx) or
`unavailable` (the import or the instantiation failed).

**Its size, measured 2026-11-27:** `mail_tls_bg.wasm` is 561,849 bytes, 260,753 gzipped (`-9`),
release profile `opt-level = "z"`, LTO, one codegen unit, `panic = "abort"`. About a quarter of
`mls_wasm_bg.wasm` (2.48 MB). Measured before `tls12` was dropped, which only shrinks it.

### The crypto provider

**ring 0.17**, with its `wasm32_unknown_unknown_js` feature, for both targets. Why:

- it is rustls's own provider and builds for `wasm32-unknown-unknown` and every native target the
  apps ship, so one configuration serves both (`provider()` in `lib.rs`);
- the pure-Rust alternative (`rustls-rustcrypto`) drags `rsa` and `crypto-bigint`, which carry open
  RUSTSEC advisories - and the audit blocks on what we ship ([cicd](cicd.md#the-audit-blocks-on-what-we-ship-2026-11-17));
- `aws-lc-rs` does not build for `wasm32-unknown-unknown`.

**Security implication (rustls 0.23.48, 2026-12-08):** rustls deprecated
`crypto::ring::default_provider` ("no support for post-quantum algorithms"). The replacement it
points at is aws-lc-rs, which cannot target wasm32, and ring has no other public constructor (the
signature-algorithm table is private, a copy would drift). So `provider()` carries one scoped
`#[allow(deprecated)]`. The TLS 1.3 session to the school mail server therefore keeps a classical
key exchange (X25519, P-256, P-384): a recording of the traffic is not safe against a future quantum
attacker. Revisit when a wasm32-capable provider with ML-KEM exists (rustls-post-quantum is
aws-lc-rs based, so not before).

**Its cost: ring compiles C for wasm32**, so the build needs a clang with the WebAssembly backend.
LLVM's clang has it (Windows and Linux runners); Apple's clang does not, so the action finds one on
macOS (Homebrew `llvm`) and exports `CC_wasm32_unknown_unknown` / `AR_wasm32_unknown_unknown`, after
a probe that compiles one C file for the target and fails the step loudly if it cannot. **It ran in
CI** (run 46019027381, the iOS job, 2026-11-27): the macOS image carries no Homebrew LLVM, so the
step installs it - `llvm 23.1.6`, a 457 MB bottle, about 45 s - and the probe passed. That cost is
paid on a CACHE MISS only (the WASM cache keys on `frontend/mail-tls/**`, beside mls-wasm's); a hit
skips the step.

Randomness is `getrandom` through the browser's `crypto.getRandomValues` (ring's `js` feature). The
clock, which rustls reads for certificate validity, is `rustls-pki-types`' `web` feature
(`Date.now()`): without it rustls's std code does not compile for wasm32 at all.

### The roots

`webpki-roots` (Mozilla's set, compiled in). Not the platform's store: the WASM has none, and one set
on every platform means a certificate is judged the same everywhere. A change of CA on the school's
side breaks the client only if the new CA is outside Mozilla's set; the error is then `certificate`,
typed, and never retried.

### Its tests (`cargo test` in `frontend/mail-tls`)

Thirteen, against an in-process rustls server with an `rcgen` certificate: the ClientHello carries
the SNI; a full handshake carries plaintext both ways; an untrusted root, another root and a wrong
name are each refused as `certificate`; non-TLS bytes are `protocol`; the peer's close_notify is seen
and a write after `close` is refused; the error codes are distinct; a 200 KiB answer arrives whole
whether fed in 64 KiB pieces or at once (the drain); a 1 MiB write is accepted in one call; rustls's
failures are classified by variant (no certificate is `certificate`, `PeerIncompatible` is
`incompatible`, a bad record MAC is `protocol`); and a close_notify sent after plaintext leaves that plaintext readable.

## The relay

`GET /api/mail/relay` on chat-gateway (`apps/chat-gateway/src/mail_relay.rs`): a WebSocket whose
binary frames are piped, both ways, to a TCP connection to ONE upstream. It is BLIND: it reads no
byte for meaning, and the only thing it looks at is the TLS record HEADER (content type, length), to
count records by type for the end-of-connection line - never their content, which is ciphertext.

**Its admission, in order** (`mail_relay_handler`). The REQUEST is refused before the upgrade, as an
HTTP status: the switch is off -> 404; the `Origin` is not in `ALLOW_ORIGIN` -> 403 (the same check
as `/api/ws`); no valid access token (cookie `canari_ws_token`, else `?token=`, the same rule as
`/api/ws`, through the shared `socket_token`) -> 401. The ACCOUNT is refused AFTER the upgrade, with a
close code, because a browser reads the close code of an open socket while a refused upgrade reaches
the page as a bare 1006 whatever its status (lead, 2026-11-28): no place under a cap -> 4006; not
eligible -> 4005; eligibility unknown -> 4007. Such a socket holds no place and dials no upstream; it
is closed the moment it opens. Then the upstream must accept the TCP connection, or 502 before the
upgrade - the page reads that one as `unreachable`, like a network that does not answer.

**Why the opposite of `/api/ws`, which refuses BEFORE the upgrade**
([chat-gateway](services/chat-gateway.md)): the chat socket is reopened by a loop that resets its
delay when a socket OPENS, so a refusal after the upgrade would be asked again at the shortest delay
forever. The mail client has no such loop: a connection is opened by a CALL, and a refused one
rejects that call with `MailTransportError` `refused` - a type the caller acts on (`not_eligible`:
the tab is not offered, never retried; `cap`: later, never at once; `unavailable`: our fault, said as
such). Opening a socket is never read as success. And the server bounds whatever a client does
anyway: a refused open is not counted, but every admitted one is, 20 a minute per account, behind
nginx's 10 per second per address.

**Its destination is written once**: `MAIL_RELAY_UPSTREAM`, exactly one `host:port`. A list, a URL, a
wildcard, brackets or anything else STOPS the gateway at boot (`Upstream::parse`, `ConfigRefusal`),
as does an unreadable switch or an ON without its eligibility source: a relay whose destination is
anything but the one written down is an open door. Nothing a client sends names a destination.

**Its caps, in one place** (constants at the top of `mail_relay.rs`, and nginx's rate in front):

| Cap | Value | When reached |
|---|---|---|
| connections held per account | 8 (lot 4: the screens' connection and the watcher's, two clients, a reconnect each) | closed with code 4006 at once |
| NEW connections per account | 20 per rolling minute | closed with code 4006 at once |
| bytes per account, both ways, all its connections | 512 MiB per rolling hour | closed with code 4006, mid-connection or at once |
| connections in all | 400 (about 200 web clients with notices on; reaching it is said once per episode at warn) | closed with code 4006 at once |
| new-mail WATCHERS in all (`?use=watch`) | 300 of the 400 - the other 100 can only be taken by a screen ([the reserve](#the-screens-reserve-2026-12-01)); reaching it is said once per episode at warn | the watcher is closed with code 4008 at once (a `cap` to the client, named apart in its log); a screen is still admitted |
| bytes per connection, both ways | 256 MiB | closed with code 4001 |
| one client frame | 1 MiB | refused by the WebSocket layer |
| nothing crossing, either way | 90 s | closed with code 4004 |
| upstream TCP connect | 10 s | 502 |
| eligibility question | 5 s | closed with code 4007 at once |
| new relay sockets per client address (nginx) | 10/s, burst 100 | 429 before the gateway |

### The screens' reserve (2026-12-01)

**What was wrong** (review of #4212). Since lot 4 a web client with new-mail notices on holds TWO relay
connections, its screens' and its watcher's, and the relay could not tell them apart: past 400 an
opening Mail tab was refused with 4006 exactly like a watcher. A watcher is patient (it waits for
mail, and opens again later), a screen is a person waiting, so a full relay failed the person first.

**The shape: a purpose declared on the upgrade, a share counted in the ledger.** The relay is blind -
a `WaitSetRequest` and a folder read are the same ciphertext - so the only signal is the client's
own: the watcher's connections (its wait, its delta reads, the release of its wait set) open
`/api/mail/relay?use=watch` (`openWatchChannel` in `mailWatch.svelte.ts` -> `platformTransport(...,
{ purpose: 'watch' })` -> `mailRelayUrl`). No tag is a screen, so every client before the tag is
served as one; any other value is a 400 before the upgrade (a client to fix, never a guess). The
ledger counts `watching` beside `held` per account, under the same lock, and `admit` refuses a
watcher, closed with its own code 4008, when the watchers hold `MAX_MAIL_WATCHERS` (300) - so at least 100 places are always left
that only a screen can take. The reserve is the ledger's own counts, written and given back with
the place (`Place` remembers its purpose): no clock, no sweep. A client that lies about the tag only
moves its own watcher into the screens' share, where its account's cap of 8 still holds it.

**What is NOT tagged, deliberately: `MailWatcher.checkOnce`** (the iOS background refresh) reads the
delta over the SESSION's connection (`session.call`), not a wait channel, so on the relay it would
count as a screen. Today its only caller is the iOS app, which dials the mailbox over the native
socket and never meets the relay; a web caller added later would take a screen's place for one read,
which the per-account cap still bounds.

**An unknown `use`** is a 400 answered before the token is read, so anyone can repeat it: its line
is said once per episode (1, 10, 100...), the episode ended by the next request that declares a
purpose the relay reads.

**The order** a refusal is named in: the account's connections held, the relay's 400, then - for a
watcher - the watchers' share, then the account's rate and byte budget. Every line names the
purpose: the refusal line (`REFUSED for <short>'s Watch (WatchShare; ...)`), the end line
(`<short>'s Screen ended: ...`, at INFO), and the two episode lines (`the new-mail watchers hold
their 300 places of 400`, and `the relay holds its 400 connections in all: S screens and W watchers`,
which says `(their whole share of 300)` only when the watchers do hold it - screens alone may fill
the relay).

**One replica.** chat-gateway runs ONE container per estate (`docker-compose.prod.yml`, no
`replicas`); during a deploy the old and the new overlap (`canari.deploy.replace: overlap`) and each
counts its own places, so the ceiling is briefly 2 x 400 with 2 x 300 for watchers, never less.

**What lifts the gate on the general rollout of `mail_mode`** (production stays OFF until then):
on dev, with `mail_mode` on, a web client with new-mail notices on opens the Mail tab - the
gateway's INFO end lines show one `Screen` and one `Watch` connection for its account (the tag
reaches the server from a real browser, through nginx and the edge); and over a week of dev use,
the rate of the two episode warn lines, which says how much headroom 300/100 leaves before a larger
population. The served-route test (`once_the_watchers_fill_their_share_a_screen_is_admitted_and_a_watcher_closed_4008`)
is the gate's own proof; the reading is that the tag survives the real path.

**Why per account, and why a budget over a window** (lead, 2026-11-28, the review's F0-2, F1-1 and
F1-3). Every connection the relay makes leaves from ONE egress address, which RENATER sees for every
student at once, and its protections are per address. The per-connection byte cap bounds one socket
only: an account could open a new one each time and pull without end. So each account has a rate on
NEW connections (an honest client holds one keep-alive connection and replaces it on an idle close
or a spent connection - a few a minute) and a byte budget over a rolling hour shared by all its
connections (a mailbox read heavily, 30 MB attachments included, stays far below it). Both are kept in
ONE ledger under the place lock (`AccountUse`: places held, the times of recent opens, the bytes moved
per one-second slot), pruned as it is read; a refused open is not counted against the rate. The
ledger's memory is bounded by COUNT: past 1,024 accounts an admission sweeps out every account with
nothing held and nothing left in either window. What the egress address as a whole may do is
RENATER's to say, and it is watched once the relay is on, not asked beforehand
([decisions](decisions/owner-decisions-of-2026-12-05.md)).

**An abuse window is put on an account by the log.** Every refusal line and every end line names the
account by `short` (the first 8 characters of its Canari id), and the end line says what the
account's byte window holds against the budget. A refusal repeats as a count, never as a line per
attempt.

**The rate in front (nginx).** `limit_req_zone $binary_remote_addr zone=mail_relay:1m rate=10r/s`,
applied in `location = /api/mail/relay` with `burst=100 nodelay` and `limit_req_status 429`
(`infrastructure/local/Dockerfile.frontend`). Every admission refusal above costs the gateway a token
check and, past it, a core-service question: the rate bounds what one address can make it do. It is
keyed by ADDRESS, and the campus reaches Canari through a NAT, so it is sized for a building, not a
person: an honest client opens a handful of sockets per session, never ten a second. A test reads the
lines back (`.github/scripts/tests/mail-relay-route.test.mjs`, in `make test-ci-scripts`), and checks
that the idle close below stays under the location's `proxy_read_timeout`.

**How it ends, by close code** (`close_code`, read by `relayEnd` in `relayTransport.ts` - the CODE,
never the reason text; `the_close_codes_are_distinct_and_in_the_private_range` holds the two lists
equal): 4000 the upstream closed, 4001 the byte cap, 4002 the upstream failed, 4003 a non-binary
frame, 4004 the connection was idle for `IDLE_DEADLINE`, 4005 the account is not eligible, 4006 a cap
of the account or of the relay (above), 4007 the account's eligibility could not be established, 4008
a new-mail watcher refused because the watchers hold their share ([the reserve](#the-screens-reserve-2026-12-01)), 4009 a client message above the size bound ([below](#the-message-bound-2026-12-16)). The
page reads 4005-4008 as `TransportEnd` `refused` with its `RelayRefusal` (`not_eligible`, `cap`,
`unavailable`; 4008 is a `cap` too, with `cap: 'watch_share'` set for the log only), and a handshake that meets it rejects with `MailTransportError` `refused`, its
`refusal` set: "do not offer the tab", "later" and "our fault" are three types, never one 1006.
**The idle close is the relay's own, at 90 s, CLEARLY BELOW every hop** (lead, 2026-11-28): the
Cloudflare edge ends a proxied connection that carries nothing for 100 s (its proxy read timeout,
which an idle WebSocket meets too), and nginx's location at 120 s (`proxy_read_timeout`). An idle
keep-alive connection then ends as an ordinary end the client reads (`peer_closed`, like 4000) instead
of as a hop's cut, which would reach it as an unexplained 1006; ten seconds of margin keep the relay
and the edge from racing. `mail-relay-route.test.mjs` holds both bounds. **One line per connection end**, never one per frame: the account
(8 characters of its id), the duration, the bytes and the record counts each way, and why it ended.
An ordinary end (the client or the upstream closed, or idle) is INFO; a cap or a fault is WARN - the
level depends on how the socket ended, as for `/api/ws`
([chat-gateway](services/chat-gateway.md#how-a-socket-ended-and-why-the-level-of-the-line-depends-on-it)).
A repeated refusal is counted rather than repeated.

### The message bound (2026-12-16)

The relay refuses a client WebSocket message above `MAX_CLIENT_MESSAGE_BYTES` (1 MiB). A request body
is ONE write to the TLS engine, so attaching a 1.44 MB file produced one message of more than the
bound and the socket was cut: the page saw a bare 1006 (60 ms after the POST), "HTTP ended: inside
a line", then "an attachment did not upload (transport)"; a 52 KB file passed. **The client now
never sends a message above `RELAY_MAX_MESSAGE_BYTES` (256 KiB, `relayTransport.ts`)**: `send()` cuts
every write into slices, which is sound because the relay is a byte pipe and TCP carries no record
boundary. The same number is `CLIENT_SEND_SLICE_BYTES` in `mail_relay.rs`; `the_client_slice_is_below_the_relays_bound`
reads the client source and fails if the two differ or the slice exceeds half the bound.
A message above the bound is no longer a bare reset: the socket library is given a ceiling of
4 MiB (a library capacity error leaves no way to send a close code, measured), the relay checks the
bound itself and closes with 4009, which the client reads as a named `failed`. Only the Tauri
build is out of scope: its socket is raw TCP (`tauriSocketTransport`), with no message bound.
Test: `a_message_above_the_bound_ends_with_its_own_code_and_one_at_the_slice_passes` (a 1.4 MB message
read as a bare end before the change) and the 1.4 MB case of `relayTransport.test.ts`.

**`mail_mode` on while the relay is still off (the window before this ships in a stable), 2026-12-08.** `platformTransport` (`frontend/src/lib/mail/connect.ts`) picks the transport by platform alone: a Tauri app (Android, iOS, desktop) uses `tauriSocketTransport`, a direct TLS socket to the school server, and never touches the relay, so native Mail works with the relay off. The web opens `wss://.../api/mail/relay`, which answers 404 while off; `relayTransport` turns that into `MailTransportError('unreachable')`, mapped to a typed `not_sent` MailError. So the Mail tab (shown from `mail_mode`, `appVersionCheck.svelte.ts`) is present on web but cannot connect or send: a BROKEN web tab. `mail_mode` therefore must not be switched on in production before the relay is on there, unless web users may see that failing tab.

**It is OFF unless switched on** (`MAIL_RELAY_ENABLED`, D12; the deploy computes `true` on both estates since the owner's 2026-12-05 decision), and nginx carries it through a
`location = /api/mail/relay` with the same lines as `/api/ws` plus the rate above.

Its tests (`apps/chat-gateway/src/mail_relay/tests.rs`, 33): the upstream parser and the switch, the
contract equality below, eligibility answers from a fake core, record counting across split frames,
the place caps, the watchers' share (a screen admitted once watchers fill it, a further watcher
refused, a screen's place given back leaving the watchers' count alone, the share said once per
episode, the `use` values), a served watcher past the share closed 4008 while a screen is admitted, an
unknown `use` a 400 said once per episode, the rate and the byte budget over their windows (explicit instants, no clock), the
close codes distinct and equal to the client's, and served-route tests against a local TCP echo -
bytes piped both ways, ineligible closed 4005, unknown closed 4007, off 404, no token 401, foreign
origin 403, the account cap closed 4006 and its place given back, an account opening too fast closed
4006, the byte budget closing a connection mid-way and refusing the next with 4006, the byte cap
closing with 4001, a text frame closing with 4003, the upstream closing with 4000, an idle connection
closing with 4004, a refused connect 502.

### The relay token is asked at every open (2026-12-19)

*(Production web log, 1.11.1: 112 `could not open wss://.../api/mail/relay (close code 1006)` with `not_sent (unreachable)`.)* The relay answers 401 BEFORE the upgrade when no valid ACCESS token reaches it (cookie `canari_ws_token`, else `?token=`), and a browser reads any refused upgrade as a bare 1006. The cookie is written only when the session refreshes (`setWsSessionCookie`), and `getToken()` refreshes on demand, so a tab that only watched mail refreshed nothing: its watcher retried against a lapsed cookie, at the ladder's 5 minute cap, until some other request in the browser refreshed it. `platformTransport` (`connect.ts`) now asks `getToken()` at EVERY open and puts the result in the query, as the chat socket does; no token (a dead session) is a typed `unreachable` raised before any socket exists. Tests: `connect.test.ts`. A closed relay socket's `ended` line now carries `aliveMs`, so a cut at a hop's idle bound is told from a reset (and `quietMs` (data frames only)/`edgeKind`/`edgeAgoMs`/`visible` tell a live cut from a socket that died while the tab slept and was only discovered at the wake) ([the cut, named](#the-web-relay-cut-is-the-school-servers-reset-2026-12-24)). Several tabs each running a wait is by design: the live list takes no Web Lock. Every socket also carries a `cid` tag (query, web `ended` line, and the relay's log name `<prefix>/<cid>`), so the two ends of one cut join exactly.

### The web relay cut is the school server's reset (2026-12-24)

*(Production web logs 1.11.1 and 1.12.0: `[MAIL-RELAY] ended {"kind":"failed"}` paired with `HTTP ended: inside a line`; read-only production relay lines, 1.12.2.)* `HTTP ended: inside a line` is only a symptom: the page's HTTP reader saw its byte stream end, in the same millisecond the relay socket ended. The relay's own end lines name the hop. Across about 15 h of 1.12.2, 66 relay ends held ZERO `ClientVanished` (so nothing between the browser and the relay: not nginx, not the edge) and two `UpstreamFault`, both `upstream read: ConnectionReset` on one account's Watch sockets: one after 12 s with the TLS done and a few application records exchanged, one after 32 s with only the ClientHello sent and nothing back (the school server never answered the handshake, then reset). So the cut is the school mail server resetting the TCP leg (close 4002); that server is not ours to change. The client recovers without loss and shows nothing: the 4002 reads as `transport`, the watcher reopens from its stored cursor (a wait that blocked 10 s or more at once, a shorter one on the 2 s doubling ladder) and reads the delta again (`mailWatcher.test.ts`). Nothing on our side opens too many sockets: on that account, in the half hour around the second reset, five Watch sockets lived (one of 3.2 h ended `Idle`, then four short ones), at most two alive at once and never more than one new open a minute. The old `1006` ends of 1.11.1 and 1.12.0 have not recurred.

**Known cosmetic label, not fixed:** a reset during the TLS handshake that took 10 s or more (the 32 s case) is logged as "the wait was cut by the path after N ms - normal cycle", because `waitingSince` is set before the connect, so the handshake time counts as a blocked wait. The reopen is at once, bounded by the server's own 32 s per attempt and the relay's 20 opens a minute per account; there is no evidence the label matters. The diagnostic fields (`cid`, `aliveMs`, `quietMs`, `edgeKind`, `edgeAgoMs`, `visible`) and the relay's cause-named end lines stay, to read any future cut.

### The bound chain

*(2026-12-16, production web log: every `WaitSetRequest` was cut at exactly 60 s, `1006`, `http-ended`, and the retry ladder climbed to 5 minutes, so a new mail was seen late.)* One ordering, from one constant (`HOP_IDLE_FLOOR_S` in `mailWatcher.ts`), asserted by `mailWatcher.test.ts` and, on the relay side, by `const` assertions in `mail_relay.rs`:

| Bound | Value | Where |
| --- | --- | --- |
| Zimbra wait, asked + measured overshoot | 30 s + 3 s (`WAIT_TIMEOUT_SECONDS`, `WAIT_OVERSHOOT_S`) | `mailWatcher.ts`; the server's floor is ~30 s |
| Smallest hop idle bound seen | 60 s (`HOP_IDLE_FLOOR_S`) | a hop outside this repository (nginx's default 60 s `proxy_read_timeout` is the match; every nginx and edge file in the repository holds 120 s or 3600 s) |
| Relay keep-alive ping | every 20 s (`KEEPALIVE_PING_INTERVAL`), two fit in the floor | `mail_relay.rs`; not activity for the idle close |
| Relay idle close | 90 s (`IDLE_DEADLINE`) | `mail_relay.rs` |
| Cloudflare edge | 100 s | outside the repository |
| nginx location | 120 s | `Dockerfile.frontend` |

**Evidence.** A wait asked for 60 s answers after 63 s (measured 2026-11-27); the client saw `1006` exactly 60 s after the POST, before that answer, while the relay's own idle close (4004) never fired - so the cut is a hop below 63 s that the repository does not configure. It could not be named from here (no access to the host's front proxy); the design therefore does not depend on naming it: the server-side wait ends 27 s under the floor, and the relay's pings keep the path from ever being silent for 60 s. **A wait cut anyway after blocking 10 s or more (`NORMAL_CYCLE_MIN_BLOCK_MS`) is the NORMAL cycle**, not a server that is down: the watcher logs it at INFO, resets the failure count and reopens at once (the next attempt that cannot even connect IS a rung). A cut earlier than that stays on the ladder.

### Eligibility

**D1, as the owner decided it on 2026-11-27: the mail tab is for an account MiConnect hands a SCHOOL
address for - and only those.** MiConnect's `email` claim is SYNTHETIC
(`<username>@canari.emse.fr`, [identity-sources](infrastructure/identity-sources.md#what-the-applications-receive-from-miconnect)),
so it cannot answer; a new claim does:

```
MiConnect --sign-in, scope school_mail (Canari's production and dev providers only)--> core-service
   school_mail = the account's email, ONLY IF the CAS created the account (its cas-emse link's
   identifier is the username) AND it is one address on etu.emse.fr or emse.fr; else ABSENT
   (in the userinfo only - never in the id_token)
core-service: users."mailClass" = student | staff | NULL
   written ONLY by a sign-in whose token answer GRANTED school_mail; any other leaves it untouched
core-service --sign-in answer { ..., school_mail } (ONE use, never stored; only for a STORED class)--> client
client: keeps the address on the device for the mail sign-in's prefill (schoolMailAddress())

chat-gateway --GET /api/internal/users/:id/mail-class (X-Internal-Secret)--> core-service
core-service --> { "mailClass": "student" | "staff" | null } | 404   (one row read, nobody else asked)
```

**The claim** (`infrastructure/authentik/blueprints/10-mappings.yaml`, `miconnect-claim-school-mail`,
its own scope `school_mail`, bound in `50-providers.yaml` to `miconnect-canari` and
`miconnect-canari-dev` and NO other provider). An Alumni-created account carries the ALUMNI address
in its `email` (D46), so the mapping refuses any account whose CAS link does not name it - even an
Alumni account linked to the CAS later: never the Alumni address. It sends ONE address: exactly one
`@`, a local part, no whitespace, a listed domain exactly - the same rule as core-service's
`readSchoolMail` and the client's `mailClassOf`.

**The rule, measured** (read-only on production MiConnect, 2026-11-27): 719 `cas-emse` links, every
one with identifier equal to its account's username (0 mismatches, 0 `alumni-*` usernames, all
accounts active); by the address's domain, 689 `etu.emse.fr`, 30 `emse.fr`, 0 other, none or
malformed. So "the CAS created the account" costs no CAS account, and every one of them gets a class
at its next sign-in granted the scope.

**Not the local provider** (`miconnect-canari-local`): its user is the cross-client harness, which
drives no mail and whose accounts hold no school address. A client asking it for the scope is not
refused: authentik grants the overlap (measured below).

**Never in the id_token.** authentik copies a scope's claims into the id_token by default, and the
client keeps the id_token (`canari_oidc_id_token`) for the sign-out's `id_token_hint`. Canari's three
providers set `include_claims_in_id_token: false`: the id_token carries the protocol claims only
(iss, sub, aud, times), and the client reads `iss` alone (`planMiconnectSignOut`, the only reader of
its claims). So the address is kept on the device in ONE place, `canari_school_mail`.

**Production MiConnect takes the claim from a STABLE only** (read-only, 2026-11-29): blueprints reach
production MiConnect only through a stable release, and `1.8.3` predates the claim (#4198). That
night the mapping `miconnect-claim-school-mail` did not exist there, `miconnect-canari` and
`miconnect-canari-dev` offered no `school_mail` scope and still copied claims into the id_token, and
authentik grants only the overlap - so every dev sign-in logged `mail scope=not granted`, dev's
provider being production MiConnect's. Expected until the `1.8.4` stable applies its blueprints; not a
client fault (the client asks for the scope).

**Measured on the real endpoints** (`infrastructure/authentik/test-school-mail-claim.py`, inside
`test-blueprints.sh`, authentik 2026.8): the mapping evaluated on test accounts (CAS student and staff
get it; another domain, a subdomain, two `@`, whitespace, an Alumni account, an Alumni account
later linked to the CAS, no link get nothing), then a real authorize and code redemption: the token
answer's `scope` names `school_mail` when it was asked for and not otherwise, the userinfo carries
the address, the id_token does not, and the local provider grants the rest without it. Statically,
`.github/scripts/tests/school-mail-claim.test.mjs` holds the domains equal to the contract, the own
scope, the CAS link, the single `@`, the binding to exactly the two providers, and
`include_claims_in_id_token: false` on all three.

**What Canari keeps: the CLASS, never the address** (charter principle 1, "your messages are yours":
the server keeps what it needs to decide, and the address is not that). `parseProfileClaims` reads the
claim into `mailClass` through `readSchoolMail` (`apps/core-service/src/users/mail-class.ts`), the
upsert stores it on `users."mailClass"` (migration `032_users_mail_class.sql`, additive, nullable,
`lock_timeout 5s` - not held), and a sign-in granted the scope whose claim is absent (or vanished)
writes `none`.

**The column's three states (2026-12-05, D10).** `student` / `staff`: a school address of that class.
`none` (`NO_SCHOOL_MAIL`): a sign-in GRANTED the scope came back with no school address - the CAS did
not create the account, so it can NEVER have one (the mapping refuses even an Alumni account linked
to the CAS later). NULL: no granted sign-in has reached the account yet - "not known", which is every
account before the blueprint applies, and an existing one until it signs in again. "Never" is never
inferred from NULL: it is written by the one sign-in that can know it. **A known class is never
downgraded to `none` by a sign-in without the claim** (review of #4459): the CAS creating an account
is permanent, so a claim that vanishes for a `student` or `staff` (an e-mail edited in MiConnect, a
mapping that throws) is the mapping's fault, not a fact. The upsert keeps the stored class and
accuses it once per sign-in (`[MAIL_CLASS_KEPT]`, `users.service.ts`); that sign-in hands the client
neither an address nor `no_school_mail`, so the device reads "not known" and the tab stays - no
way back is needed because nothing was taken. Only an account that never had a class (NULL) is
written `none`. The relay refuses `none` like NULL (4005; `InternalMailController` answers it `null`
without the accusation an unknown value gets), and no migration was needed: the column is a
`VARCHAR(16)` with no constraint.

**Rolling back across this change.** The `none` rows stay in the column. An older core-service reads
them as an unknown value: its relay route answers `null` (the right refusal) and logs one ERROR per
relay admission of such an account - noise for as long as the rollback lasts, never a wrong
answer; it also writes NULL over `none` at that account's next granted sign-in, which is "not known"
again, as before this change. An older client ignores `no_school_mail` and shows the tab as before;
an older Android build never asks the switch (the page's forget remains its only path).

**Only a sign-in GRANTED the scope writes the class.** An older client does not ask for
`school_mail`; were its sign-in read as "no claim", it would clear the class, and the class would
flip with the device the person last signed in from. So core-service reads the GRANTED scopes from
the token answer's `scope` (RFC 6749 5.1; authentik 2026.8 always sends it, measured above), and a
sign-in without `school_mail` in it carries no class at all (`MiconnectProfile.mailClass` absent):
the stored one is left as it is. A token answer with no `scope` is accused at warn and treated the
same way.

**"Never" is handed out on the same rule.** The callback answers `no_school_mail: true` only when the
sign-in was granted the scope, carried no address, and the upsert's returned row holds `none`; a
refused write leaves "not known". The client keeps it in the OIDC store beside the address
(`canari_school_mail_none`), set or removed by every MiConnect sign-in exactly as the address is,
removed by every sign-out (`forgetSchoolMail`; a restore leaves it alone); `accountHasNoSchoolMail()` reads it
for `MailContext.noSchoolAddress`. `MailSession.eligibility()` then answers `not_eligible` with no
address held and that fact set, `unknown` with neither - so `mailTabVisible` hides the tab on the
fact, never on a refusal learnt by trying (the relay's 4005). A device that signed in before the
fact existed shows the tab until its next MiConnect sign-in - the one the 4005 offers.

**The address is handed out only for a STORED class.** The relay admits on the column, so an address
the client prefilled for a class the database refused would open a mail tab that is then refused.
The upsert's returned row takes the CLASS only once it is written, and the callback hands
`school_mail` out only when that row's class is the claim's, accusing the mismatch at warn. Every
OTHER claim joins the returned row whatever the write did, exactly as before the mail class existed
(lead, 2026-11-28, the review's F1-9: the sign-in answer's other fields keep their behaviour;
`users.service.spec.ts` pins both halves). The logs
name the class only, never the address.
A restore (account-restore) carries no MiConnect claim and KEEPS the device's copy (address or
"never"): erasing it would hide the tab of a member who restores on the phone they already used. The
server stores only the class, so a restore on a NEW phone holds no address and shows the activation card.

**The tab follows the adoption, not a restart (review of #4612).** The mail client reads its
eligibility once per account, and "Activer" re-signs in with the SAME user id, so `adoptSignedInSession`
tells it (`onSchoolMailWritten`) and the client re-reads (`rereadEligibility`): the tab appears and the
card leaves with no timer. When that re-sign-in still brings no address and no "never", the card says
so (`mail_activation_card_empty`) and the adoption logs a warning; a sign-in that cannot even start
says `mail_activation_card_failed`. A remembered mailbox counts as a known address only on a school
domain.

**The device's copy.** `adoptSignedInSession` keeps the address in the OIDC store
(`canari_school_mail`, the same store as the id_token), set or removed by every MiConnect sign-in,
removed by every sign-out that revokes the session (a restore keeps it). The documented accessor for
lot 2 is `schoolMailAddress()` in `frontend/src/lib/stores/auth.ts`: it PREFILLS the mail sign-in,
and the person still types their password.

**Existing accounts get the class at their next MiConnect sign-in, and lot 3 offers one** (lead's
decision, 2026-11-27, reversible). Nothing back-fills the column: the class exists only where a
sign-in granted the scope wrote it, so after the stable every account already signed in has NULL -
the mail not offered - until it signs in through MiConnect again. Canari's own sessions last, so that
could be weeks. The mail sign-in no longer forces that sign-in to obtain the address (owner,
2026-11-29: the member types it, [the screen](#the-sign-in-screen)); it offers it only after the relay
refused the account (4005), as a "Se reconnecter avec MiConnect" link calling
`startSchoolMailActivation(returnTo)`: the ordinary sign-in entry point (`startOidcLogin`), one tap
while the MiConnect session is alive - the callback stores the class and the device's address, then
comes back. One path writes the class. **Before the 1.8.4 stable applies the blueprint that link
still loops**: the live MiConnect has no `school_mail` mapping, so the sign-in brings no class. An address the client classes as no school address
(`mailClassOf`, `frontend/src/lib/mail/eligibility.ts`) is not kept and accused at warn: core-service
validates against the same contract, so reaching that line is a disagreement between the two.

**Why the relay asks a route rather than reading a claim in the access token** ([sessions](sessions.md)).
The access token is re-minted at every refresh, which never sees MiConnect's claims - so a claim in
it would be this same column read anyway, only on every refresh instead of on every relay socket. And
the token rides on every request to every service and is readable by the client, while only the relay
needs the class: principle 1 keeps the fact where it is used. The route is one primary-key read with
no third party, so `ELIGIBILITY_DEADLINE` is 5 s and a slower answer is a fault (closed 4007), never an
admission. A stored value that is not a known class is answered `null` and logged at ERROR.

**What the class does NOT follow (accepted, 2026-11-27).** The class is refreshed only at a
MiConnect sign-in, so an account MiConnect deactivates, or a student who graduates, keeps relay
access for as long as its Canari session lives. No sweep resets it: core-service has none for
deactivated MiConnect accounts (the sign-in handoff asks MiConnect at the moment it hands over, and
nothing else does). This is accepted rather than built: the relay is a pipe to the school's own
mailbox, Partage still demands the person's password, and the school closes the mailbox itself when
the person leaves - so the relay lets nobody read a mailbox they could not already open.

**The rollout state, and why it is not a fallback.** The blueprint applies to MiConnect at a STABLE.
Until then MiConnect grants no `school_mail` (an authentik provider grants only the scopes it has a
mapping for), so every sign-in leaves the class as it is - NULL - and the relay refuses everyone with
4005 (not eligible): the mail is simply not offered. That is the EXPECTED state of every estate before that stable, not a degraded path: nothing
substitutes for the missing claim, and the first sign-in after the blueprint applies fills the class.
Dev needs no new secret (the old design needed MiConnect's reader token on dev; it is gone).

**The list is data, written once**: `libs/contracts/mail-domains.json`, `classes` mapping each domain
to its class. Following the repository's contract convention, each side keeps a constant and a test
asserts it EQUALS the JSON: `MAIL_CLASS_BY_DOMAIN` in core-service (`mail-class.spec.ts`) and in the
frontend (`eligibility.test.ts`), `MAIL_CLASSES` in the gateway (`the_classes_are_the_contracts`),
and the blueprint's `SCHOOL_DOMAINS` (`school-mail-claim.test.mjs`). The gateway's Docker build
context does not contain `libs/contracts`, so nothing reads the file at run time.

## The native socket (Tauri)

`frontend/src-tauri/src/commands/mail_socket.rs`: four commands, `mail_socket_open`,
`mail_socket_write`, `mail_socket_close` and `mail_socket_close_all`, to ONE compile-time destination
(`MAIL_HOST`, `MAIL_PORT` = `partage.emse.fr:443`); nothing the page sends names a host. The reads
arrive on a `Channel<InvokeResponseBody>` as raw bytes, never as JSON number arrays
([durable-rules](durable-rules.md)), and **THE END ARRIVES ON THAT SAME CHANNEL, as its last message**
(a JSON object, `end_message`; `mail_socket_open` takes ONE channel, `onEvent`). Tauri orders the
messages of ONE channel by index, and nothing orders two: a raw payload of 1 KiB or more reaches the
page through an asynchronous `fetch` (`MAX_RAW_DIRECT_EXECUTE_THRESHOLD`, tauri 2.12 `ipc/channel.rs`)
while a small JSON is evaluated at once. With the end on a channel of its own it OVERTOOK the last
bytes, and `tauriSocketTransport.ts` dropped them as "after the end": a WRONG PASSWORD's answer (a
~1 KB fault the server sends right before it closes) was cut, the HTTP layer saw the stream end
inside the response (`ended`), and the sign-in said "Vérifie ta connexion" (`transport`) instead of
the wrong-password text - on some attempts and not others, which is the signature of a race between
a fetched payload and a direct one. The classification was right (`AUTH_FAILED` is `bad_credentials`
by code, never by message); the bytes never arrived. Pinned by the transport test (bytes then end on
the one channel are handed over in that order) and by `the_end_rides_the_data_channel_as_json_never_as_raw_bytes`.

**Known residual, deliberately not timed out.** Tauri's JS `Channel` buffers a message that arrives
ahead of its index until the missing one comes. If a message were LOST (a failed `fetch` of a raw
payload: Tauri only `console.error`s it), the end would be buffered behind it and the socket would
hang silently. There is no clean detection point: the buffer is private to `Channel`, and Rust cannot
see the page's fetch fail. A timer would be the answer the rules refuse (a socket's liveness is not
a clock), so the hang is the visible end of a Tauri IPC fault; the real-`Channel` ordering test
(`tauriSocketTransport.channel.test.ts`) pins the ordering this relies on, and a new-document open
closes every stale socket (`mail_socket_close_all`). **What a hang can no longer do (1.8.4-alpha.8)
is wedge the mailbox until a cold start**: on 1.8.4-alpha.7 a retry's connection opened (socket 1, in
46 ms), its answer never came, and every later "Réessayer" joined the pending call or the pending
open - no new socket, the error on screen, until the app was killed. A "Réessayer" now starts on a
new connection (`MailSession.restartConnection`, [below](#a-connection-is-reused-only-while-its-liveness-is-followed-2026-11-30)):
`ZimbraSoapClient.restart` retires the current connection (a call still in flight on it finishes,
never cut), closes the connections still draining from before a screen edge - never one an earlier
retry left draining, so a second press does not cut the `SendMsg` the first one spared - and ABORTS
every open in flight (`connectTls`'s `signal`), which closes its transport and gives the native
socket back. A call that was only WAITING on that open sent nothing, so it goes out once on the new
connection (`OpenAbandonedByRetry`, as `not_sent`): a retry never fails an unrelated compose send.

**The write's wire format, ONE on every platform**: `mail_socket_write({ id, data })`, `data` the
bytes in standard padded base64 (`toBase64` in `tauriSocketTransport.ts`, decoded once by
`decode_bounded` in `src-tauri/src/ipc_base64.rs`, the one bounded decoder, which the avatar
mirror's `store_avatar_mirror` uses too). At most `MAX_WRITE_BYTES` = 1 MiB DECODED per write; the
string's length is checked before it is decoded, which spares only the decode buffer (the IPC has
already allocated the string). The page slices a larger send (an attachment's upload) into writes of
`MAX_NATIVE_WRITE_BYTES`, the same number, held equal by `the_page_slices_its_sends_at_the_cap`.
**Sends are serialised per transport**: each waits for the one before it (a promise tail in
`tauriSocketTransport.ts`), so the slices of a large upload are never interleaved with a concurrent
send - `close_notify` from `TlsConnection.close`, or the flush `onCiphertext` starts - which would
corrupt the TLS stream. A send queued behind a REFUSED one rejects as `closed` without writing: the
refused send may have left part of its bytes on the socket, so the stream is no longer one the server
can read. A refused write is typed `malformed_write` with its `problem` (`not_base64`, `oversize`) and its length,
never its content. Base64 costs 1.33x on an upload; a JSON number array (3-4 characters a byte) is
never the answer. **Why not a raw body**: until 1.8.4-alpha.4 the write was an `InvokeBody::Raw`
request with the socket id in an `x-mail-socket` header - and Android never delivers one. Tauri's
`ipc-protocol.js` sets `canUseCustomProtocol = osName !== 'android'`, so there every invoke goes
through `window.ipc.postMessage` as JSON, a `Uint8Array` becoming `Array.from(val)`; Rust received
`InvokeBody::Json([22,3,1,...])`, refused every write (`a write whose body is not raw bytes`), and no
mailbox could sign in on Android while iOS and the desktop worked. Reads were unaffected: channel
data is fetched over the custom protocol on Android too. `no_command_reads_a_raw_invoke_body_because_android_never_delivers_one`
(`commands/mod.rs`) now fails on any `InvokeBody::Raw` under `src-tauri/src`. The connect races IPv6 and IPv4
(`happy_eyeballs::connect`, 15 s), and how the socket ended comes on a second channel as a tagged
`MailSocketEnd` (`peer_closed`, `closed_by_page`, `read_failed`, `write_failed`), mapped by
`nativeEnd`. A connection abandoned while its open is in flight closes the socket the moment the open
answers.

**At most `MAX_OPEN_SOCKETS` = 4**, open or connecting, per app - one client's share of the relay's
per-account cap of 8 (the screens, the lot 4 watcher, and a reconnect each, for two clients), for
the same reason: a page that leaks connections stops at four instead of exhausting the process. The
fifth open is refused, typed (`TooManySockets`). **A reloaded page cannot reach the sockets of the
page before it**, so the first open of every document first calls `mail_socket_close_all`
(`closePreviousDocument` in `tauriSocketTransport.ts`, once per bridge): it closes every socket and
bumps a generation, so an open still in flight from the previous page is disowned (`Superseded`) and
its socket closed when it lands. Not on a page-load event in Rust: the first open of a document is
the one moment the page is known to hold none.

The unit tests (`cargo test --lib mail_socket`) cover the cap and the close-all of an open in
flight, and the write as Android sends it: four of them go through Tauri's own IPC (the `test`
feature's mock runtime) with a JSON body, the bytes reaching the socket, a non-base64 and an
oversized write refused typed, a number array refused by Tauri's deserialisation of `data`. **Those four run on Linux and macOS only**:
on Windows the lib's test binary that builds a mock app links comctl32 calls with no Common-Controls
v6 manifest and fails to load, so the Linux CI job is where they run. Every target compiles the
module: Windows locally, Android, iOS, macOS and Linux in their own CI jobs; the Android fault above
is the proof that compiling for a target proves nothing about its IPC. **The app's OFF switch for the mail is `mail_mode`** (lot 3,
[below](#the-switch-d12)): off by default, and with it off no page opens a socket.

### A connection is reused only while its liveness is followed (2026-11-30)

**What was read, twice, on the bench Mi 9T (1.8.4-alpha.7).** (1) The app came back after 80 min
off screen; the inbox's call went out on the connection the page had left idle, the path was dead
and silent, and the socket ended `ReadFailed "Connection timed out (os error 110)"` ~115 s later -
the phone's `tcp_retries2` is 8 - shown as "Le serveur mail ne répond pas", although
`partage.emse.fr:443` answered at once. (2) Sent Home, the native watcher notified a new mail, the
tap opened the thread, and the call went out on the same kind of connection: `Connection reset by
peer (os error 104)`, the same text. Partage keeps an idle keep-alive connection open for more than
400 s (an unauthenticated `POST /service/soap` from the desk, 2026-11-30: no close in 400 s), so no
FIN ever tells the client its idle connection died: a NAT, a Wi-Fi firewall or the system cutting
the app's network off screen ends it silently, and only a request written on it finds out - too
late, because a request that left is never re-sent (`ended`, lot 1's rule: `SendMsg` is not
idempotent).

**The fix is two facts, neither a clock.**

- **Every screen edge retires the connection, the leave AND the return** (`ZimbraSoapClient.retire`,
  subscribed by `MailClient.retireConnectionOffScreen` to `onAppScreenChange`, the one signal that
  does not lie on Android). An edge is the moment liveness stops being followable: off screen the
  process may be frozen, the network cut and changed. The guarantee: **a connection is handed a new
  call only if it was opened since the last edge** - so a connection the page opened OFF screen (an
  iOS background refresh's check, a page watcher's delta read, a renewal or a `not_sent` resend that
  ran past the leave) is retired at the return too, never reused by the tap. An idle connection is
  closed at once; one carrying a call finishes it and closes after (`Http1Connection.retire` drains,
  and the draining streams are kept so that `close` - a sign-out - and `restart` - a retry - close
  them and fail what they carry). An open begun before an edge is not joined by a call after it: it
  serves its own waiters and is closed after them. So the first call after a return - the inbox, or
  a notice's tap opening its thread - always opens a fresh connection, one handshake, and nothing is
  shown but the mail (`mailClient.backgroundReturn.svelte.test.ts`, `soapClient.test.ts`). **On the
  web and the desktop it is the same code**, following `visibilitychange`: a hidden tab's
  connection is retired too, which costs one handshake when it is shown again and nothing else.
- **On screen, the kernel proves the path** (`mail_socket.rs`). TCP keepalive (`KEEPALIVE_IDLE`
  45 s, then a probe every 15 s, 4 unanswered end it) covers an IDLE connection: a dead path becomes
  an end the page reads before its next call (`usable` false, a new connection), and the probes keep
  the path's NAT state alive meanwhile; a page watcher's wait, once its request is acknowledged,
  idles the same way and ends instead of hanging. Keepalive does not probe while sent bytes wait for
  their acknowledgement, so a request written onto a path that just died is ended by
  `TCP_USER_TIMEOUT` (`USER_TIMEOUT`, Linux and Android only: 105 s, the keepalive's own bound
  45 + 15 x 4), below the Mi 9T's retransmission give-up (~115 s): that call still fails `ended`
  (below), only sooner. The numbers decide no outcome: shorter costs a few 0-byte packets, longer
  learns a death later. iOS and the desktops have no user timeout through this crate: there the
  kernel's retransmission give-up stands, and it alone bounds a connection DRAINING over a dead
  path (a call left in flight across an edge, or spared by a retry): until it gives up, that socket
  still counts against `MAX_OPEN_SOCKETS` = 4, so in the worst case a few such held sockets cap
  the opens. The web needs none of it: the relay closes an idle
  connection itself at 90 s, as an end the page reads (4004).

**What is still reported**: a connection that dies UNDER a call on screen (a Wi-Fi to mobile
handover mid-request) still fails that call `ended`, because it may have been carried out; the
retry then starts on a new connection. A fresh connection that cannot be opened is `unreachable`,
as before.

**The native watcher has none of this to fix** (`NativeMailWatcher.kt`): every request is its own
`HttpsURLConnection` with a read timeout (`READ_TIMEOUT_MS`, the 300 s wait + 60 s), so a dead path
ends a request as a transport failure the ladder retries, and it shows the member nothing - it posts
notices only.

## The TypeScript layers (`frontend/src/lib/mail/`)

- `transport.ts` - `ByteTransport` (`send`, `close`) and how one ended (`TransportEnd`:
  `peer_closed`, `closed_by_us`, `byte_cap`, `refused` with its `RelayRefusal`, `failed`);
  `MailTransportError` is `unreachable` (could not open), `closed`, or `refused` (the relay refused
  the account, `refusal` says why).
- `relayTransport.ts`, `tauriSocketTransport.ts` - the two implementations; `connect.ts` picks the
  platform's (`platformTransport`) and makes a stream opener (`mailStreamOpener`). The relay's idle
  close (4004) is an ordinary end, `peer_closed`.
- `tlsConnection.ts` - `TlsConnection`: one TLS session over one transport. It resolves once the
  handshake completes; a TLS error sends the alert the engine owes, then closes; `close` sends the
  close_notify, then closes the transport; the WASM session is freed exactly once. Its plaintext
  stream says HOW it ended (`end`): `tls_closed` when the server sent close_notify, otherwise the
  transport's end.
- `http1.ts` - HTTP/1.1 on BYTES: requests serialised one after the other on one connection,
  `Content-Length` counted in bytes, chunked bodies (extensions and trailers included), a body framed
  by the end of the stream, `1xx` skipped. **A body framed by the end of the connection is complete
  ONLY after close_notify** (`tls_closed`); any other end is a truncation, `HttpProtocolError`
  `ended` - otherwise an attacker on the path, or a cut, would hand the client a short body as whole.
  Bodies are capped at `MAX_BODY_BYTES` (64 MiB) and a chunk size at 8 hex digits. A request is
  refused before a byte is sent when its host or path holds CR, LF or a space, its path does not
  start with `/`, a header name is not a token, or it supplies `Content-Length`, `Host`,
  `Transfer-Encoding` or `Connection` itself (the serializer writes those). A connection that the
  server closes, that answered `Connection: close`, or that has bytes left over past an answer, is
  spent; a request on a spent connection is `not_sent` - it never left, so the caller may send it on
  a new connection.
- `soapClient.ts` - `ZimbraSoapClient`: JSON SOAP to `POST /service/soap` over ONE persistent
  connection, opened on first use and reopened when spent, or when it predates the app's last leave
  of the screen (`retire`, [above](#a-connection-is-reused-only-while-its-liveness-is-followed-2026-11-30)). **A call that failed `not_sent` is sent
  again exactly once, on a fresh connection** (lead, 2026-11-28, the review's F1-6): it was queued
  behind an answer that spent the connection, and `not_sent` proves none of its bytes left. A call
  that failed `ended` is NEVER re-sent: it left, and `SendMsg` is not idempotent. A fault is a `ZimbraFault` typed by its `Detail.Error.Code` and the HTTP status; the
  fault's `Reason.Text` and an unparsable body are NEVER copied into an error or a log line (server
  prose may carry the user's own data) - a parse failure says only its size and the error's name.
- `eligibility.ts` - `mailClassOf`, the class of an address against the contract (above).

Vitest, with a fake transport, a fake TLS engine and a fake stream (`frontend/src/test/mailFakes.ts`)
across `http1`, `tlsConnection`, `soapClient`, `relayTransport`, `tauriSocketTransport` and
`eligibility`; the device copy of the school address in `auth.miconnectSignOut.test.ts`.

### The end-to-end test

`frontend/src/lib/mail/mail.e2e.test.ts`, SKIPPED unless `CANARI_MAIL_E2E_RELAY` names a running
relay's WebSocket URL, token included. It sends an UNAUTHENTICATED
`{"Body":{"GetInfoRequest":{"_jsns":"urn:zimbraAccount"}}}` twice over one connection and expects
Zimbra's `service.AUTH_REQUIRED` fault (HTTP 500) both times: proof that bytes crossed the relay, the
WASM TLS and the HTTP client to the real mailbox and back, with no credential anywhere. To run it:
`bun run wasm:build`, then a chat-gateway binary with `JWT_SECRET`, `MAIL_RELAY_ENABLED=1`,
`MAIL_RELAY_UPSTREAM=partage.emse.fr:443`, and a `CORE_SERVICE_URL` + `INTERNAL_SECRET` that answer
`{"mailClass":"student"}` on `/api/internal/users/:id/mail-class` (a twenty-line stand-in will do),
and an HS256 token signed with that secret.

**Run 2026-11-27, passed** (before the review fixes and the class route): one connection, two calls,
89 ms; the gateway's end line read
`up 782 bytes (hs=1 ccs=1 alert=0 app=4), down 8116 bytes (hs=1 ccs=1 alert=0 app=6)`.

## Still open

- **The claim reaches MiConnect at a stable**: until then no account is eligible (above). The readings
  owed after it - a CAS student and a staff account, an older client, an Alumni-created account, and
  the MiConnect link the sign-in offers after a relay refusal - are [an entry](backlog.d/mail-client-for-the-school-mailbox.md#the-mail-eligibility-readings-owed-once-lot-1-and-its-claim-ship-real-miconnect-sign-ins-and-the-activer-le-mail-button-lead-2026-11-28).
- **Before the relay goes on in production**: the mail readings and the mail P2 fixes. The RENATER
  limits request and the D2 re-measure are dropped ([decisions](decisions/owner-decisions-of-2026-12-05.md));
  the register line went in with the dev flip.

## As built - lot 2

Lot 2 is the Zimbra client on top of the pipe: a session, a typed API over every call the screens
of lot 3 will make, and a small store. **Still nothing a user sees**: no route, no tab, no screen
imports it. Every file is in `frontend/src/lib/mail/`.

```
  MailStore (mailStore.svelte.ts)       runes: folders, list, selection, inbox badge, D1
      |
  MailApi (mailApi.ts)                   folders, lists, read, actions, send, drafts, files, directory
      |                                  builders: zimbraRequests.ts   parsers: zimbraParse.ts
  MailSession (mailSession.ts)           the token, its renewal, D7 classification, D8
      |            \
      |             sealedMailPassword.ts (D6)   mailLocalData.ts (D8 allowlist)
  ZimbraSoapClient (lot 1) - call() for SOAP, exchange() for the upload servlet and downloads
```

### The session (D6, D7, D8)

`MailSession` holds the Zimbra token in its own memory and nowhere else. It is built with the SOAP
client and a `MailContext` - the Canari account id, a getter for the session's device key, and
`mailAddress()`, the account's OWN school address. It is wired in ONE place,
`canariMailContext(userId, deviceKey)` (`mailContext.ts`), whose `mailAddress` is lot 1's
`schoolMailAddress()` (`stores/auth.ts`); the session itself reaches into no session module.

- **The sign-in is an address and a password** (owner, 2026-11-29, replacing the password-only
  sign-in of 2026-11-27): `signIn(address, password, remember)` takes the address the screen holds -
  PREFILLED from `mailAddress()` (the `school_mail` claim MiConnect named at the Canari sign-in, kept
  client-side by lot 1) when the device has it, typed otherwise ([the screen](#the-sign-in-screen)).
  **D1 before any sign-in still comes from `mailAddress()`** (`MailSession.eligibility()`,
  `MailStore.loadEligibility()`): the tab's verdict, not a relay refusal.
- An address `mailClassOf` (lot 1's `eligibility.ts`, held to `libs/contracts/mail-domains.json`) gives no class is refused BEFORE a byte is sent (`not_eligible`); then `AuthRequest`, then `GetInfoRequest`, whose canonical
  address is checked again (an alias may differ from what was typed - an ineligible one ends the new
  session on the server and is refused). The renewal does the same before ANY byte: it signs in to the
  address stored beside the password (the mailbox the member signed in to), which must be eligible
  and, while a session names its mailbox (`authName`), that one - an entry for another address, or an
  ineligible one, is removed.
- **A sign-out cannot be undone by an `await` in flight: the session EPOCH.** `signOut()`, a new
  `signIn()` and the erasure of a closed account bump it; a sign-in or a renewal captures it and
  re-checks it after every `await`. A token that comes back for an older epoch is ended on the server
  (`EndSessionRequest`) and never installed, and the call throws `not_signed_in`. The remembered
  write is gated too: `rememberMailPassword(..., stillWanted)` checks the epoch synchronously between
  the seal and `setItem`, inside the storage gate, so a sign-out that ran while the write waited
  behind a device-key change is not overwritten by it. Tested with the `AuthRequest` held, and with
  the write held behind `holdStorageForKeyChange`.
- A sign-in over a live session ends the session it replaces on the server. A password that cannot be
  stored (no device key, a storage that throws) still ends `ready`, typed `remembered: false` - never
  a session half open.
- **Renewal is driven by the server's answer, never a clock.** The token lasts about two days
  (measured) and the `lifetime` Zimbra sends is NOT read. A call answered `service.AUTH_EXPIRED` or
  `service.AUTH_REQUIRED` renews the session from the remembered password and is sent ONCE more: a
  fault is a refusal before the call ran, so the resend cannot do it twice (a connection lost
  mid-call is still never re-sent - lot 1's rule). Calls that saw the same token end share ONE
  renewal (a single promise; a call whose failure arrives after it finds the newer token and uses
  it). A renewal the network failed keeps the old token, so the next call is refused again and
  renews again - driven by that answer. A renewal that cannot succeed drops the token and the state
  asks for the password, saying why (`PasswordAskReason`: not remembered, refused by the server,
  unopenable under this device key, device locked, or `session_refused` - the server refused the
  token the renewal had just issued). In `needs_password`, a call throws `session_expired` at once and
  sends nothing: there is nothing to renew with. `resume()` goes through the same single renewal.
- **A remembered password the server refuses is FORGOTTEN at once** (`account.AUTH_FAILED` or
  `account.CHANGE_PASSWORD` at a renewal): a stale password replayed at every renewal would lock the
  school account.
- **Sign-out** drops the token and forgets the password before its first `await`, then sends
  `EndSessionRequest`, then closes the connection.

#### D6 - the remembered password, sealed under the device key

`sealedMailPassword.ts` is the backup recovery code's model, reused rather than reinvented
([auth](frontend/modules/auth.md#what-the-device-key-seals-and-what-a-pin-change-does-with-each)):

- the seal is `sealBytes` (AES-256-GCM, fresh IV) under the session's device key - on a phone the
  random key the hardware keystore holds, on the web and the desktop the PIN-derived key;
- the plaintext is `{userId, account, password}`: it opens only for the Canari account that sealed
  it, and a password is never tried against another mailbox;
- an entry the device key cannot open (or this build did not write) is REMOVED, at a renewal and in
  the re-seal of a key change: nothing will ever open it, and it is asked for again;
- the entry is `localStorage` `ACCOUNT_KEY.mailSealedPassword(userId)` - ciphertext only, never the
  password in the clear - written and read INSIDE the storage gate (`withDeviceKeyHeld`,
  `liveDeviceKey`), so a key change running meanwhile either re-seals it or is already done;
- every device key change re-seals it beside the stores (`moveRememberedMailPassword` in
  `pinChange.ts`, at both call sites of `moveDeviceRecoveryCode`), idempotently, and NEVER fatally:
  a password that could not move costs one password prompt, not a half-moved key change;
- EVERY Canari sign-out forgets it, the mail session or none (`clearAuthUnderway` in
  `stores/auth.ts`, through lot 3's `endMailOnSignOut`, which forgets the leaving account's entry
  before its first await; lead, 2026-11-29, reversible): a
  signed-out device holds no sealed password at all, so the offline guess below is open only while
  the account is signed in on that device. Held by `auth.mailPassword.test.ts`;
- the account deletion sweeps it (`exactKeys` in `accountLocalKeys.ts`).

Unticked, nothing is written and any earlier entry is removed: the token lives in memory only and
the password is asked again when it lapses.

**A SECOND SEALED COPY, ON ANDROID ONLY (lot 4b, owner decision 2026-11-28).** The native new-mail
watcher restarts at boot and after the process is killed, with no page to open the copy above. So
while the user ticked "remember" AND turned "Notifications de nouveaux mails" on, the page hands the
password to `MailWatchVault.kt`, which seals it under an **Android Keystore key**: AES-256-GCM,
generated inside the keystore (the TEE on a phone that has one), never exportable, with **no
user-authentication requirement** (the watch runs with the screen locked). The ciphertext is
`mail_watch/vault_<id>.bin` in the app's data dir, **credential-encrypted storage**: it cannot be read
before the user's first unlock after a boot, so the watch starts after that unlock. The associated
data names the Canari account. **On Android every forget path erases it through ONE op**, the
bridge's `forget` (`NativeMailWatcher.forget`, on the vault's single executor): the copy erased, every
native run it concerns stopped and joined, THEN - with `alsoCursor` - the account's cursor. It is the
ONLY deleter on Android (review of #4213, P3-2: a second, unordered Rust delete could remove an arm
sent after it, or let a run still going write the cursor back after D8). `forgetMailPassword` sends it
(a mail sign-out, unticked, a refused password, the Canari sign-out), `forgetNativeMailWatch` sends it
with the cursor (the switch off, D8, the account deletion), and a fact read false (the switch, the
mailbox ended, "remember" unticked) sends it from the controller too.
**A state NOT YET KNOWN never sends it** (1.8.4-alpha.7): `device_locked` (the mailbox resumed before
the Canari unlock put the device key in memory), `session_refused`, and `unavailable` (the school
reports the account inactive) leave the copy and the iOS refresh flag as they are - `nativeWatchWanted`
and `backgroundRefreshWanted` return `null`, decided per reason by `PASSWORD_ASK_IS_A_FACT` in
`mailWatch.svelte.ts`. Only `not_remembered`, `password_refused` and `remembered_unopenable` are facts,
and the path that read each already forgot the password. **Why:** on 1.8.4-alpha.6 a Mi 9T updated in
place opened the mailbox ~200 ms before its keystore unlock, read `device_locked`, and the controller
treated it as a fact read false: the copy was erased and the member asked for a password that was
still remembered. **The key's arrival is the event that resumes such a mailbox**: `watchMailTab`'s
second effect depends only on whether `globalSession.deviceKeyB64` is held, and `resumeOnDeviceKey`
warms up a `device_locked` session the moment it is - no timer, no retry loop. Held by
`mailWatch.coldStart.svelte.test.ts` and `mailClient.coldStart.svelte.test.ts`. **The server's `mail_mode` off
forgets EVERY copy whatever the client** (no client is built then, review of #4213, P1), and so does a
Canari sign-out that does not know the leaving account. Rust's `erase_vault` and `mail_watch_forget`
remain the erasure on the other apps (no copy exists there; the cursor does). One account's copy at a
time. The page sends `forget` unconditionally (it cannot know whether a native run goes); an `arm`
sent earlier is ordered before it and an `arm` racing it seals nothing.
**A remote revocation (a device revoked, the account deleted, "sign out everywhere") does not reach
the copy**: the server push that would have (`mail-forget`, a plain FCM data push that writes nothing
to Partage) was built inside mail lot 5, which the owner refused as a whole on 2026-11-29
([D11](mail-client.md)), so **the copy outlives a remote revocation until the app is next opened** on
that phone (its first fact read false erases it).
**The kill switch reaches the native run without the page (2026-12-05; re-review of #4213, P3-3).**
The `mail_mode` off used to reach the copy through the PAGE only, so a phone that rebooted after the
server turned the mail off, its app never opened, resumed the native watch from the copy and signed
in to Partage. Now the RUN asks the estate before EVERY sign-in (`NativeMailRun.signIn`, port
`mailMode`): one `GET <baseUrl>/api/version` - the `baseUrl` of the push context, the estate every
background call of the app talks to - read by `nativeMailModeOf`. **What a version document IS is the
page's rule** (`parseServerVersionInfo`, `appVersion.ts`): a JSON object with a non-blank `version`.
Within one, `on` signs in; `off`, or an absent or unknown `mail.mode` (the contract of
`version.service.ts`), erases EVERY copy as the page's mail-off forget does
(`NativeEraseReason.MAIL_OFF`, no cursor) and ends the run (`MAIL_OFF`) with no sign-in. Anything
that is not a version document (`{}`, a proxy's `{"message": ...}`, HTML, a non-2xx status) and a
transport failure are failures on the run's existing ladder: never a sign-in, never an erase. No push
context, or a `baseUrl` that is not a URL (`NO_ESTATE`: the copy names no estate to ask) ends the run
with no sign-in, erases nothing, is said at ERROR level (the run's `error` port, `Log.e`) and
SUSPENDS the copy until the page arms again. Every sign-in, not only the first: a watch nobody opens signs in
again when its Partage session lapses (about 48 h), and learns the switch then.
A forget that finds nothing (the mail-off forget of EVERY launch on a phone that never armed a copy)
is said at debug and starts no service; one that erased or stopped something tells the service only
when it runs (`forgetTellsService`, re-review P2). The page's forget is sent BEFORE its `page`
hand-off on the same ordered queue, so a hand-off never finds a stale copy (re-review P3-1).

**Offered everywhere, with no warning (owner, 2026-11-27, confirmed 2026-11-28, the review's I2).**
The exposure - a weak PIN leaves the sealed password open to an OFFLINE guess on the web and the
desktop, while the account is signed in there - is stated ONCE, as a fact of the design, in
[mail-client D6](mail-client.md#d6---the-remembered-password-owner-2026-11-28). Measured on Partage:
`AuthRequest` accepts the password ALONE, no second factor - so on the web and the desktop the
mailbox itself is protected by the PIN only.

#### D7 - the typed errors

`mailErrors.ts`: `classifyMailFailure` turns what a lower layer threw into ONE `MailError` by CLASS
and CODE, at the one seam every call goes through. The screens switch on `kind`.

| `kind` | From | What the session does |
|---|---|---|
| `bad_credentials` | `account.AUTH_FAILED` | at a renewal: forgets the remembered password, asks for it |
| `password_change_required` | `account.CHANGE_PASSWORD` | the same |
| `account_closed` | `account.NO_SUCH_ACCOUNT` answered to the session's OWN `AuthRequest` or `GetInfoRequest` (`FaultOrigin` `auth`) | D8 erasure, state `closed` |
| `account_unavailable` | `account.ACCOUNT_INACTIVE` (Zimbra's code for a locked or pending account too) | drops the token, state `unavailable`, NOTHING erased; the next `resume()` tries again |
| `maintenance` | `account.MAINTENANCE_MODE` | nothing: temporary, nothing erased |
| `session_expired` | `service.AUTH_EXPIRED`, `service.AUTH_REQUIRED`, HTTP 401 on upload/download | one renewal, one resend; if that fails, asks for the password |
| `not_found` | `mail.NO_SUCH_MSG` / `_CONV` / `_FOLDER` / `_ITEM` / `_PART` / `_UPLOAD`, `account.NO_SUCH_ACCOUNT` on any other call (it names ANOTHER account), HTTP 404 | - |
| `invalid_query` | `mail.QUERY_PARSE_ERROR`; a reader query whose parentheses do not balance, refused before sending | - |
| `not_sent` | lot 1's `HttpProtocolError` `not_sent`: the connection was spent before the request's turn | nothing; the request was never sent, so sending it again is safe, `SendMsg` included |
| `relay_not_eligible` | lot 1's `MailTransportError` `refused` `not_eligible` (close 4005) | this client NEVER opens again (`RelayRefusalGate`) |
| `relay_cap` | `refused` `cap` (4006: 20 new connections per rolling minute, connections held, bytes per hour) | the next open waits 60 s, doubling to 10 min, counted; refused here meanwhile, no byte sent |
| `relay_unavailable` | `refused` `unavailable` (4007: the relay could not read the eligibility) | OUR fault, logged at error level; the next open waits 5 s, doubling to 5 min |
| `incompatible` | lot 1's `MailTlsError` `incompatible`: a TLS this build cannot speak | nothing; permanent until an update |
| `too_large` | `mail.MESSAGE_TOO_BIG`, `mail.UPLOAD_REJECTED`, HTTP or servlet 413 | - |
| `quota_exceeded` | `mail.QUOTA_EXCEEDED` | - |
| `not_eligible` | an address `mailClassOf` gives no class (D1) | refused before sending |
| `not_signed_in` | a call with no token | - |
| `transport` | `MailTransportError`, `MailTlsError` (other kinds), `MailTlsLoadError`, `HttpProtocolError` (other kinds) | - |
| `server` | any other fault code, an unreadable answer, an answer missing what the call is for | - |
| `internal` | a throw no layer typed - logged as a defect | - |

#### D8 - a closed account

`account_closed` - `account.NO_SUCH_ACCOUNT` answered to the session's OWN `AuthRequest` or
`GetInfoRequest`, and nothing else (the same code on another call names another account) - erases
`mailLocalKeys(userId)` - an explicit allowlist, today the one sealed-password key, never a prefix -
and nothing else on the device, then sets the state `closed`; `MailStore` empties itself on that
state. `account.ACCOUNT_INACTIVE` is NOT a closure: it also covers a locked or pending account, so
it erases nothing (`account_unavailable`).

**The erase waits for a probe on Partage.** Which code Partage answers for a deleted account is not
measured (no closed account was available). Zimbra may answer `account.AUTH_FAILED` to the
`AuthRequest` of an account that no longer exists, so as not to say it existed: then a closed account
looks like a refused password - the remembered password is forgotten and asked for, but the D8
erasure of other mail data would not run. Today the allowlist holds only that password, so the
outcome is the same; a lot that persists mail must settle it on Partage first. D8 erases the device's mail data only on `account.NO_SUCH_ACCOUNT` answered to its own AuthRequest; if Partage answers a closed mailbox with `AUTH_FAILED`, D8 never fires and the closure reads as a wrong password (unmeasured). `resume()` leaves a closed
mailbox closed: only a new sign-in reopens one. **A lot that persists mail adds its key to
`mailLocalKeys`**, and `mailLocalData.test.ts` asserts the list.

### The API (`mailApi.ts`)

One or two calls through the session per method, returning the small types of `mailTypes.ts`
(Zimbra's abbreviations are read in `zimbraParse.ts` only):

- `folders()` - the tree under the root, mail views only, system roles by Zimbra's fixed ids (2
  inbox, 3 trash, 4 junk, 5 sent, 6 drafts); `u` absent is 0 unread.
- `conversations(...)` / `messages(...)` - `SearchRequest` newest first, paged by `offset`/`limit`,
  `more` read; the folder is named by ID (`inid:"2"`, quoted by `quoteSearchValue`, never a
  localised name) and the reader's query is ANDed in parentheses - refused as `invalid_query` when
  its own parentheses do not balance outside quotes, so a `)` cannot close the folder's scope. A
  screen that builds a term from text (`subject:...`) quotes it with `quoteSearchValue`.
- `conversation(id)` (`GetConv`, `fetch: 'all'`, `html: 1`), `message(id)` (`GetMsg`, `html: 1`):
  the defanged HTML (D9 still sandboxes it in lot 3), the text, attachments and inline images.
- `act(target, op, ids, ...)` - ONE `MsgAction` / `ConvAction` for every id (bulk), ops `read`,
  `unread`, `flag`, `unflag`, `move` (`l`), `trash`, `spam`, `not_spam`, `delete`. A conversation
  action carries Zimbra's target constraint `tcon`: it leaves alone the messages in Trash, Junk,
  Sent and Drafts unless that is the folder listed (the webmail's rule).
- `send(...)` / `saveDraft(...)` - `multipart/alternative` when there is HTML, uploads by `aid`,
  existing parts by `mid` + `part`, reply/forward by `origid` + `rt` + `irt`, the draft deleted on
  send (`did`) or overwritten on save (`id`). Every `OutgoingMessage` carries its own `suid`
  (`crypto.randomUUID()` when it is created), sent with `SendMsg`: Zimbra will not send one `suid`
  twice, so a second press or a resend cannot send the message twice.
- **Every request - a SOAP call, an upload, a download - goes through `ZimbraSoapClient.exchange`**,
  so lot 1's one resend of a `not_sent` request lives there and the three share it; a relay refusal
  met there or at the open holds the next open (`relayRefusalGate.ts`, the table above).
- `upload(...)` / `download(...)` - plain HTTP on the SAME connection (`ZimbraSoapClient.exchange`,
  added in this lot): `POST /service/upload?fmt=raw,extended` and
  `GET /service/home/~/?auth=co&id=..&part=..`, both with the `ZM_AUTH_TOKEN` cookie. The filename
  goes in `Content-Disposition` with every non-ASCII character, `"`, `&` and `\` as an HTML numeric entity
  (the webmail's own encoding; measured to round-trip `é`).
- `directory(text)` - `AutoCompleteRequest` with the school directory (`includeGal`).

`mailCompose.ts` prefills reply, reply-all and forward: the recipients (Reply-To first, the
original's recipients when the account sent it, never the account itself - its address AND its
`zimbraMailAlias` aliases, read by `GetInfo` - no duplicates), `Re:` / `Fwd:` (not translated, as in
every client; never doubled), the quote in text (`> `) and in HTML (`<blockquote type="cite">`), and
every attachment of a forward by reference. The quoted HTML is ALWAYS rebuilt from the text,
escaped - never the server's HTML, whose `dfsrc` remote images and markup would travel on under the
account's name. The attribution line
and the forwarded header are Paraglide strings (`mail_quote_attribution`, `mail_forward_*`).

### The store (`mailStore.svelte.ts`)

`MailStore` (Svelte 5 runes, memory only): the session state, the folder tree, the folder listed
and its search, the conversations (every page loaded, de-duplicated across pages), `hasMore`,
`loading`, the last typed `error`, the selection, and two derived values - `inboxUnread` (the D10
badge) and `eligibility` (D1, from the address the session names: `unknown` / `eligible` /
`not_eligible`). A list answer is applied only to the list it was asked for: every open bumps a
generation and an older answer is dropped. `act()` sends ONE call for the selection; an answer that
arrives after the list changed is not applied. A row leaving the folder or a flag is applied in
place; `read` / `unread` re-read the listed rows from the server instead of guessing their counts.
Then the folder counts reload - a reload failing after a reset is ignored, not shown. A sign-out or a closed account empties it.

### Tests

Vitest, with `FakeZimbra` (`frontend/src/test/mailFakes.ts`: a fake mailbox at the HTTP level over
lot 1's `FakeStream`): every builder (`zimbraRequests.test.ts`) and parser (`zimbraParse.test.ts`),
every fault to its kind (`mailErrors.test.ts`), the session - the renewal exactly once for three
calls that saw the token end, the refused password forgotten, the network-failed renewal retried by
the next answer, D8 erasing only its allowlist, maintenance erasing nothing, the sign-out order
(`mailSession.test.ts`) - the API's bulk actions, upload and download with their renewal
(`mailApi.test.ts`), the seal and its move by a key change (`sealedMailPassword.test.ts`), the
allowlist (`mailLocalData.test.ts`), the composer (`mailCompose.test.ts`) and the store
(`mailStore.svelte.test.ts`).

#### The end-to-end test of lot 2

`frontend/src/lib/mail/mailApi.e2e.test.ts`, SKIPPED unless `CANARI_MAIL_TEST_TOKEN_FILE` names a
JSON file `{ "authToken", "account" }` - a session TOKEN of the test account, never a password,
never committed. It reads `GetInfo`, `GetFolder`, a search restricted to
`subject:"[test Canari]"`, and one search of 500 messages over the whole mailbox whose answer must
exceed 64 KiB - of which only the count and the byte length are read (no real mail is read). With `CANARI_MAIL_TEST_SEND=1` it uploads a small
attachment with a non-ASCII name, sends ONE mail to the account ITSELF (subject
`[test Canari] ...`), reads it back and downloads the attachment. The transport is the relay when
`CANARI_MAIL_E2E_RELAY` is set, otherwise a plain TCP socket from the test process to
`partage.emse.fr:443` (the TLS is still the WASM's). Needs `bun run wasm:build`.

**Run 2026-11-27, passed** (Windows workstation, direct socket): read-only in 5.5 s, then with the
send in 4.1 s - the upload's entity-encoded filename, the send with HTML and an attachment, `GetMsg`
of the sent copy and the attachment download all round-tripped. **Rerun 2026-11-27 on lot 1's
fixes merged** (WASM rebuilt, direct socket, read-only): passed; the large search answered 500
messages in 242,732 bytes (about 237 KiB), framed whole through the WASM TLS and lot 1's HTTP/1.1.

### Still open after lot 2

- ~~**Archive**~~ decided in lot 3: "Archiver" moves to a root-level folder named `Archives`,
  created on first use ([below](#archiver)).
- **A mail cache at rest** does not exist yet: everything but the sealed password is in memory. A
  lot that adds one adds its key to `mailLocalKeys` (D8) and decides whether it is sealed under the
  device key (and then re-sealed by a key change).
- **The closed-account answer is not measured on Partage** (see D8): `account.NO_SUCH_ACCOUNT` to
  the session's own sign-in is Zimbra's documented code, but Partage may answer `AUTH_FAILED`. A
  lot that persists mail probes it before relying on the erasure.

## As built - lot 3

Lot 3 is what a user sees: the Mail tab, its screens, the HTML sandbox (D9) and the server switch
(D12), on top of lot 2's session, API and store - nothing of the data layer is duplicated. The
screens follow the mockups the owner validated on 2026-11-27 (Gmail-like rows, a compose button on
the phone, swipes, long-press selection, a folder drawer, three panes on a desktop).

### The switch (D12)

`platform_config.mail_mode` (`off` | `on`, default `off`, migration
`apps/core-service/src/migrations/033_platform_config_mail_mode.sql`), set from the admin's platform
page and served by `/api/version` as `mail.mode`, like `calls_mode`
([core-service](services/core-service.md)). The client reads it through `serverMailMode()`
(`stores/appVersionCheck.svelte.ts`); `utils/mailModesAgree.test.ts` holds every copy of the modes
equal. **Off, nothing of the mail runs**: no client is built, no socket opened, the tab is not drawn,
and `/mail` says the mailbox is not open yet.

### The tab (D10)

`navigation/places.ts` carries a `mail` place with `gate: 'mail'`: `shownPlaces(places, gates)` and
`mobileNavPlaces(gates)` drop a gated place whose gate is shut, and the three bars (`BottomNav`,
`NativeTabBar`, `AppSidebar`) draw from them, so they cannot disagree. The gate is
`mailTabVisible()` (`mail/mailClient.svelte.ts`): the switch is `on`, AND the account's eligibility
has been READ (`MailClient.eligibilityRead`, so the tab is never drawn and then withdrawn), AND it is
`eligible` - a known school address (owner, 2026-12-08, reversing 2026-11-29: no address yet no longer shows the tab, [the card](#the-activation-card-owner-2026-12-08) offers the MiConnect sign-in); an account whose last
MiConnect sign-in said it can never have one is `not_eligible`
([the three states](#eligibility)). Its badge is
`MailStore.inboxUnread` (`placeBadge.svelte.ts`). `/mail` is not in `MOBILE_SWIPE_PLACES`, so the
tab swipe never fights the row swipes, and it is a private prefix for robots
(`seo/resolve.ts`). The [section navigation](frontend/section-navigation.md) is unchanged otherwise.

`watchMailTab()` runs once per document (the bars call it): for the signed-in account with the
switch on, it builds the account's ONE `MailClient` (`mailClientFor`, which ends a previous
account's client first), reads its eligibility and, when eligible, resumes the session from a
remembered password so the badge has a count.

### The sign-in screen

**Nothing else to read** (owner, 2026-11-29: *"je ne veux pas autant de texte"*; 2026-12-08: the address is no longer a field).
`MailSignIn.svelte` is a title, the account's ADDRESS as fixed text, a PASSWORD
field (`autocomplete=current-password`), "Se souvenir du mot de
passe" (ticked by default, on every platform - D6), the button, and ONE muted line under the card,
"Les serveurs de Canari ne peuvent lire ni tes mails ni ton mot de passe" (the relay carries TLS ciphertext it cannot read, and the password is sealed on the device only; "never goes through Canari's servers" was refused as untrue of the relay).

- **NO ADDRESS IS EVER TYPED (owner, 2026-12-08, reversing 2026-11-29's "prefilled, and editable")**:
  the address is the account's own, `schoolMailAddress()` (`canariMailContext`, `mail/mailContext.ts`),
  drawn as FIXED TEXT with a lock and "L'adresse de ton compte MiConnect"; only the password is typed
  (the sign-in still sends that address; the logs never name it). The domain check, the typed-address
  field and the "why a typed address is safe" argument are gone: nothing typed can reach the relay.
  One rule on every platform, web and native.
- **No address on the device = no form and no tab.** `MailSignIn` with `address === null` (reachable
  only by a deep link to `/mail`) draws one line and the MiConnect sign-in. The way in is the feed's
  card ([below](#the-activation-card-owner-2026-12-08)).
- **The MiConnect link after a 4005 stays as the typed handling** of a class that changed
  (`relay_not_eligible`): under the password in the sign-in, AND - since 2026-12-08 - under the
  sentence of the LIST's error state (`MailList`, `onActivate`). **Why the owner saw the sentence with
  no link (2026-12-08):** the link existed only inside the sign-in form; a 4005 met by the badge's
  warm-up, or by the inbox load after a resume from a sealed password, lands in `store.error`, drawn by
  `MailList` - a bare sentence nothing could act on. Re-signing in with MiConnect stored the class,
  which is why it then worked. A 4005 met by the warm-up still shows the sign-in's link at once
  (`relayRefused`) and is HIDDEN from the moment the member presses "Se connecter" (`submitted`).
- **Nothing remembered is said before the device key is asked** (review of #4279): a renewal first
  reads whether a sealed entry EXISTS (`hasRememberedMailPassword`, no key needed), so an account with
  nothing remembered stays signed out (or is asked `not_remembered`) and never reads
  `device_locked`, a lock that would hide nothing.
- **A remembered mailbox is a known address, and a reload never draws the form** (owner, 2026-12-08,
  web 1.9.1: the form flashed for ~2.4 s, then the session renewed by itself). `MailSession.eligibility()`
  answers `eligible` when a sealed password is remembered, whatever the claim; and
  `MailSession.resumeOwed` (signed out AND a password remembered, typed, no timer) makes `MailScreen`
  draw a neutral loading panel - or the typed error with "Réessayer" when the warm-up failed with no
  device copy - instead of `MailSignIn`. It ends in `ready`, or in `needs_password` when the password
  is refused (which forgets it): only then is the form drawn. Test: `MailScreen.reload.svelte.test.ts`.
  Such a member (a remembered mailbox from before 2026-12-08) keeps the tab; a new one cannot type one.

#### The activation card (owner, 2026-12-08)

**The tab is shown for a KNOWN eligible address only** (`mailTabVisible`: `eligibility === 'eligible'`).
Three states, one rule each: an address on the device = tab, locked address, password; `unknown` (an
account signed in before the claim: no address, no "never" stored) = tab HIDDEN and
`SchoolMailActivationCard` on the feed (`mailActivationDue`: switch on and eligibility `unknown`) -
*"Ton mail de l'école arrive dans Canari"* / "Activer", `startSchoolMailActivation('/posts')`, after
which the sign-in stores the address and the tab appears; `not_eligible` (`NO_SCHOOL_MAIL`: Alumni-only,
or a claim without an address) = no tab, no card, no mention. The card is `FeedPromptCard`, the Alumni
link card's pattern: the cross records the help `prompt-school-mail` in `help_seen` (durable, per
account, never a timer; [register](compliance/register-of-processing.md) C25); the action records
nothing. The client cannot tell a CAS account from another before asking, so an Alumni-only account
signed in before the claim sees the card once: its re-sign-in stores `NO_SCHOOL_MAIL` and the card
leaves.

- **The privacy line.** The charter asks that every kept datum be declared ([principes](../principes.md),
  principle 1) - which the privacy policy and the register do, not this screen - and that things stay
  simple (principle 7). The former card ("Ce que Canari voit de tes mails - Rien...") and the
  remember hint are folded into the one line above; the full explanation stays on this page and in
  the privacy policy.

**Why "Activer le mail" looped (measured 2026-11-29, dev, Mi 9T).** The former screen, with no
address, offered only "Activer le mail" (a MiConnect sign-in). The client asks for `school_mail`
(`startOidcLogin`), but the LIVE MiConnect carries no `school_mail` scope mapping (0 of 21 scope
mappings, read-only) and its three Canari providers still include claims in the id_token: the lot 1
blueprints (`10-mappings.yaml`, `50-providers.yaml`) are applied to MiConnect only at a STABLE, and
lot 1 is in no stable yet. authentik drops a scope it has no mapping for, so core-service logs
`mail scope=not granted class=none` at every sign-in, hands no address, and the screen came back
unchanged - a loop. Dev uses `miconnect-canari-dev` on the SAME production MiConnect, so **dev cannot
read the claim before the stable that ships it**: the prefill and the relay's class appear on any
estate only once the blueprints are applied (`infrastructure/authentik/apply-blueprints.sh`). The
two-field screen removes the loop either way; the relay still refuses (4005) every account until the
class is written.

### The graphic-consistency pass (2026-11-30, `1.8.4`)

An audit of every reachable Mail screen on the Mi 9T against the Messages and Feed tabs and the
Settings pages, fixed in one pull request:

- **One header, one avatar.** The app header carries the member's avatar; the list's own header
  (hamburger, the folder's name) no longer draws a second, red one that did nothing when tapped.
  The folder drawer's account line keeps its avatar: it names the MAILBOX, and is the drawer's header.
- **The list ends clear of the floating "Écrire" button** (`fabClearance`, `pb-20`: the button's
  height and its 1rem offset, plus a gap) so the last row and the error line under it are readable.
- **The sign-in's password has an eye** (`Input`'s `reveal` prop: Paraglide names for "show" and
  "hide"; only a `password` field given them draws one - the app had no reveal pattern before).
- **Canari's register is "tu" everywhere, like the Mail screens, Sky, Le Cercle and MiConnect**
  (lead decision, 2026-11-30, reversible; the ecosystem's register,
  [authentik](infrastructure/authentik.md#rules-in-force)).
  This pass converted every string rendered in the Settings pages and their sections (Preferences,
  Notifications, Security with the change-PIN, Backup, Blocked, About, Storage, the minesweeper
  rows) and the two dashboard summaries beside the Settings tile. The remaining older "vous"
  strings (the profile page's own rows, the chat, the legal pages) are planned in
  [batch page](decisions/2026-12-17/ui-layout-batch.md#the-tu-voice) (done since).
- **"Notifications de nouveaux mails" is a row of the Notifications list**, drawn by the same
  `Toggle` (`layout="row"`) as every other: no icon tile, no divider, the switch on the right at the
  same geometry (the other rows had a hand-rolled 3rem switch beside `Toggle`'s 2.75rem one; they all
  use `Toggle` now). On Android a line under it says the persistent notification can be hidden from
  the system settings and the reception continues.
- **A mail banner says it is a mail on the web, a desktop and an iPhone** ("Mail de {sender}",
  `mailNotify.ts` `raise`): those banners carry no app-owned header, so a bare sender read as a chat
  message. Android's native builder draws its own "Mail" header and keeps the bare sender.
- **The sign-in's address is empty on a device that never saw a MiConnect sign-in granting
  `school_mail`: expected, not a defect** (the claim is live on production only with the `1.8.4`
  stable; see "Production MiConnect takes the claim from a STABLE only").

### The screens (`frontend/src/lib/components/mail/`)

| Component | What it draws |
| --- | --- |
| `MailScreen` | the state machine: sign-in, closed or unavailable account, or the mailbox - ONE column below `xl` (list, the conversation in its place, the folders in a drawer, the compose button), THREE from `xl` (folders, list, conversation), chosen by `overlayLayout()` so the column not drawn is not mounted |
| `MailList`, `MailRow` | search, filter pills (`all`, `unread`, `flagged`, `attachment` - Zimbra terms, `mailFormat.ts`), pull to refresh, paging on `nearViewport`, the row's avatar (a tap selects), long-press to select, swipes |
| `MailActionBar` | the selection bar (archive, trash, read or unread, more) and the conversation's bar |
| `MailFolderList` | system folders with unread counts, "Suivis" (`is:flagged` over the whole mailbox, the reader's search in its own parentheses so an `or` cannot escape it - `viewSearch`), "Archives", the user's folders; never a half list - no row before the tree first loads (a failed mailbox says so there), the last known tree kept when a refresh fails |
| `MailThread` | the conversation, oldest first (2026-12-10, [mail-thread](mail-thread.md)): the first folded, a "N messages" block for two or more read ones between, the last open at the bottom, Sent included, quotes behind a toggle; marked read as it opens (through the store, so the badge follows); its read and flag state follow every action the server applied to it, whoever pressed it (`MailStore.onActed`); attachments opened in the app's own viewers when they have one (pdf, image, video, audio: `MailAttachmentViewer`, 2026-12-16) and saved through `downloadDecryptedFile`, the one reporting path (the save picker, a toast with the outcome, an error toast); reply, reply all, forward |
| `MailCompose`, `MailRecipientField` | to/cc/bcc chips with the directory's suggestions (`MailApi.directory`, a request counter so a late answer never replaces a newer one), attachments uploaded as attached, sent as plain text through lot 2's `mailCompose.ts`; closing with something the reader WROTE saves a draft (`composeDirty`: a reply's or a `mailto:`'s prefilled recipients do not count), and every way out - the X, the scrim, Escape, system Back - goes through the composer's own `close`. **Below `sm` it is the whole screen** (owner, 2026-11-29): no scrim margin, no corners, the safe areas and `--keyboard-occlusion-bottom` padded inside it; from `sm` up the centred sheet. Done by `ModalOverlay`'s `phoneFullScreen` flag rather than a layer of the composer's own: the portal, the overlay stack's z-order, the history entry for Back and the double Escape binding stay ONE implementation, and only the plate's and the panel's classes vary |
| `MailHtmlFrame` | D9, below |
| `MailStatePanel` | every state: an error is an `alert` with "Réessayer" only when `mailErrorRetryable`, anything else a `status` |

Every typed failure has its sentence (`mail/mailErrorText.ts`, a `Record` over `MailErrorKind`, so a
new kind fails the build): `not_sent` is retryable (the request never left), `incompatible` is not
(an update is needed). The relay's three refusals have their own words and are not retryable as
pressed: not eligible ("Ton compte Canari n'a pas accès au mail de l'école") is final, a cap ("Trop
de connexions...") and an unreadable eligibility ("Canari n'arrive pas à vérifier ton accès...") are
held by the client's back-off (`relayRefusalGate.ts`). An action is ONE call for every id (`MailStore.act`); its failure is ONE toast in
the reader's words, never also kept as the store's `error` (which says a LIST failure). The folder
tree is loaded once per opened mailbox (`MailStore.ensureFolders`): the badge's warm-up and the
screen join the same load.

#### Archiver

`MailStore.archive(ids)` moves to the root-level user folder named `Archives` (`isArchiveFolder`:
no role, no parent, the name case-insensitive), CREATED on first use with `CreateFolderRequest`
(`fie: 1`, so a folder made meanwhile elsewhere is returned rather than doubled). A folder the
school's webmail user already made is reused. `parseCreatedFolder` gives a folder created under the
root `parentId: null`, as the tree does.

#### The gestures (`mail/mailGestures.ts`)

Arithmetic the row only paints: a swipe RIGHT archives, LEFT trashes; nothing to archive in the
archive folder, nothing to trash in the trash or junk (deleting for good is a press, never a slip).
The direction is decided once under the reply swipe's measured slop (`REPLY_SWIPE_LOCK_PX`); a
vertical stroke is the list's scroll. Past 96 px letting go acts; the row stops following at 160 px.
The touch listener is non-passive only on a coarse pointer.

**As built (owner, 2026-12-10, iPhone): the swipes are RIGHT = read / unread, LEFT = archive, and in
the archive folder LEFT = "Remettre dans la boite de reception" (`unarchive`, a move to the inbox
through the shared move path).** The list's `<ul>` carries `data-owns-horizontal-swipe`, so the shell's
tab swipe never arms on a stroke that starts on a row (it did: the row revealed "Marquer comme lu"
while the whole page slid, [section navigation](frontend/section-navigation.md)).

**"Deplacer vers" did nothing (same report, nothing logged at all).** The row menu CLOSED itself
(clearing the list's `rowMenu` state) and only then named the pick; the list's handler read the row
through a `$derived` of that state, already `null`, and threw before the screen's first log line.
Every menu entry was exposed, not only the move - the move was the one the owner pressed. Now the
menu names the pick FIRST and closes after, the list guards a missing row with a warning, and the
screen's move and action catches log (`MAIL-UI`) before showing the error pill. Pinned by
`MailList.rowMenu.svelte.test.ts` (it fails with `Cannot read properties of null` when the order is
reverted). The archive's row menu offers the way back and no "Archiver"; "Deplacer vers" lists every
folder but the one listed, Drafts and Sent.

### D9 - the HTML sandbox (`mail/mailHtml.ts`, `MailHtmlFrame.svelte`, `security/mailFrameScript.js`)

**Redesigned after the independent security review (lead, 2026-11-27).** A first idea - granting
`allow-same-origin` so the app could measure the frame - was REFUSED: it joins the mail's document
to the app's origin (the MLS keys, the sealed mail password), makes a same-site image load carry
the app's cookies, and sizing from `scrollHeight` loops without end on a `min-height: 100vh` or
`height: 150vh` mail. ONE mechanism now does the sizing AND the links. Layers, none trusted alone:

1. **The frame**: `<iframe sandbox="allow-scripts" srcdoc>` and nothing else - an OPAQUE origin
   (never `allow-same-origin`), no popup, no top navigation, no form. `allow-scripts` is for OUR
   one script.
2. **A CSP `<meta>`** in the frame's own head: `default-src 'none'; script-src 'sha256-<our
   script>'; img-src data: [https: after "Afficher les images"]; style-src 'unsafe-inline';
   font-src data:; form-action 'none'; base-uri 'none'`. A script of the mail revived past the
   cleaning pass is
   refused by the hash. A `srcdoc` frame also inherits its parent's policy, so the SAME hash is in
   the web page's (`WEB_POLICY_DIRECTIVES` in `security/cspDirectives.js`, which nginx's
   `csp.conf` in `infrastructure/local/Dockerfile.frontend` must equal) and the native WebView's
   (`tauri.conf.json`, `csp` and `devCsp`). The hash is written ONCE as a value
   (`MAIL_FRAME_SCRIPT_HASH`, next to the script's text); `mailFrameScript.test.ts` computes it
   from the text and fails, naming the new one, if any of the four disagrees. **The page's own
   `frame-src 'self'` is LOAD-BEARING for the mail frame** (second review, I-3): the frame is a
   frame of the app's page, so a change of that directive (web or Tauri) decides whether the mail
   is drawn at all, and must be re-read against `MailHtmlFrame` on every platform -
   `mailFrameScript.test.ts` holds it to `'self'`.
3. **A cleaning pass** over an inert `DOMParser` document: scripts, frames, plugins, forms,
   `base`/`meta`/`link` removed; every `on*` attribute, `ping`, `target` and `autofocus` removed.
   **EVERY
   `href`, on any element, by local name** (SVG `<a>`, `area`, `xlink:href` - review I1) is
   removed: a link's `https:`/`http:`/`mailto:` address (`isSafeMailLink`) moves to
   `data-mail-href` (with `role="link"`, `tabindex="0"`), anything else is dropped. An SVG
   `<image>` keeps its source only through the image rules. **Viewport-height lengths** (`vh`,
   `dvh`, `svh`, `lvh`, `vmin`, `vmax`) in style attributes and sheets become pixels (1vh = 8px),
   so a length cannot grow with the frame it sizes.

**Our script** (`MAIL_FRAME_SCRIPT`) posts two messages to the parent:
`{type:'mail-frame-height', h}` - the CONTENT's height, when it changed - and
`{type:'mail-frame-link', href}` when a `data-mail-href` element is clicked or gets Enter (a held
key's `repeat` ignored, M-1). **The height is read at a zero-height marker the script keeps last in
the body** (plus the body's bottom padding, border and margin), never from the html or body boxes:
those follow the frame's own height, and `html,body{height:100%} body{padding-bottom:1px}` made a
box measure grow the frame by one pixel a round up to the cap (second review, I-1). It is measured
on load, on every resource load (a capturing `load` listener - a body of fixed height does not
resize when an image arrives) and on a resize of the root or body. The
parent (`MailHtmlFrame`) accepts a message ONLY when `event.source` is its own frame's window, and
only in the two shapes `mailFrameMessages.ts` reads (a finite height; an address `isSafeMailLink`
accepts again). The height is drawn as is, CAPPED at 20000 px (`MAIL_FRAME_MAX_HEIGHT_PX`; beyond
it the frame scrolls inside, and the cap is logged): the cap is what proves the sizing ends,
whatever the mail's CSS. A link goes through `openExternal(href, { siteHandoff: false })` - the
app's ONE link path, Safe Browsing gate included, but NEVER the sibling-site sign-in handoff
(`openEcosystemSiteLink`): a mail is written by anyone on the internet (second review, I-2). The same
address pressed again while it is still opening is dropped - one gesture, opened once (M-1, an
in-flight marker, no clock). **A `mailto:` link opens Canari's own composer** (decided, lead
2026-11-27, M-6): `mailtoMessage` (`mailCompose.ts`) parses it by RFC 6068 by hand (`+` stays a
plus), keeps `to`, `cc`, `bcc`, `subject` and `body` only - a stranger's link chooses no sender,
reply-to or attachment - and only plain addresses; no Safe Browsing lookup and no `window.open`.
`window.open`'s `null` is NOT read as a failure (second review, M-2, not applied): with
`noopener` the HTML spec returns `null` even when the tab opened, so it cannot tell a blocked popup
from an opened one, and logging it would accuse every success.
Checked in headless Chrome on the preview: the frame reported its height, and a real click on the
gala mail's link opened it through `openExternal` in a new tab, the frame navigating nowhere.

**Remote images are blocked by default** (charter principle 3: a tracking pixel tells the sender
when and where the mail was read). `remoteImageCount` counts them - Zimbra's defanged `dfsrc`,
backgrounds, SVG images, video posters, a `<picture>`'s `<source srcset>` (dropped, its `img` is
what is drawn) and every CSS `url(...)` included - and "Afficher les images" adds `https:` to `img-src` for THAT
message only; an `http:` image is fetched as `https:` (review M1). **`cid:` images resolve only from
the message's own parts**: the reader downloads the inline parts it carries and passes them as data
URLs; a `cid:` it does not carry stays empty. A part is drawn inline only when it is an image
(`isImageMediaType`, which parses the media type off its parameters - review M3) with a
`Content-ID`, up to 5 MiB (`isInlineImagePart`, review M4); every other part, a bigger image
included, is listed as an attachment, so each part is either drawn or downloadable.

**The frame is drawn once its document is final, and each document is a new frame.** Drawn at once
and given the resolved `cid:` images a moment later, Chrome kept the FIRST document on screen - the
inline logo of the preview stayed broken although the frame's `srcdoc` held its data URL, and
setting the same `srcdoc` again showed it. So `MailHtmlFrame` waits until THIS message's inline parts
are settled (loaded or failed: `inlineFor === inlineKey`, which also keeps a previous message's
images from ever being used), and a new document ("Afficher les images") replaces the element
(`{#key}`) rather than navigating it in place. A download that never settles leaves the pending
state drawn and is logged after 15 s - a log, never a cut: no clock decides the document.

The frame's own default style (`mailFrameDocument`) has LITERAL values, not the app's tokens: the
frame is another document, which `app.css` never reaches, and a mail is written for a light page,
so the frame stays light in the dark theme.

**An attachment is saved under a bare basename** (`attachmentFileName`, review I4 and M-3):
directory parts, `:`, the characters Windows reserves (`<>"|?*`), control characters, the
bidirectional controls (U+202A-202E, U+2066-2069, U+200E/F - `exe.pdf` drawn as `fdp.exe`), leading
dots and trailing dots or spaces are removed before `downloadDecryptedFile`.

### The sign-out

`auth.ts`'s `clearAuthUnderway` (every Canari sign-out: by choice, expiry, revocation) calls
`endMailOnSignOut(reason, leavingUserId)` (`mail/mailSignOut.ts`), which runs the sign-out the
current `MailClient` registered - `MailSession.signOut()`: the token dropped, the remembered
password forgotten, the server told. **The leaving account's sealed mail password is forgotten
FIRST, in every case** (`forgetMailPassword`, review I3 and M-4): before any await, so a server that
does not answer cannot leave it behind, and whether or not this visit built a client - a password
sealed in an earlier visit is on the device either way. It never throws. `auth.ts` does not import
the mail client's graph. An account switch ends the previous client too (`mailClientFor`).

**The server's switch turned off** (`followMailSwitch`, review M5) ends the in-memory client and
the server session, but **KEEPS the sealed remembered password** (decided, lead 2026-11-27, M-5):
the switch is a kill switch, not the reader's choice to forget, so the mailbox resumes when it is
turned back on. Only a reader's sign-out of the mailbox, a Canari sign-out or D8 forget it
(`MailSession.signOut({ keepRemembered: true })` is the switch's alone).

### The dev preview

`/dev/mail-preview?view=` (`inbox`, `thread`, `html`, `compose`, `folders`, `selection`, `signin`,
`pending`, `error`) runs the real `MailScreen`, client, session, API and store over an INVENTED
mailbox (`src/test/mailPreview/mailDemoMailbox.ts` - every name and message made up - answering
through the tests' `FakeZimbra`). `+page.ts` answers 404 outside `vite dev`, and the preview is
imported behind `import.meta.env.DEV`, so no build contains it; `isSignedOutPath` lets `/dev/*`
through the sign-in guard under the same constant. The colours in its demo mails are the mails'
own (another document, out of the tokens' reach).

### Tests

`mailHtml.test.ts` (only our script survives; remote images blocked, then allowed and upgraded;
`cid:` from the message's own parts only; every link inert, SVG and `xlink:href` included, unsafe
schemes and `fr.emse.canari://` dropped; viewport units; media types; the inline cap),
`mailFrameMessages.test.ts` (the two shapes, the cap), `security/mailFrameScript.test.ts` (the hash
is the text's, and the same in the frame's, the web page's, nginx's and Tauri's policies),
`mailGestures.test.ts`, `mailFormat.test.ts` (including the saved filename),
`mailErrorText.test.ts` (every kind said, which ones retry), `mailSignOut.test.ts` (the password
forgotten with no client registered), `mailClient.svelte.test.ts` (the switch turned off ends the
client), the store's archive (created once at the root, reused) and whole-mailbox list,
`CreateFolder`'s request and answer, the gated places (`bottomNavNames.test.ts`), and the
components `MailSignIn` (no address field; the pending state and its button), `MailStatePanel` and
`MailHtmlFrame` (no frame before the inline parts settle, then ONE carrying them; a failed part
still draws it; allowing images is a new frame; the sandbox is `allow-scripts` alone; height and
links accepted only from its own frame, the height capped; a link opened without the handoff and
once per gesture; a `mailto:` to the composer). After the second review: the frame script run
against stand-ins (the content measured, so a frame grown one pixel a round reports nothing new; a
held Enter sends one link), `frame-src 'self'` held, `mailtoMessage` (`mailCompose.test.ts`),
`openExternal`'s `siteHandoff: false` (`openExternal.test.ts`), the password forgotten before the
server is told, and kept by the switch (`mailSession.test.ts`, `mailClient.svelte.test.ts`).

### Still open after lot 3

- **Links on a phone**: the path is `openExternal` on every platform now (no WebView default), but
  it has not been pressed on a device yet.
- **The composer sends plain text unless the reader formats or picks a font** (lead, 2026-11-27, relaxed
  2026-12-10): a reply quotes the original as `> ` lines, and an HTML half is built only for a formatted
  body or a chosen typeface ([below](#markdown-and-typeface-in-the-composer-2026-12-10)).
- **No reading on a phone yet**: the screens were seen only in the dev preview (headless Chrome).

## As built - lot 4

Lot 4 is D11's first version: a notification for each new mail, behind a switch that is off. It is
built on lot 2's session and API. **No server sees the password or a mail for it.** The server-side
path (Zimbra's alert sent to a service mailbox) is REFUSED (owner, 2026-11-29,
[decision 7](decisions/owner-decisions-of-2026-11-29.md)): Canari writes nothing to the member's mailbox.

### What was measured on Partage (2026-11-27, read-only, the owner's token)

- **`NoOpRequest wait="1"` is unusable on Partage.** The fault reads `Cannot execute a NoOpRequest
  with wait="1" without a session`. A SOAP session is never created for our calls.
- **A wait set works.** `CreateWaitSetRequest` on the account's messages (`defTypes="m"`) is
  accepted. `WaitSetRequest block="1"` then holds the request on the server.
- **How long a wait holds, by the timeout asked for:**

  | Timeout asked | Answered after |
  | --- | --- |
  | 60 s | 63 s, every time: twenty empty waits in a row, 63.0 to 63.4 s, `seq` unchanged |
  | 1 s or 15 s | about 33 s (the server has a floor near 30 s) |
  | none | 303 s (bun's own 300 s fetch timeout cut the first try) |


### A real change, measured on Partage (2026-11-28, one mail the owner approved, sent to himself)

The probe created a wait set, waited, sent one mail to the same account, and destroyed the wait
set on exit. What it read (no ids or addresses here):

- **`CreateWaitSetResponse`** carries `waitSet`, `defTypes` and `seq`, and `seq` is the STRING
  `"0"`.
- **A change answers** `{a: [{id, changeid}], waitSet, seq}`. `seq` is a string, and it moves at
  every wake.
- **One mail sent woke the wait TWICE:**

  | Wake | After the send | What it was | The inbox delta |
  | --- | --- | --- | --- |
  | 1 | about 0.1 s | the Sent copy | empty |
  | 2 | about 0.4 s | the delivery to the inbox | exactly the one test mail, unread |

- The delta's message carried the keys `cid`, `cm`, `d`, `e`, `f`, `fr`, `id`, `l`, `rev`, `s`,
  `sf`, `su`.

So **any** change to the mailbox wakes the wait, and **a wake with an empty inbox delta is
normal**: it logs at debug only and notifies nothing (`mailWatcher.test.ts`, "a mail sent wakes it
twice"). The parser (`parseWaitSetAnswer`) already read these shapes; nothing changed in it.

### The design: two questions, and neither is a clock

The design obeys "idempotence from durable state, termination from a proof". It splits the work
into two questions:

- **"Has anything changed?" is the server's answer.** The wait set blocks until the account's
  messages change.
- **"What is new to me?" is the device's durable answer.** The device keeps a cursor
  (`mailWatchCursor.ts`). It holds `{account, highest}`, the highest inbox item id already
  considered. Where it is kept (`MailCursorStore`):
  - **in the apps (Tauri)**, a native file `mail_watch/cursor_<id>.json` in the app data dir,
    written atomically (a temporary file, then a rename) by the Rust commands
    `mail_watch_cursor_read` / `_write` (`commands/mail_watch.rs`). A WebView may evict its storage;
    this file goes only with the app's data. Lot 4b's native Android watcher reads the same file;
  - **on the web**, `localStorage` under `canari_mail_watch_cursor:v1:<id>`. The browser may evict
    it (storage pressure, a cleared site): the next run then takes a baseline, so a mail that came
    meanwhile is not notified. It is never notified twice. Every read and write is guarded: a
    storage that throws is logged, never fatal.
  - The delta reads the inbox by id, newest first (`sortBy: idDesc`). It stops at the first id at
    or below the cursor. Zimbra hands out item ids in increasing order, so that id **proves** nothing
    older is new, whatever the page size.
  - **It pages by id, never by offset**: each next page asks for the items below the last one read
    (Zimbra's `cursor: {id, sortVal}`). An offset shifts when a mail lands between two pages; a
    cursor does not. Read-only probe, 2026-11-28: the page after the cursor starts right below it,
    with no overlap.
  - With no cursor (first run, another mailbox, after D8, the switch turned off), the delta takes a
    **baseline** and notifies nothing. Old mail is never announced as new. The baseline is the
    first NUMERIC id: an item of another mailbox shared into this one (`acct:id`) never sets it.

**The order of steps closes the gap.** The wait set is created FIRST. Then the delta is read. Then
the wait starts from the wait set's first `seq`. A mail that lands while the delta is being read is
still a change the wait set holds, so the wait answers at once.

**"Never twice" comes from writing the cursor before posting the notification.** A process killed
between the two loses that one notification, but never doubles it. A cursor that could not be
written posts nothing (logged as an error): the next read finds the same mail above the old cursor
and announces it then, once. **The session is checked before each step that counts**: a session
signed out or signed in again while the delta was read (`MailSession.generation` moved) writes no
cursor and posts nothing. The notification's id is the
message's (Android tag `canari_mail` + item id; web tag `canari-mail-<id>`; Tauri
`stableNotifId('mail:' + id)`), so a repost replaces the first one rather than adding a second.

**A mail read elsewhere is not notified.** A change that only reads, flags or moves mail wakes the
wait, finds nothing above the cursor, and posts nothing. A new mail already read elsewhere before
this device looks is skipped: only UNREAD items above the cursor are notified.

**What it cannot see, by construction:**

- **A mail MOVED into the inbox** (from another folder, by hand or by a rule run later) keeps its old
  id, below the cursor, so it is not notified.
- **A server-side filter rule** that files new mail out of the inbox at delivery means no notice for
  that mail: the watcher reads the inbox only (`inid:"2"`).

**A flood is one notice.** Beyond `MAX_SINGLE_NOTICES` = 5 new mails in one read (a week away, a
list), ONE summary says "N nouveaux mails" and opens the inbox; a second flood replaces it.

**No notice for a mail seen landing.** While the app is on screen on the Mail tab
(`mailTabOnScreen`), the list shows the mail arriving; the cursor still moves, nothing is posted.

**What the timers mean.** `WAIT_TIMEOUT_SECONDS = 60` is not a decision. It only keeps an idle
connection under the web relay's `IDLE_DEADLINE` (90 s, `mail_relay.rs`), with the measured 3 s
of overshoot; `mailWatcher.test.ts` reads both numbers. If the value were wrong:

- a wait would end with nothing, which costs one more empty round trip;
- or the relay would cut the wait, which is a transport failure and is retried.

In neither case is a mail missed or notified twice, because neither question reads the timeout.

**The retry ladder bounds only the rate.** It starts at 2 s and doubles up to a 5-minute cap
(`retryDelayMs`). The pause ends early when the network comes back (`online`) or the app returns on
screen. A lapsed or cancelled wait set (`admin.NO_SUCH_WAITSET`, the typed `wait_lost`, or a
`canceled` answer) is recreated at once **only after a wait that blocked normally**; one lost
before any such wait counts as a failure of the ladder, so a server that cancels every new wait set
is retried at the ladder's rate, never in a free loop.

#### An empty answer is a rate bound

A wait that answers with no change listed and the SAME `seq` is "empty". The watcher cannot tell an
ordinary idle wait from a `block="1"` the server did not honour: both answer exactly alike, and the
idle one was measured at 63 s on Partage every time (twenty empty waits in a row, 63.0 to 63.4 s,
table above). So empty answers in a row get their OWN short ladder (`emptyWaitDelayMs`): a pause of
2 s, doubling, capped at `EMPTY_WAIT_CAP_MS` = 30 s, before the next wait. Any answer that lists a
change (`a`) or moves `seq` resets it. The streak is logged ONCE, at debug, when it reaches the
cap - never per answer.

**This is a rate bound, not a heal.** It does not decide anything about mail; it only keeps a server
that never blocks from being asked in a free loop (at most about one wait per 30 s). Wrong for an
idle mailbox, it costs at most 30 s of extra latency and misses no mail: the next wait starts from
the stored `seq`, and a wait set answers at once with any change made since that `seq`. The failure
ladder above is untouched: an empty answer is a healthy answer, and resets it.

**The wait has its own connection** (`MailSession.callOver`), because lot 1's client serialises
calls on one connection. **The delta is read over it too**, so stopping the watcher closes that
connection and ends a wait OR a delta in flight. The run then releases its wait set best effort,
over a spare connection when the run's own was closed by the stop. A connection closed while it was
still opening is closed the moment it opens, and the call waiting on it fails typed (`closed`).
A run that ends by itself (a signed-out mailbox) tells the controller, which releases what it held
(the Web Lock, the Android service) and starts again only when a fact changes.

**A stop is typed as ours even when the stream had already ended another way (2026-12-14).** A
production log showed `POST /service/soap failed HttpProtocolError: HTTP ended: inside a line` at
WARN, 50 of 51 times within three lines of `[MAIL-WATCH] stop: a fact turned false`. `TlsConnection.close`
returned at once on a stream that had already ended (an OS or peer end that landed while the app
was off screen, the exchange's write still stuck in the paused IPC), so the order was never
recorded and `Http1Connection` read the earlier end (`peer_closed`, not `closed_by_us`) when the
exchange finally failed. The order is now a fact of its own, `PlaintextStream.closeOrdered`, set
on EVERY `close()`; the reader types the failure `closed_by_us` when the recorded end is ours OR
the order was given, whatever ended the stream first. A peer or read failure with no order given
is unchanged: `ended`, one WARN. The recorded `end` stays the real one. The same predicate types
a body framed by the connection end (`untilEnd`), so no read path decides it on its own.

Guarded by `http1.test.ts` (a stop ordered after a peer end: `closed_by_us`, no WARN; a peer end or
a read failure with no order: `ended`, one WARN; the same for a body framed by the end) and by
`mailWatcher.test.ts`, "stopping and restarting the watch": six rounds in which the run's
connection ends from the peer while its first write is stuck, the watch is stopped, the write
returns; no `MAIL-HTTP` WARN is logged and one connection (the session's own) stays open. Dropping
`|| this.stream.closeOrdered` from `endedError` fails both.

**Two caveats.** (1) Race order: a peer end still queued when a stop lands is also typed as ours,
since the order was given first or at the same time; one WARN is lost, accepted. (2) The production
cause is inferred from the code, not proven from the log: the next Android log should show a
`[MAIL-SOCKET] ended` or `the server sent its close_notify` line (a `MAIL-TLS`/`MAIL-SOCKET` end) BEFORE
the `[MAIL-WATCH] stop` line it is paired with. If the end line comes after, or is absent, this fix
is not the cause of that WARN and the exchange's own write path is the next suspect. The
`too_many_sockets` refusal (cap of four) is not addressed here.

**The watcher runs only while four facts are true, all of them read** (`watcherShouldRun`):

- `mail_mode` is `on`;
- the address is eligible;
- the session is `ready`;
- the switch is on.

Any one turning false stops it: a mail sign-out, a Canari sign-out, D8, the switch off, or the
server's switch off. **D8 erases the cursor and the switch** (both are on `MAIL_LOCAL_KEYS`, the
allowlist in `mailLocalData.ts`; the native cursor file through `mail_watch_forget`, also a step of
the account-deletion wipe). **Turning the switch off erases the cursor** once the run has stopped,
so turning it on again takes a new baseline: nothing that came while it was off is announced.

### The switch

"Notifications de nouveaux mails" sits in Settings > Notifications, shown only while the Mail tab is
(`MailNotificationsSetting.svelte`).

- It is per account and per device, **off by default**, stored as
  `canari_mail_notifications:v1:<id>` (`mailWatchSwitch.svelte.ts`).
- Turning it on asks the notification permission first. On a refusal the switch stays off and the
  row says why.
- Its one-line hint differs per platform:
  - Android: the battery cost of a persistent connection;
  - iOS: when the system allows;
  - web and desktop: while Canari is open.
- Charter principle 3: one gesture turns it off.

### What a notification says

`mailNotify.ts`:

- **The title** is the sender's name, else the address, else `mail_sender_unknown`.
- **The body** is the subject, else `mail_no_subject`.
- **Never the body of the mail.**
- **The lock screen** shows a public version that names neither sender nor subject
  (`mail_notif_public_title`). On Android this is `VISIBILITY_PRIVATE` + `publicVersion`.
- There is no in-app lock-screen privacy setting in Canari. The OS setting decides, as for chat.
- **A tap opens the conversation in the Mail tab**:
  - Android: the deep link `fr.emse.canari://mail/<conversation id>`, which `deepLinkRoutes.ts`
    maps to `/mail/<id>`. The native side accepts only that shape (`mailNoticeOf`, an allowlist).
  - iOS and desktop: the notification plugin posts it under `stableNotifId('mail:' + id)`, and the
    page's ONE notification-tap listener (`useNotifications.svelte.ts`, `routePageNotificationTap`)
    opens the thread by that id - the same listener that routes a chat notification the page raised,
    so neither answers "not ours" for the other's taps.
  - Web: the notification's click handler.

### Per platform

- **Web and desktop:** the watcher runs while the app is open. On the web, a Web Lock per account
  (`canari-mail-watch-<id>`) makes exactly one tab watch.
- **Android: a backgrounded page never watches.** The owner of the watch is decided by ONE durable
  fact, the sealed copy ([why, and the alternative refused](#android-the-sealed-copy-decides-who-watches-184-alpha6)):
  - **"Remember" ticked, switch on:** the page arms the sealed copy (`arm`), then hands the watch to
    the NATIVE watcher (`native`), which runs under `MailWatchService` while the app is open and
    after it left the screen alike. The page runs no loop of its own.
  - **"Remember" unticked:** nothing can be sealed, so the page watches **on screen only** (it claims
    first, and stops when the app leaves the screen) and holds no service. Background alerts are not
    possible then, and the switch's hint says so (`mail_notif_setting_hint_android_not_remembered`):
    reconnect with "remember" ticked to get them.
- **Android: `MailWatchService`**, a foreground service, the K-9 model, held for the NATIVE watcher.
  - Its type is **`specialUse`**: `dataSync` is capped at 6 h a day on Android 15, and
    `remoteMessaging` does not fit a client that only receives.
  - It holds a persistent, MINIMUM-importance, silent notification (channel `canari_mail_watch_min`; see [the quiet notification](#the-watch-notification-is-minimum-importance-2026-12-24)).
    **It carries a title only, "Réception des mails" / "Receiving mail"** (owner, 2026-11-30, on
    1.8.4-alpha.7: no explanatory text). The title is what a foreground-service notification owes:
    Android requires a notification so the reader can tell the service runs, and Play's `specialUse`
    declaration asks for a use the user can perceive - neither asks for a body. The line it carried
    before ("Canari te prévient dès qu'un mail de l'école arrive. Masquer cette notification n'arrête
    pas la réception.") is gone with its resource. From Android 14 a foreground-service notification
    can be swiped away and the service keeps running, measured on the Mi 9T (Android 16) on
    1.8.4-alpha.5 (the service record stayed after the notice was dismissed). Below Android 14 a
    swipe is ignored and the notice is hidden from the channel's settings.
  - It is `START_STICKY` while a copy is armed, and it leaves when the copy is forgotten (switch off,
    a sign-out, the password refused) or the native run ends by itself. A page coming or going ends
    nothing.
  - Lot 4 held it for the page's own watcher, and left with the page. That hold is gone (no `start`,
    no `stop`, no PAGE mode): a page that watches only on screen needs no foreground service.
  - Android refuses a foreground start from the background. **Nobody watching is repaired from
    durable state, never from a page round trip**: at every `MainActivity.onResume` (the one moment a
    foreground start is always allowed), `MailWatchService.onAppOnScreen` resumes the native watch when
    nothing is held, a copy is sealed and the page does not hold the watch (`resumeOnScreen`). That
    covers a hand-over that arrived off screen (`decideHandToNative`: `DEFERRED_OFF_SCREEN`) and a
    relaunch whose page cannot arm yet (the device key locked). **A run that ended in a way the copy
    cannot change SUSPENDS that copy** (`nativeEndSuspendsCopy`: the account inactive at the school,
    a crash): a mark beside it (`suspended_<id>`, written only if no newer copy was sealed since the
    run opened it) makes `resumeOnScreen` skip it, so a return on screen does not flash the
    notification, sign in to Partage and leave again each time. The next arm clears the mark (a new
    document, or the page's facts moving), and so does a forget. With the watch held, the same hook
    redraws its notification only when the app's language changed since it was drawn (`Redraw`,
    `redrawWanted`), so an in-app language change reaches it at the next return on screen.
  - New-mail notices are posted natively (`MailWatchBridge.post`) on the channel `canari_mail_v3`
    (HIGH: a heads-up banner, [below](#a-new-mail-pops-up-the-heads-up-channel-owner-2026-11-30)),
    bundled under one silent group summary. They are silent while a call holds the sound.
  - **The group summary is re-posted with every notice as an identical in-place update.** On
    1.8.4-alpha.7 two mails 20 s apart "flickered" on the Mi 9T: `post` re-posted the summary after
    every notice (`postGroupSummary`), each time with the Builder's default `when` (the post time).
    Android ranks a notification by a given `when`, else by the ranking time of the instance it updates
    (`NotificationRecord.calculateRankingTimeMs`), so each re-post re-sorted the bundle. The summary
    now carries `when` 0 (`MAIL_GROUP_SUMMARY_WHEN`, no time shown) and `setOnlyAlertOnce`, so a
    re-post changes nothing the shade sorts or alerts on. No "is it shown already" read decides it:
    `notify` is asynchronous, so a burst could read the shade before the first summary landed (review
    of #4319) - an identical update needs no read, and a summary the reader dismissed comes back with
    the next mail. The ongoing notification was not touched between the two mails (the Canari logcat
    shows the two `item N notified` lines and nothing else), and nothing cancels a mail notice before
    posting. The bundle forming when a second notice joins the first is the platform's own layout
    change, not a re-post.
  - **The page reaches the native side through one web message listener**, `window.canariMail`
    (`WebViewCompat.addWebMessageListener`), not a JavaScript interface: Android delivers only
    messages from the app's origin (`http://tauri.localhost`; any in a debug build), and
    `mailBridgeMessageAccepted` drops one not from the top frame, so a mail's sandboxed frame cannot
    drive it. Each message is one JSON op: `notify`, `summary`, `view`, and lot 4b's `page`, `native`,
    `claim`, `arm`, `forget`, `release`.
  - **No notice while the reader looks at the Mail tab**, as the page does: the Mail route says
    whether it is shown (`view`, and a new document says `false` unless its Mail route already spoke),
    and the native watcher posts nothing while it is shown AND the app is on screen
    (`nativeNoticesPosted`); the cursor is written all the same. The flag belongs to ONE document,
    so the native side resets it whenever that document may be gone without its teardown having run
    (a WebView attached or detached): a stale `true` would otherwise silence
    every notice of an app relaunched in front, its cursor advancing past them. A new document's `page`
    does NOT reset it (`mailTabShownAfter`): a notice tap that cold-starts onto the Mail tab has its
    route say `view true` first.
  - Pure decisions live in `mail/MailWatch.kt`, tested by `MailWatchTest.kt`.
- **iOS: `BGAppRefreshTask` `fr.emse.canari.mailRefresh`**, best effort (`canari_ios.mm`).
  - In the foreground, the watcher runs as anywhere else.
  - In the background, each run asks the page for ONE check (`window.__canariMailRefresh`). The
    check resumes the mailbox from the sealed password if it can, then reads the delta.
  - Whether to keep asking is the flag file `mail_watch_on` in the app data dir. The Rust command
    `mail_watch_flag` writes it, and only the events that change the want write it
    (`backgroundRefreshWanted`). It is left alone while a fact is still UNKNOWN (no server answer
    yet, no client yet): only a fact READ turns it false.
  - A request is submitted when the app enters the background and after each run.
  - **A cold launch by the system** has no page yet. The native side keeps the run pending, asks
    the page once its WebView exists, and the page answers only once its facts are decided (it
    sets `__canariMailRefreshReady` and dispatches `canari:mail-refresh-ready`); the task's
    expiration handler drops a run still pending. **Unverified**: whether a page loads within the
    system's background budget on a cold launch has not been read on a phone. Until MAIL-N reads
    it, an iPhone may notify only after a refresh that found the app already in memory.
  - **Since 2026-11-29 a second wake runs the same check**: the server's periodic silent push
    ([lot 4c](#as-built---lot-4c-the-iphones-periodic-mail-check-ios-path-a)).

### A new mail pops up: the heads-up channel (owner, 2026-11-30)

**The reading.** On 1.8.4-alpha.7 (Mi 9T), the owner "did not see the notification appear": the mail
notice and its group summary sat in the shade at `importance=3` (DEFAULT), and Android draws a
heads-up banner only at HIGH. Canari's chat messages (`canari_messages_v3`) are HIGH, and the owner
expects a new school mail to pop up as they do.

**The decision: HIGH, on a new channel id.** An app cannot raise a channel's importance once it
exists, so the HIGH channel is **`canari_mail_v3`** (`_v2` before 2026-12-09, see [sounds](frontend/sounds.md#a-channel-sound-is-stored-by-name-never-by-numeric-id-2026-12-09)) (`MAIL_CHANNEL_ID`), and `canari_mail` is
superseded (`SUPERSEDED_MAIL_CHANNEL_IDS`), as `canari_calls` was by `canari_calls_v2`.

- **The reader's choice is carried, never overridden** (`mailChannelImportance`, JVM-tested). Before
  deleting the old channel, `MailWatchBridge.ensureChannel` reads it. An importance the reader SET
  there (`hasUserSetImportance`, Android 10+) is the new channel's - lowered, blocked, or even kept at
  DEFAULT by hand. An old channel the reader never touched, or none (a fresh install), gives HIGH. On
  Android 9, which cannot say who set it, anything but the DEFAULT the app created is read as the
  reader's. The sound turned off, the vibration, the lock-screen visibility and the badge are carried
  too, a ringtone they picked included (`setSound(old.sound, old.audioAttributes)`).
- **Who gets banners without a new gesture** (the owner's decision): a reader who turned the switch
  on before this change and never touched `canari_mail` in Android's settings gets the heads-up with
  no new opt-in - their switch already said "tell me". A reader who changed that channel keeps what
  they set.
- **The flood notice** (`postSummary`, more than five new mails at once) is on the same channel and
  alerts at every replacement, deliberately: each replacement stands for new mails.
- **MIUI / HyperOS** (the Mi 9T) has its own per-app "floating notifications" switch, off by default
  for many apps, which hides the banner whatever the channel's importance. Canari's chat banners show
  on the bench phone, so it is on there; a reader without banners checks it first.
- **When**: at the watch's start (`MailWatchService.enterForegroundOnly`) and before any notice, so
  the move happens as the watch begins, not at a mail. Deleting the old channel takes down the mail
  notices still shown on it, once. The delete runs at every `ensureChannel`, before its early return
  (as `CanariApplication.deleteSupersededChannels` does): a process killed between the create and the
  delete would otherwise leave the dead channel for good.
- **Charter principle 3, your attention is not for sale** ([principes](../principes.md)): the heads-up
  is OPT-IN twice over. The switch "Notifications de nouveaux mails" is off by default and the reader
  turns it on to be told; the channel stays theirs, lowered in one gesture in Android's settings, and
  a lowered channel survives this move. A school mail the reader asked to be told about is the
  essential, not a lure, and it alerts once per mail - never again for the same one (the cursor), and
  the summary never alerts.

### A notice goes when its mail is read (2026-12-01)

**The reading.** On 1.8.4-alpha.8 (Mi 9T) the owner read two test mails elsewhere (the school
webmail; another phone or Canari's web client is the same case) and both notices stayed in the shade.
Nothing ever cancelled a mail notice: the delta looks only ABOVE the cursor (`fresh = above.filter {
it.unread }` in `NativeMailRun.kt`), so a mail already notified was never looked at again, and
`MailWatchBridge` only posted.

**What wakes the watch is already there.** The wait set is created on the account's messages
(`defTypes="m"`), and ANY change to them answers the wait - a flag change included. Measured on
Partage on 2026-11-28 ([above](#a-real-change-measured-on-partage-2026-11-28-one-mail-the-owner-approved-sent-to-himself)):
one mail sent woke it twice, the second wake being the delivery; [the design](#the-design-two-questions-and-neither-is-a-clock)
already reads "a change that only reads, flags or moves mail wakes the wait". A mail read in the
webmail clears its `u` flag, which is a change to that message, so it answers the wait. No timer is
added: the recheck rides the wake-up the server already sends. (That a READ wakes it is the design's
statement, not a separate measurement: the Mi 9T reading below is what proves it.)

**The design: a durable list, rechecked at every wake.** Pure rules in `mail/MailShown.kt`
(`MailShownTest`), the run's use of them in `NativeMailRun.recheckShown` (`NativeMailRunTest`), the
file and the shade in `MailShownNotices.kt`.

- **The list.** The native watch keeps the ids of the single notices it shows in
  `mail_watch/shown_<id>.json`, beside the cursor, written atomically
  (`{"v":1,"token":...,"boot":N,"ids":[...]}`). A process restart reads it back, so a notice posted
  before a kill is still followed. Each id is written BEFORE its notice is posted: a process killed
  between the two leaves an id whose cancel is a no-op, never a notice nobody will take down. The
  list follows at most `MAIL_SHOWN_CAP` = 50 notices (Android keeps at most 50 per app): a new one
  beyond it pushes the oldest out, and that one's notice is cancelled with it.
- **The list holds only notices that may still be shown - by facts, never by reading the shade.**
  A stale id (its notice gone, its mail still unread) kept the group summary up with no child under
  it: X and Y listed, a reboot, Z posted and read elsewhere - Z's cancel left [X, Y], and the summary
  stood alone (the review of #4338, M1). Every way an id could outlive its notice is closed by a fact:
  - **A reboot** removes every notification of the app. The list records the boot it was written in
    (`Settings.Global.BOOT_COUNT`), and a list of an earlier boot reads as EMPTY (`mailShownRead`,
    `OTHER_BOOT`, `MailShownTest`). The boot count, not a `BOOT_COMPLETED` erase: a run that starts
    before the broadcast (a restarted process) could post a notice the erase would then forget.
    **Unverified**: whether a SOFT reboot (`system_server` restarting without a kernel reboot) moves
    `BOOT_COUNT`; the reading's optional item says.
  - **The Canari sign-out** (`clearAccountNotifications`) cancels the mail notices and drops every
    list in ONE locked step (`MailShownNotices.signedOut`), the listed ids cancelled by id first (the
    shade lags a `notify`).
  - **Notifications off for the app, or the mail channel blocked**: nothing is posted and nothing
    listed (`areNotificationsEnabled`, and the channel's importance `IMPORTANCE_NONE`, read under the
    lock - a blocked channel's `notify` succeeds and shows nothing).
  - **A block while notices are shown**: Android cancels the notices of the app or the channel it
    blocks and tells nobody else. `MailNoticeBlockReceiver` (manifest, `APP_BLOCK_STATE_CHANGED` and
    `NOTIFICATION_CHANNEL_BLOCK_STATE_CHANGED`, both sent by the system to this package only) drops
    every list under the lock on a BLOCK of the app or of `canari_mail_v3`
    (`mailShownDroppedByBlock`, `MailShownTest`); an unblock or another channel drops nothing. `MailWatchBridge.post` returns whether it handed the notice to `notify`; one
    it did not (a `SecurityException`) leaves the list again.
  - **The residual: a force-stop** (Settings > Apps > Force stop) removes the app's notifications.
    It is unreported before Android 11, and ambiguous after: `ApplicationExitInfo.REASON_USER_REQUESTED`
    (which `reportPreviousProcessExit` already reads) also covers an app update on some releases, so
    acting on it could drop the ids of notices an update left in place. It is not acted on. Its ids stay until each mail is read, deleted or
    moved; until then the summary is re-posted only with a new notice, so the lone summary needs a
    force-stop, a new mail, and that mail read while the older ones stay unread.
- **The recheck.** Once at the start of every run (after the wait set is created, before the delta)
  and at every wake-up that reports a change (before the delta), the run asks, in ONE request, which
  of exactly the listed ids are still unread in the inbox: `SearchRequest` with the query
  `inid:"2" item:{<ids>}` and a limit of the list's size (`mailShownCheckRequest`). A listed mail that
  is absent from the answer (deleted, or moved out of the inbox) or present without the `u` flag
  (read) has its notice cancelled and leaves the list (`mailShownCheckOf`). An answer that says
  `more` cannot prove anything and cancels nothing. An empty list asks nothing.
- **The summary.** The list emptied, the bundle's group summary (`canari_mail_group`) is cancelled
  (`mailGroupSummaryAfter`). While notices are left it is NOT touched: its content never changes (a
  title, no count, `when` 0), so a refresh would change nothing, and posting nothing is the surest way
  to keep #4319's no-flicker rule (it never re-sorts and never alerts again).
- **The faults.** The recheck's call is an ordinary call of the run: a transport failure or a lapsed
  session goes to the run's ladder as any call does. A fault of no other meaning (say
  `mail.QUERY_PARSE_ERROR`, were Partage to refuse the `item:` form) or an unreadable answer cancels
  nothing and is said at ERROR level: the watch itself goes on, and the next wake asks again.
- **One lock for the list and the shade.** The run's post, the recheck's cancel, a dismissal and a
  tap each change the list and post or cancel under ONE lock (`MailShownNotices`), so an emptied list
  cancelling the summary can never interleave with a post adding a notice and re-posting it: the
  NotificationManager receives the two in the lock's order. Cancel first, then the list shortened: a
  kill between the two leaves an id whose next cancel is a no-op.
- **The logs (the NOISE rule).** A recheck that cancelled something is ONE info line: `recheck:
  checked N, cancelled K (<ids>) read, deleted or moved - group summary kept|cancelled, flood notice ...`; it names the GROUP summary (`canari_mail_group`), never the flood notice (`canari_mail_summary`), whose own cancel is a second line from `MailShownNotices`. One that changed
  nothing is a debug line, and so is an empty list. A dismissal or a tap that changed the list is one
  info line from `MailShownNotices`.

**A notice the reader dismissed or tapped leaves the list by the system's own event for it.**

- **Dismissed** (a swipe, "clear all"): each followed notice, and the group summary, carries a delete
  intent to `MailNoticeDismissReceiver` (`exported="false"`, explicit) naming the account and the item
  (`MAIL_SHOWN_ALL` = 0 for the summary: dismissing a bundle takes its children with it). Android sends
  it when the READER removes the notice, never when the app cancels it.
- **Tapped**: an auto-cancel notice removed by a tap sends NO delete intent, so the tap's own intent
  carries the same two extras and `MainActivity` (`onNewIntent`, and `onCreate` for a cold start -
  never a re-delivered intent, `FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY`, which for the summary would empty
  the list of newer notices) takes it off the list. The group summary's tap uses request code -1, not
  the flood notice's 0: two activity intents that differ only in their extras are ONE PendingIntent
  (`Intent.filterEquals` ignores extras), and `FLAG_UPDATE_CURRENT` would hand one's extras to the other.
- **Why events, and not `NotificationManager.getActiveNotifications()`.** Reconciling the list
  against the shade was the other option, and it is a race: `notify` is ASYNCHRONOUS (the review of
  #4319 met the same fact), so a reconciliation can run between a post and its landing and drop the
  id of a notice that is about to show - which would then never be taken down, the very defect. The
  platform's per-app enqueue rate limit can also drop a post silently. An event, by contrast, is sent
  only after the notice was shown and only for that notice: it cannot fire early. **What no event
  reports** (a reboot, a force-stop, the Canari sign-out's cancel of the mail tags, the one-time
  deletion of the superseded channel) was the M1 defect above: the reboot and the sign-out are now
  facts the list follows, and the force-stop is the residual named there. The one-time deletion of
  `canari_mail` predates the list (no id was ever listed for a notice on it).
- **A tap or a dismissal must carry the list's token.** `MainActivity` is exported, so any app can
  send it the two extras; the list holds a random token (`SecureRandom`, kept across boots, gone with
  the list) and every notice's tap and delete intents carry it. Only the system and this app see a
  PendingIntent's extras, so an intent without it changes nothing and is said at ERROR
  (`mailShownTokenAccepted`).
- **Accepted race: a dismissal against a post.** The reader swipes the bundle away while the run is
  posting a new notice: the delete intent of the summary (`MAIL_SHOWN_ALL`) can be delivered after the
  post listed the new id, and takes it off the list although its notice is shown. That notice is then
  not taken down when read - and worse, it stays in the group, so the next summary cancel (another
  listed mail read) takes it down although its mail is still unread: **a single unread notice can be
  silently removed**. The window is the delivery of one broadcast; closing it would need the
  summary's intent to name the ids it bundled when it was dismissed, which `FLAG_UPDATE_CURRENT`
  cannot give.
- **The list goes with the cursor** (the switch off, D8, the account's wipe): `MailShownNotices.erase`
  cancels every notice it names and the summary, since no watch will take them down after that. On
  Android the bridge's `forget` is the only deleter of the cursor, so the Rust `forget` (never called
  there) does not name the list.

**The flood notice is one group on the list (2026-12-05).** Beyond five new mails at once the watch
posts ONE notice, "N nouveaux mails" (`canari_mail_summary`). Its mails' ids are kept on the list as
`flood` beside the single notices (`mailShownText`, the key optional: a list written before reads as
no flood), capped at `MAIL_SHOWN_CAP` of the newest (`mailShownFlooded`), written BEFORE the notice is
posted (`MailShownNotices.postFlood`). A new flood REPLACES the group, as its notice replaces the
last one. The recheck asks for the singles and the flood in the same one request
(`mailShownChecked`), and the flood notice is cancelled once NONE of its mails is still unread in the
inbox (`mailShownCleared`, `MailShownTest`): it stood for all of them, so it stays while one is
left. It is not in the bundle, so the group summary's rule is untouched. Its tap and delete intents
carry `MAIL_SHOWN_FLOOD` (-2; -1 is `getLongExtra`'s "none") and take the group off the list; its tap
uses request code -2, apart from an untracked flood's 0 (the page's), so neither strips the other's
extras. The sign-out, a block and the forget cancel it with the rest.

**iOS: the same list and recheck, in the page (2026-12-05).** The page's watcher posts the iOS
notices through the notification plugin, so the page keeps the list (the pure rules in
`mailShownRules.ts`, the file, its lock and the take-down in `mailShownNotices.ts`; tested in
`mailShownNotices.test.ts`, `mailNotify.test.ts` and, for the watcher's use, `mailWatcher.test.ts`):

- **The list** is `mail_watch/page_shown_<id>.json` beside the cursor (`{"v":1,"ids":[...],"flood":[...]}`,
  `mail_watch_shown_read` / `_write`, atomic as the cursor, `mail_watch.rs`) - not `shown_<id>.json`,
  Android's own form. What a read posts is decided in ONE place (`MailNoticePlan`, `planOf` in
  `mailNotify.ts`), and `postMailNotices` awaits the list BEFORE posting, so the post and the list can
  never disagree on which notice a mail has. Nothing is listed when the notification permission is
  not granted: nothing would be posted. The cap and the flood group are Android's.
- **The recheck** runs inside `MailWatcher.readAndNotify`, before the delta, on the watcher's one
  delta chain: at a run's start (the app back on screen), at every wake that reports a change, and at
  every background refresh (`checkOnce`, which therefore costs ONE more SOAP round trip whenever
  something is listed). Its request is Android's (`shownCheckRequest`, the same `inid:"2" item:{...}`
  text). A transport failure or a lapsed session throws as any call of the read does; a fault of no
  other meaning (`server`, `invalid_query`, `not_found`) or a partial page takes nothing down and is
  said at ERROR. Its log line counts the notices actually taken down.
- **The take-down** is the plugin's `removeActive`, by the very ids the post used (the plugin's iOS
  request identifier is the id in decimal). **An id leaves the list only once its take-down was
  done**: a `removeActive` that failed keeps the ids (and a pushed-out one stays beyond the cap), so
  the next recheck asks again. The take-down is never asked with an empty list: on iOS an empty list
  removes nothing (only an argument the plugin cannot parse removes everything), but on Android the
  plugin reads it as "cancel everything", and one guard holds for both ([notice-seen](notice-seen.md)).
  Not `remove_delivered_notices`: that command exists because a REMOTE push's request identifier is
  not one the plugin can name, and it matches by a server-written deep link a page notice does not
  carry - a mail notice is the plugin's own, named by its id.
- **The ids are namespaced by Canari account** (`mail:<userId>:<itemId>`, `mail:<userId>:summary`):
  Zimbra numbers items per mailbox, so two accounts on one device can hold the same item id, and a
  take-down for one must never name the other's notice.
- **A list that could not be READ is never written over**: the store answers a failed read apart
  from "no file", and a post's listing or a recheck's clear then writes nothing (said at ERROR; the
  post goes on untracked).
- **One lock per account** (`onListLock`): a post's listing, a recheck's clear, the forget and the end
  of the client each read and write the file in turn, so the forget's take-down and erasure can
  never interleave with the watcher's chain.
- **No reconciliation with the Notification Center.** iOS tells the plugin nothing when the reader
  swipes a notice away or taps it, and the list is never compared with `getDelivered`: an id whose
  notice is gone stays until its mail is read, deleted or moved, and its take-down is then a no-op -
  one id more in one request. Nothing reads the center, so nothing races a post (the race the Android
  page refused). An iPhone's delivered notices survive a reboot, so no boot fact is needed.
- **The forget** (the switch off, D8, the account's wipe) takes every listed notice down, then
  `mail_watch_forget` deletes the file with the cursor (`forgetShownMailNotices`); a take-down that
  failed writes the list back after the erasure, so its ids are asked again later.
- **The end of the client** (a Canari sign-out, an account switch, the server's mail off:
  `endCurrent`) takes the account's listed notices down and empties the list (`endShownMailNotices`),
  since no watcher of that account will take them down afterwards.
- **The web and a desktop keep no list**: a desktop's plugin cannot remove a shown notice on macOS or
  Windows, and the web's `Notification` closes with its page.

**Android: an untracked flood replaces the followed one.** The page's `summary` op (and a native flood
that could not be listed) posts under the same `canari_mail_summary`/0 as the followed flood, so
`MailShownNotices.postUntrackedFlood` drops every list's flood group in the same locked step: kept, the
older group's mails read would cancel the newer notice. A native flood whose mails have no item id of
the mailbox is posted untracked the same way.

**What this does not cover.**

- **A notice no list follows** - one the PAGE posted on Android (with "remember" unticked: the page
  watches on screen only), one the native watch posted when its list could not be written, or a
  page notice on the web or a desktop - is not taken down when read. On Android it is posted OUTSIDE
  the bundle (no group, no group summary): cancelling the group summary takes every child of the group
  with it, so an untracked child would go with a summary cancel that was never about it. The page's
  notices no longer post the group summary either, which also stops them rewriting its tap intent
  (request code -1, `FLAG_UPDATE_CURRENT`) without the list's extras.
- **Another account's leftovers.** The group is one per app, so a summary cancel for one account's
  emptied list also takes down notices of an account whose list survived (only one copy is armed at a
  time, and a switch of account goes through a forget, so this needs a leftover the sign-out sweep
  missed).
- **Seen on Partage**: the `item:{...}` query form, and its answer for the id of a DELETED mail
  (simply absent), on the Mi 9T on 2026-12-01 (items 1, 2 and 6 of the
  reading). The flood group and the
  iOS list are owed their own readings
  (flood,
  iOS).

### Battery measurement (owed)

The procedure, on the bench Mi 9T, with an idle mailbox:

1. Charge fully. Unplug. Run `adb shell dumpsys batterystats --reset`.
2. Leave the switch **off**, with the app open then backgrounded, for 1 h.
3. Run `adb shell dumpsys batterystats --charged fr.emse.canari`. Note the estimated power use
   (mAh), wakelocks, mobile/Wi-Fi radio active time and network bytes.
4. Reset again, turn the switch **on**, and repeat for 1 h.
5. **Doze**: with the switch on and the screen off, run `adb shell dumpsys deviceidle force-idle`,
   wait 15 min, then send one mail to the account. Read whether the notice came, and how late
   (`adb logcat -s MailWatchService MAIL-WATCH`), then `adb shell dumpsys deviceidle unforce`.
   The foreground service keeps its network in Doze by design; this reading is what proves it.
   Note the same battery figures for the Doze window.
6. Lot 4b: repeat step 4 with the app closed from Recents (the NATIVE watcher, 300 s waits) and
   compare it with the page's 60 s waits; repeat step 5 for it too.
7. Write every reading here. The hint's "battery" line is believed only once they exist.

**The readings of 2026-12-06** (lead, Mi 9T, 1.9.0-alpha.4, idle mailbox). The unplug was SIMULATED
(`adb shell dumpsys battery unplug`): the phone stayed physically on USB at 100 %, so the estimated
mAh read 0 and is NOT a measurement. What the readings compare is the app's activity:

| Window (1 h) | Canari uid CPU | Wi-Fi rx / tx | Wi-Fi wakeups | Wakelocks | Foreground service |
| --- | --- | --- | --- | --- | --- |
| switch **off** (09:26-10:26 UTC) | 1.9 s | 424 KB / 112 KB | 8 | none | none |
| switch **on** (10:37-11:37 UTC) | 4.1 s | 24 KB / 21 KB | 18 | none | `MailWatchService`, the whole hour |

- **Doze (step 5): PASS.** `deviceidle force-idle` at 11:37 UTC; a mail sent at about 11:47 UTC was
  read by `NativeMailWatcher` at 11:47:31 UTC (delta read, one notification posted) inside forced
  deep idle.
- **Lot 4b (step 6): FAILED, fixed after.** The swipe from Recents KILLED the process on this phone
  and the watch stopped: the restarted service got the dead process's `PageGone` in OFF and ignored
  it ([the fix](#as-built---lot-4b-the-native-android-watcher), `ResumeLost`). **Owed: lot 4b again on
  the Mi 9T after the next alpha** - swipe the app away, then read `PageGone in OFF (armed=true, suspended=false) ->
  ResumeLost` and either `in the foreground: the native mail watch keeps its connection` (a mail sent
  then is notified) or `startForeground refused (<code>)` (the platform refuses a background restart
  on this phone: write which here).
- **Owed: a real mAh reading**, which needs the phone off USB (the owner's hand, or a wireless adb
  session).

### Tests

- **`mailWatcher.test.ts`**, against `FakeZimbra` in the shapes measured on Partage, with held waits:
  - the order Create, then Search, then Wait;
  - a baseline notifies nothing;
  - one notification per new mail, never twice across wakes nor across a restart;
  - the Sent copy's empty-delta wake is quiet (no warning, nothing posted);
  - nothing on read-elsewhere changes;
  - a lapsed wait set after a normal wait; a wait set cancelled before any (the ladder); a
    transport retry;
  - the delta over the run's own connection; stop releases the wait set over a spare one; a
    sign-out ends the run and says so;
  - a cursor that cannot be written posts nothing;
  - the delta's paging by id, the first numeric id as the baseline, a foreign cursor, a session
    that moved during the read;
  - a connection closed while it opens;
  - D8 clears the cursor;
  - the timeout against `IDLE_DEADLINE`;
  - a server that never blocks is bounded to about one wait per 30 s, and a change resets the
    streak (the empty-answer ladder);
  - the switch turned off while a delta is read posts nothing.
- **`mailNotify.test.ts`:** the payload, the public version, the fallbacks, Android through the
  native builder, the web, and the summary beyond five (web and Android).
- **`mailWatch.svelte.test.ts`:**
  - the four facts;
  - the iOS flag, left alone while a fact is unknown;
  - `mailTabOnScreen`;
  - the background check (`off`, `not_ready`);
  - the pause ends on `online`;
  - the switch: off by default, persisted, forgotten after D8;
  - the iOS flag is false with no Canari account, a mailbox needing its password or unavailable,
    and the loop never runs off screen on iOS;
  - `CursorEraseOrder`: a run turned on again starts only after the switch-off's cursor erase settled,
    never when stopped meanwhile, and waits on the newer of two erases.
- **`MailNotificationsSetting.svelte.test.ts`:** the settings row reads the switch without writing
  state from a derived.
- **Kotlin `MailShownTest.kt` and `NativeMailRunTest.kt`:** which listed notices a recheck cancels
  (read, deleted, moved) and keeps, an answer with `more` cancelling nothing, the summary going with the
  last notice only, the cap, a dismissal or a tap, the list file, a list of an earlier boot read as
  empty (the M1 scenario), the token; the run rechecks once at its start
  and at every change (not at an empty wake), asks for exactly the listed ids, logs a change at info and
  nothing else at debug, and goes on after a refused recheck.
- **Kotlin `MailWatchTest.kt`:** the heads-up channel's importance (HIGH unless the reader set the
  old one) and its superseded id, the group summary's absent `when`, the mail tag kept apart from the
  channel id, the service lifecycle, the hand-over's decision
  (`decideHandToNative`) and the on-screen resume (`resumeOnScreen`), the redraw, the link
  allowlist, the summary, the bridge's ops and its top-frame rule, and the mail notice tags a Canari
  sign-out clears.
- **Rust `mail_watch.rs`:** the flag file, the cursor file per account, its erasure and its
  refusals. **`mail_relay` tests:** the per-account cap holds two clients each with a watcher and a
  reconnect.
- `deepLinkRoutes.test.ts` covers the mail link.
- `nativeLogContent.test.ts` holds the new native log lines to ids, counts and statuses.

### Still open after lot 4

- **The full path on the Mi 9T and the iPhone** (device-verification `MAIL-N`), including the iOS
  cold launch above.
- **Boot restart on Android**: built in lot 4b (below).
- **Play Console - OWED before the first store build carrying `MailWatchService`**: the `specialUse`
  foreground service (`FOREGROUND_SERVICE_SPECIAL_USE`) must be declared in App content with its
  justification (a persistent connection to the school's mail server while the user's switch is on).
  Tracked as row 9 of [store-listings](store-listings.md#81b-the-declarations-only-the-owner-can-change-found-2026-11-09-read-from-the-public-pages).
- **A tap on iOS after the posting process ended** (a notice posted by a background refresh, the
  app killed since) is not the page's any more: Canari's native path takes it and the payload names
  no link, so it opens the app on the Mail tab's last screen. The desktop's tap payload is unmeasured
  (the same caveat as chat's, `useNotifications.svelte.ts`).
- **The battery numbers** above.

### The live list (owner, 2026-12-08)

The open Mail tab refreshes itself when new mail lands, with notifications on or off. It is the SAME
WaitSet loop as the notice (`MailWatcher`), not a second mechanism and never a timer.

- Two run purposes (`WatchMode` in `mailWatch.svelte.ts`). `watch` is the notifying run: delta read, cursor
  (`mailWatchCursor`), Web Lock per account on the web, Android claim. `live` is the same loop owned by the
  open screen when the switch is off, or beside the Android native watcher: no delta read, no notices, no
  cursor, no lock, no claim. `watchModeOf(facts, nativeOwns)` picks it.
- A change the wait reports calls `onChanged` once its delta is read (always, with notifications off, since
  `readAndNotify` returns early when `wanted()` is false). The controller refreshes the store only when the
  Mail screen is mounted (`mailScreenOpen.svelte.ts`) and the app is on screen: `refreshAfterChange` reloads
  the listed folder and the folder counters; a burst collapses into the run in flight plus one more.
- A live refresh is background work, so its failure is a transport failure, not an answer: `refreshAfterChange`
  logs it (`Log.w`) and leaves the good list in place, with no red alert under it. Any successful reload clears
  `error` and prunes `selected` to the ids still listed (a row deleted elsewhere cannot stay selected).
- If `readAndNotify` throws or rejects (a notify defect, a dropped call), the change is NOT lost: the loop's
  catch sets `readDelta = true` and `changePending` stays set (it is cleared only after a delta read
  succeeds), so the retry on the ladder reads the delta again and then tells the list, once. The cursor is
  written BEFORE the notice, so the notice that failed is not posted twice. Only a run that ENDS (session
  gone) drops the flag; the screen's own rising edge then reads what was missed. `mailWatcher.test.ts` proves it.
- The screen opening is a rising edge of `liveList`: one `refreshAfterChange` reads what it missed.
- **Two web tabs (fixed 2026-12-09).** Only the tab holding the watch lock reads the delta, so the tab showing the Mail screen without the lock ran no wait at all: the notice came from the holder and its list stayed as it was until a reload. The holder now announces each change on a `BroadcastChannel` (`canari-mail-changed`, payload `{ userId }`, a delta-reading run only), and every tab refreshes as its own change would (`listenForChangeFromOtherTabs`). Also fixed: a change with the Mail screen NOT mounted refreshed nothing, so the rail badge stayed stale until the screen opened; the counts are now read (`MailStore.refreshCountsAfterChange`), and a change seen off screen is read once at the app's return on screen. Tests: `mailWatch.liveList.svelte.test.ts`.
- Limits: the live list of a tab without the lock rides that announcement when notifications are on. On
  Android with the native watcher owning the watch, the open screen runs its own `live` wait beside it. The
  relay place caps and the 4008 retry ladder apply to both runs unchanged.
- First opening: `MailNotifPrompt.svelte` offers "Activer" (the settings toggle's own gesture,
  `turnOnMailNotifications`) or "Plus tard" (recorded per account and device in
  `canari_mail_notif_prompt:v1:<id>`, erased with the mailbox, D8; never re-shown, the Settings row stays).

## As built - lot 4b: the native Android watcher

**The decision (owner, 2026-11-28): "un maximum pratique pour l'utilisateur".** On Android the
new-mail watch restarts by itself at boot and after the app's process is killed, while the switch is
on. With no page there, a NATIVE watcher runs it.

**What it runs.** `NativeMailWatcher.kt` is the page's watcher (`mailWatcher.ts`) without the page:

- it signs in from a **sealed copy of the password** (`MailWatchVault.kt`, D6 above: an Android
  Keystore key, credential-encrypted storage, armed only with "remember" ticked AND the switch on);
- it talks to `partage.emse.fr` **directly, over the platform's TLS** (`HttpsURLConnection`: the
  system trust store and hostname verification) - no relay;
- it follows the **same protocol**, every rule pure in `mail/NativeMailWatch.kt` and held to the
  page's by `NativeMailWatchTest.kt`: the wait set created first, the delta paged by id against the
  cursor, the cursor written before notifying, the wait from the wait set's `seq`, the same fault
  classes, the same retry ladder, a summary beyond five, the same notice words (Android resources
  mirroring the Paraglide `mail_*` messages);
- it reads and writes **the same cursor file** as the page (`mail_watch/cursor_<id>.json`, atomic),
  byte for byte the page's JSON - so "never twice" holds across the page and the native run;
- WHAT it decides is pure and JVM-tested (`mail/NativeMailRun.kt`, `NativeMailRunTest.kt`: the real
  loop against a fake server); `NativeMailWatcher.kt` is only its Android ports;
- a forget is not discovered by the run, it STOPS the run: every forget path sends `forget` (D6),
  which erases the copy and stops and joins every native run in one op; the run ALSO re-checks the
  copy after EVERY wait answer, before each cursor write and before each notice, so a copy erased by
  any other route ends it at the next of these (not at the next mail);
- **the faults are the page's table** (`NATIVE_PAGE_FAULT_KINDS`, held with the page's
  `FAULT_KINDS` to `libs/contracts/mail-fault-kinds.json` by `NativeMailWatchTest` and
  `mailErrors.test.ts`), with the page's sign-in rule: answered to the run's OWN sign-in,
  `account.AUTH_FAILED` / `CHANGE_PASSWORD` erase the copy and end the run (a wrong password retried at
  every boot is a lockout risk), `account.NO_SUCH_ACCOUNT` is D8 (the copy AND the cursor erased, the
  run ends), `account.ACCOUNT_INACTIVE` ends the run and erases nothing;
- a lapsed session (`service.AUTH_EXPIRED` / `AUTH_REQUIRED`) is signed in again at once ONLY after a
  wait completed normally since the last sign-in; refused again before any wait, it is a failure on
  the ladder - signing in in a loop is how an account gets locked;
- the copy is opened at EACH sign-in, never held in memory for the run; a copy that can never open (a
  failed authentication tag, a missing key, a truncated or unreadable record) is removed, any other
  error leaves it for the next sign-in;
- a delta page that hands back the id it was read after ends the read (logged at error level), never
  a loop.

**One watcher at a time: the sealed copy decides who.** `decideMailWatch` (`mail/MailWatch.kt`) is
the whole table, over two modes: `OFF` and `NATIVE` (lot 4's `PAGE` mode, the service held for the
page's own watcher, is gone with the page's background watch).

| Event | OFF | NATIVE |
| --- | --- | --- |
| the page armed the copy and hands the watch over (`native`) | NATIVE if armed and on screen; off screen, resumed at the next `onResume` | `PageGone` below |
| the page lets go (activity destroyed, task removed, a new document's `page`, a `native` while held) | NATIVE if armed, not suspended, and this process never started a run (`ResumeLost`: the holder died with it pending, below); else ignored | ignored while a native run is alive; else NATIVE again if armed and not suspended, else leave |
| boot, an update, a restart of the killed process, a return on screen with nobody watching (`Resume`) | NATIVE if armed and not suspended | ignored |
| a return on screen with the watch held (`Redraw`) | NATIVE if armed, not suspended, and this process never started a run (`ResumeLost`); else ignored | notification redrawn in the app's language |
| the native run ends by itself (that run's id: an earlier run's end is ignored) | ignored | leave |
| the copy is forgotten (`forget`, done: copy erased, runs joined) | ignored | leave |

**A watch held by a process that died is resumed, whichever command the restart delivers first
(1.9.0-alpha.4, Mi 9T).** On MIUI a swipe from Recents KILLS the process: the dying process's
`onTaskRemoved` had sent `PageGone` (a no-op while its native run was alive), the system restarted
the sticky service in a new process, and - because a start command was still pending - delivered
that `PageGone` INSTEAD of the null intent a sticky restart otherwise gets. The table answered OFF +
`PageGone` with "ignored", so nothing watched although a copy was sealed (`dumpsys activity
services`: no `MailWatchService`). Only a process HOLDING the watch sends `PageGone` or `Redraw`
(`stopForPageGone` sends nothing in OFF), so such a command reaching a process that never started a
native run (`currentRun == 0`, run ids start at 1) with a copy sealed is the dead holder's: the
effect is `ResumeLost`, which enters the foreground with the resume text and starts the native
watcher, exactly what the null intent's `Resume` does. A process that held the watch and LEFT it
(`currentRun` set) answered for itself, so its own late `PageGone` stays ignored - no resume loop. A
`NativeEnded` or `Forgotten` pending at the death ends nothing more: ignored.

**No command resumes a SUSPENDED copy** (review of #4507). A run that ended unavailable or crashed
writes the suspension mark BEFORE its `NativeEnded`, so a swipe that kills the process in that window
delivers a `PageGone` with the copy suspended: `ResumeLost` requires armed AND not suspended, and so
do the null intent's `Resume` (and `resumeIfArmed` at boot or an update, which does not even ask) and
a NATIVE `PageGone` with no run left (it leaves). Only the page's next arm clears the mark. **Run ids
are persisted** (`NativeMailWatcher.nextRunId`, a counter in the app's preferences starting at 1), so
they never repeat across processes: a dead process's `NativeEnded` delivered to the restarted service
can never carry the id of a run the new process started and end it by accident (with per-process ids
from 1, the dead run 1 and the new run 1 matched). On a phone that keeps
the process at a swipe, the service is still NATIVE with its run alive and `PageGone` is ignored, as
before. The same field log read `n in OFF (armed=true) -> t`: the service logged
`javaClass.simpleName`, which R8 renames in a release build; it now logs `logName`, a name spelled
out per command and effect.

**Whether the restarted service may enter the foreground is the platform's answer.** On Android
12+ a foreground start from the background is refused unless an exemption applies, and
`onTaskRemoved` is not one of the documented exemptions - but it needs none on a phone that keeps
the process (the service already holds the foreground). After a kill the start happens in the
restarted service, from the background, for `ResumeLost` and for the null intent's `Resume` alike;
whether the platform lets a sticky restart re-enter is not settled by its documentation. The
service does not guess: a refusal is caught in `enterForegroundOnly`, classified
(`classifyStartRefusal`) and logged at error level, and the next return on screen resumes the watch
(`onAppOnScreen`, from the sealed copy). The lot 4b reading on the Mi 9T (Android 16) is what says
which answer that phone gives.

#### Android: the sealed copy decides who watches (1.8.4-alpha.6)

**The measurement.** On 1.8.4-alpha.6 (Mi 9T, Android 16), the page watched in lot 4's PAGE mode and
the app went to the background. Two minutes later the page's watcher received the wait's small
answer and entered the delta read (`cursor read`), and the delta's `SearchRequest` then hung until
the app came back on screen, more than a minute later: the notice was posted only at `onResume`.
The likely cause is Tauri 2 on Android delivering a raw IPC payload of 1 KiB or more through an
extra `evaluateJavascript` hop (`ipc/channel.rs`) that a paused WebView defers; a small answer goes
through, a large one waits. It is not proven a regression of a release: the PAGE-mode design
assumed that "the page keeps running under the foreground service", and that assumption is false
for any answer large enough. A TLS handshake on a fresh connection (the certificate chain) is large
too, so even STOPPING a page watch in the background - whose wait-set release opens a spare
connection - can hang until the app returns.

**The decision: design A, the native watcher owns an armed watch at all times.** Two designs were
weighed (the owner's directives: no timer, no fallback, one deterministic owner):

- **A (chosen).** Whenever a sealed copy is armed, the NATIVE watcher is the watcher on Android,
  page or no page; the page never runs a loop then. The owner is decided by ONE durable fact (the
  copy, which only the page's READ facts write and erase). Nothing changes hands at a trip to the
  background, so nothing in the page has to finish while the WebView is paused, and it costs ONE
  native Partage sign-in per arm (at sign-in or app start), not one per app switch.
- **B (refused).** A hand-over per background trip: on `canari:foreground=false` the page stops its
  run, awaits its end, then `release` and `page`; on `true` it `claim`s and runs again. It needs the
  page's stop to complete in the background, which the measurement above says it cannot promise (the
  wait set's release opens a spare connection whose handshake waits for the app to return), so the
  native start would wait with it - the defect again, in another place. And it costs one native
  sign-in per background trip, dozens a day for a reader who switches apps often.

**What A costs, and how each cost is paid.**
- The persistent "Réception des mails" notification is shown while the app is open too, since the
  native watcher runs then. It is silent and the reader can hide it (Android 14+).
- The page's own rule "no notice for a mail seen landing on the Mail tab" moved to the native side:
  the `view` op and `nativeNoticesPosted` (above).
- With "remember" unticked nothing can be sealed, so nothing can watch off screen reliably. The page
  watches on screen only, and the switch's hint says so truthfully rather than pretending.
- iOS and the web are unchanged (`mailWatch.nativeOwner.svelte.test.ts` holds both).

**The hand-over is ordered, never timed.** The page sends `native` only after `armNativeCopyIfCurrent`
sent its `arm`, and after its own on-screen run (if one was going) has stopped. `arm`, `native`,
`claim`, `release` and `forget` run on ONE native thread in arrival order, so the hand-over always
finds the copy that arm sealed - or, when the arm failed (`armed` `failed`, logged at error while
the facts still want it), finds none and starts nothing, said at error level. `native` is idempotent:
a native run that is there stays.

**The on-screen page watch claims first.** With nothing armed, before the page's own run starts it
sends `claim`; the bridge stops any native run and JOINS its thread, and only then answers `handed`
(`claimAndroidMailWatch`). So the two never write the cursor or notify at once: the overlap is
removed, not reconciled afterwards (a page run implies the facts say "no copy", so the `forget` sent
with it also ends the native watch). A new document (a reload) settles the watch the page before it
held ONCE its facts are read (`pageFactsSettled`; a first version check that settled with no
answer and no client counts as read, so an unreachable `/api/version` does not leave the old
document's watch held, re-review P3-2): a run that starts CLAIMS it, and only when no run
will come does it send `page`; an armed native watch runs on through a reload, so a reload costs no
native sign-in to Partage (review of #4213, P3-5). An old activity's WebView going after a new one
attached is NOT the page's going (`MailWatchBridge.detach` answers whether it was the page). When the
page's watcher stops it sends `release`, so the native watcher may run again.

**Each run is its own handle.** A native run carries its own
stop flag, connection and pause, and an id: a stop acts on the handle captured at the call, so it
never lands on a run started after it, and the service ignores the end of an earlier run
(`NativeEnded` carries the id). The connection is published under the run's lock after re-reading the
stop flag there, so a stop either sees it and cuts it or is seen before connecting, and the socket
is torn down off the caller's thread (it may be the main thread). Redirects are never followed
(`instanceFollowRedirects = false`). A stopped run releases its wait set with 5 s timeouts (a claim
and a forget wait for it), not after a transport failure (that wait set is stale) and never after a
forget. A thrown error of any kind ends the run as `crashed`, logged at error level, and the service
leaves. **No thread the watcher owns can kill the
process** (salvaged from the review of lot 5, 2026-11-29): on Android an exception uncaught on ANY
thread ends the whole app, so the ops executor, a run's end, a stop's join, a connection's cut and the
network callback each run their body through `guardedMailOp` (`mail/NativeMailWatch.kt`, JVM-tested),
which logs at error - the op, the thread and `throwableSite`, never the message - and lets the next op
run. It rethrows a `VirtualMachineError` other than `StackOverflowError` (an `OutOfMemoryError` leaves
no op to trust) and puts an `InterruptedException`'s interrupt flag back. **An op the page waits on
answers it even when it throws**: a claim answers `claim-failed` with its id and lets the page's hold
go (`claimAndroidMailWatch` rejects on it, and the page watch does not start), an arm answers `armed`
`failed`, a forget still tells the service `Forgotten` (`claimMailOp`, `armMailOp`, `forgetMailOp`,
JVM-tested). A refused claim - failed, or never sent - ends the page's run as a run that ended by
itself does: no run, the service and its "watching" notification released, and none again until a
fact changes (`mailWatch.claimRefused.svelte.test.ts`). A forget that throws before it decided which
run it concerns still says `Forgotten`, so a NATIVE service leaves even when its run watched another
account; that is accepted, because one sealed copy is armed at a time and stopping is the direction
the user asked for. A run's end the service could not be sent is read by the service on its own main thread,
through the same table, so it never stays NATIVE with its notification up for a run that is gone. The cursor is written BEFORE the notice is posted: a process killed between
the two loses that one notice, never shows it twice - lot 4's documented "never twice" trade-off.

**Claim, release, arm and forget run on ONE thread** (`MailWatchVault.ops`) in the order their
messages arrived, and a gone page's release goes through it too before the service is told - so the
page's hold is never decided by two threads, and a native run is never started while the page holds
the watch (`start` refuses then). A forget is ordered on ARRIVAL (`NativeVaultOrder`, JVM-tested): it
wins over every arm sent before it and over none sent after it; an `armed` `failed` answer clears the
page's last decision so the next apply arms again. The run's own erase (a refused password, a closed
account) and the removal of a copy that can never open are skipped when a newer copy was written
since the one opened. A forget naming an account stops only that account's run (or one whose copy is
gone); a forget naming none (the mail turned off, a sign-out that does not know the account) erases
every copy; the Keystore key stays, it wraps the next copy.

**NATIVE with no run is not a state the service stays in**: a gone page (or a `native` hand-over) in
NATIVE starts the native run again when none is alive (a claim stopped it), or leaves when nothing is
sealed; the forget that comes with a page's own run leaves it too. A wait the server answers EMPTY in under 30 s did not block: it counts as a
failure on the ladder (a rate bound - a change is read whatever its duration), and a delta read stops
at a page cursor it has already met.

**The bridge's origins are an allowlist** (`mailBridgeOrigins`): the app's `http://tauri.localhost`,
and in a debug build only the dev server's (`127.0.0.1:1420`, `localhost:1420`, and
`TAURI_DEV_HOST:1420` from the build's environment) - never a wildcard.

**The restarts.**

- **Boot**: `CanariBootReceiver` on `BOOT_COMPLETED` (and `MY_PACKAGE_REPLACED`) calls
  `MailWatchService.resumeIfArmed`. `BOOT_COMPLETED` arrives after the first unlock. The receiver
  does **not** listen to `LOCKED_BOOT_COMPLETED`, deliberately: the sealed copy is in
  credential-encrypted storage and cannot be read before that unlock. A `specialUse` foreground
  service may start from `BOOT_COMPLETED` (the Android 15 boot restriction names other types).
- **The process killed**: whenever a copy is armed, the service returns
  `START_STICKY`, and the system's restart (a null intent) is a `Resume`, which hands the armed watch
  to native (a restarted process has no page; review of #4213, P2). A
  `Resume` that finds nothing to do still enters the foreground first and then leaves: it came
  through `startForegroundService`, which the system punishes when no foreground follows.
- **The page gone**: `MainActivity.onDestroy` and a removed task change nothing for a running native
  watch; they restart one a claim stopped, when armed.
- **The page armed the copy**: `native` starts the native watch with the app open.

**What the native side never decides.** Whether the watch is wanted is the page's facts: the page
arms the copy (`arm`) only while `nativeWatchWanted` (the iOS flag's rule plus "remember") is true,
and erases it the moment a fact is READ false. A copy is the native side's only licence to run -
and the estate's switch, asked before every sign-in, can revoke it without the page
([the kill switch](#d6---the-remembered-password-sealed-under-the-device-key)).

**A five-minute wait, not one.** The page asks for 60 s only to stay under the web relay's 100 s idle
close. The native watcher talks to the server directly, so it asks for **300 s**
(`NATIVE_WAIT_TIMEOUT_SECONDS`): the longest hold measured on Partage (a wait with no timeout given
answered after 303 s, 2026-11-27). An idle mailbox then wakes the radio once per five minutes instead
of once per minute; the battery procedure below compares the two. A longer request is not measured:
a server that capped it lower would answer sooner (one more empty round trip), never miss a change.

**Its timers bound a rate or a transport.** The ladder (2 s doubling to 5 min) ends early when a
network comes back (`ConnectivityManager` default-network callback, hence `ACCESS_NETWORK_STATE`).
It is the VALIDATED edge (`onCapabilitiesChanged`; `onAvailable` fires before a name resolves), kept as
STATE (`NetworkWake`) and read by the pause before it waits: the wifi of 2026-12-06 came back 3 ms
after a failed wait and before its pause began, a bare signal reached nobody, and the run slept 128 s
on a live network. A failure WITH a network keeps its backoff (only the edge counts).
The read timeout (360 s, over the 300 s wait) only cuts a connection the server stopped answering: a
transport failure, retried. Neither question reads a clock.

**Unverified on a phone (MAIL-N):** the restart after boot and after the process is killed, a
`START_STICKY` restart's foreground start being allowed from the background on Android 12+ (a
refusal is caught and logged, and the watch then resumes at the next open), the network in Doze
while a foreground service holds it, and the battery cost. None of these is proven by a compile.

**Tests.** `NativeMailRunTest.kt` (the loop against a fake server: a copy erased during a wait ends
the run after it with nothing more asked, refused / closed / inactive at sign-in, the lapsed-session
rule, the copy reopened at each sign-in, a page that does not advance, the wait set released after a
stop, the estate's switch asked before every sign-in: off erases every copy with no sign-in, an
unreachable or unreadable answer pauses on the ladder with no sign-in, no estate ends with nothing
erased and is said through the `error` port); `NativeMailWatchTest.kt` (`nativeMailModeOf`: `{}`,
`{"message":...}`, a blank `version` and HTML are unreadable, a version with no `mail` is off; the requests, the measured answers, the fault table equal to the
contract with both origins, the one address normalisation, the cursor file byte for byte, the delta,
the baseline, the notice, the ladder, the copy's file name and associated data); `MailWatchTest.kt`
(the two-mode table with no PAGE mode, `Forgotten` and an earlier run's end, the nine bridge ops,
no notice on the Mail tab, the origin allowlist); Rust `mail_watch.rs` (the one erasure, alone or
with the cursor, never another account's); `androidMailWatch.test.ts` (a claim resolves only on
`handed`, `forget`, `release`, `native` and `view`); `mailWatch.nativeOwner.svelte.test.ts` (armed:
arm THEN `native`, no page loop, nothing at HOME and back; not armed: claim then watch on screen,
stopped before `release` off screen, one watcher at a time, nothing handed to native; iOS and the
web unchanged); `MailNotificationsSetting.svelte.test.ts` (the hint says background alerts need
"remember");
`mailWatchCursorForget.test.ts` (every erase path sends `forget`); `mailWatch.svelte.test.ts`
(`nativeWatchWanted`, no stale arm); `mailSession.test.ts` (the password handed over only from a
ready, remembered mailbox with the device key held, under the canonical address);
`sealedMailPassword.test.ts` (forgetting erases the native copy).

## As built - lot 4c: the iPhone's periodic mail check (iOS path A)

**The decision (owner, 2026-11-29,
[decisions](decisions/owner-decisions-of-2026-11-29.md)):** Canari never writes to the member's
Partage mailbox and no third party sits in the mail path, so lot 5 is refused. Android keeps lot 4b,
which is instant. The iPhone gets two paths: **(A)**, built here, a periodic silent push that wakes the
app to check; **(B)**, an alert push filtered by the notification service extension, abandoned 2026-12-31 when Apple
refused the entitlement (design kept below, never built).

**Why the iPhone needs a push at all.** iOS freezes a backgrounded app, so lot 4's watcher cannot
hold the wait set open there, and the `BGAppRefreshTask` runs only when the system decides. A silent
push is the documented way for a server to give an app a background slot.

### What travels, and what is stored

- **The push** (`utils/mail-check.ts`, `buildMailCheckMessage`): `content-available: 1`,
  `apns-push-type: background`, `apns-priority: 5` (the only priority Apple allows a background
  push), `apns-collapse-id: canari-mail-check` and an `apns-expiration` at the next round. Its only
  field is `type: mail_check`. **It names no account, no address, no count**: whether there is new mail
  is the DEVICE's question, answered on the device.
- **The subscription**: ONE boolean on the device's push registration, `push_token."mailCheck"`
  (chat-delivery migration 061). No address, no mail data. Written only by `POST
  /api/mls/push/mail-check {deviceId, subscribed}`, scoped to the caller's own iOS row (none: a typed
  404 `MAIL_CHECK_NOT_REGISTERED`). On the row, so it **dies with it**, through hooks that already
  exist: a session end (sign-out, an owner revoking the device, "sign out everywhere else",
  `endSessionPushRegistration`), the account's erasure (`deleteAccountPushTokens`), the 90-day stale
  sweep, and a token the provider calls gone. A re-registration's upsert does not name the column, so a
  token rotation keeps it; a NEW row starts false.

Charter principle 1: the push carries nothing, the check runs on the device, and the password stays
sealed there (D6). Principle 8: it relies on no third party beyond the push providers every
notification already uses, on mechanisms Apple documents.

### The client: one want, two stores

**The want is the device's, and the server's column follows it.** The want is
`mailCheckPushWanted`: the READ facts that write lot 4's flag file (`backgroundRefreshWanted`: the
switch, the server's `mail_mode`, a mailbox a check can read) **plus a REMEMBERED password** - the
rule of Android's sealed copy (`nativeWatchWanted`). A woken process usually starts signed out (iOS
ended the app since), and only a remembered password lets it open the mailbox itself; without one,
every wake would cost a push, a launch and a connection to the school's mail server for no notice
(review of #4265).
`mailWatch.svelte.ts` hands it to `setMailCheckWanted` beside `writeMailRefreshFlag`: the flag decides
whether a woken process checks, the subscription whether the server wakes it. iPhone only.

`MailCheckSubscription` (`frontend/src/lib/services/mailCheckSubscription.ts`) re-sends the want at
each event that changes one of the two facts it depends on:

- **the want changed**;
- **a registration succeeded** (`PushNotificationService`): one that WROTE a row may have written a
  new one (unsubscribed), and **its answer says what the row holds** (`POST /api/mls/push/register`
  answers `mailCheck`, read from the row after the upsert). So a launch whose registration KEPT a
  subscribed row - every cold launch woken by this push - states nothing more: no second request per
  wake, and no copy of the acknowledgement kept on the device that a server-side change (a prune, a
  new row) could leave stale. An answer that does not say (an older server) is unknown, and the want
  is stated. One that wrote nothing still re-sends a want the server never acknowledged (every return
  to the foreground re-checks the registration).

A repeat sends nothing; one request at a time, a change meanwhile sent after it; an answer about a
registration replaced meanwhile is not taken as acknowledged. "No registration yet" is the TYPED 404
`MAIL_CHECK_NOT_REGISTERED`, read from the body: a 404 without that code (an edge, a route a deploy has
not reached) is a failure. **A sign-out forgets it** (`ended`): the session's end deletes the row
server-side. No timer anywhere.

### The woken process

`canari_push.mm`: `mail_check` is on `CanariHandleBackgroundFrame`'s allowlist - the only item that is
not a dismissal, and it writes no MLS state. `CanariHandleMailCheckFrame` holds a background task and
calls **`CanariRunMailCheck`** (`canari_ios.mm`), the ONE check both wakes run: the system's refresh
and this push. It:

- answers at once when the page's flag file says the watch is not wanted;
- on a cold launch keeps the check **pending until the page appears** (a list: a refresh and a push
  may both wait), and asks the page `window.__canariMailRefresh` once its facts are read;
- completes **exactly once**, whatever ends it: the page's answer, or the caller's budget. The push's
  budget ends with the background task's expiration handler - the system saying the time is up, not a
  clock of ours - which drops a check still waiting. **No budget granted** (`beginBackgroundTask`
  answers `UIBackgroundTaskInvalid`): no check starts, and the push is answered `NoData` at once;
- on an expiry while the page has been asked, also **abandons the page's check**
  (`window.__canariMailRefreshAbort`, below);
- reads the page's answer: `done` (new data), `off`, `watching` (the loop runs - a success with NO new
  data, so the push is never reported `NewData` for a wake that read nothing), `expired` (below).

**Every ask carries a token, and its expiry names it - ordered.** `CanariRunMailCheck` numbers each ask
(`g_mailCheckAsks`) and passes the number to the page's hook (`__canariMailRefresh(token)`); the expiry
sends the SAME token after it, on the same page. On the page (`askBackgroundRefresh`,
`abortBackgroundRefresh`):

- the check that ask started or joined is in flight: it is abandoned (below);
- the ask has not begun - the cold launch whose script still awaits the hook's readiness when the
  budget ends: the token is recorded in `window.__canariMailExpired`, **by the native script itself
  when the hook does not exist yet**, and the hook refuses that ask when it reaches it (`expired`): a
  check whose caller stopped waiting is never begun, so nothing starts a read no budget bounds.

One residue is known and bounded: an expiry crossing the answer of a check that already settled
records a token no ask consumes - one number, until the page reloads.

**On the page, one check at a time.** `joinBackgroundRefresh` makes a second wake JOIN a check in
flight (two checks would read the same mail above the same cursor). And while the page's waiting loop
runs (the app on screen), a wake reads nothing: the loop is the watch (`watching`).

**Its termination is proved, not hoped - and the abort CLOSES the read.** The shared check is tied to
an `AbortController` that the native expiry fires (from the push's background task and from the
`BGAppRefreshTask`'s expiration handler alike): the joined answer settles when the check does OR when
its budget ended. The signal reaches the read itself: `MailWatcher.checkOnce(signal)` reads over its
**own connection** (`openWaitChannel`), and the abort closes it, so the
call in flight fails `closed` instead of only losing the race; a call not yet sent when the abort lands
is never sent (a closed client would reopen for it). A read frozen across a suspension therefore never
holds `readAndNotify`'s delta chain, behind which every later check and the waiting loop queue.

**The abort frees the sign-in too.** A cold launch signs in before it checks (`session.resume()`), on
the screens' connection and through the ONE renewal every later wake joins (`renewOnce`). An abort
landing during it CUTS that connection (`MailSession.abandonConnection`, a `close`: the next call
opens a new one), so a sign-in request frozen across the suspension fails, the renewal settles, and
the next wake signs in afresh instead of joining it. The token and the remembered password are
untouched.

**One expiry ends every ask the check serves.** The asks a check joined share its answer, so the
expiry of ANY of them - the push's background task, or the system refresh's task - abandons the check,
and every joined ask settles `failed` at once, not only the one whose budget ended. Deliberate: the
budget that ended is the process's, which iOS suspends next, so a read kept for the other asks would
be frozen with it; their next wake runs its own check.

### The server: slots of a round, not timers

`MailCheckPushService` (chat-delivery). A round (`MAIL_CHECK_PERIOD_SECONDS`, 600) is cut into sixty
ten-second **slots** (`MAIL_CHECK_SLOT_SECONDS`, `MAIL_CHECK_SLOTS_PER_ROUND`; the lead's decision of
2026-12-05, reversible). Every replica ticks every `MAIL_CHECK_TICK_MS` (5 s, two ticks per slot); a
tick **claims the current slot** in the database (`claimMailCheckSlot`): one statement, a
compare-and-set on the single `mail_check_round` row that writes the slot only when the stored one is
LOWER. The slot is the DATABASE clock's epoch seconds over 10, floored - one clock for every replica;
its round and its index in it follow (`mailCheckSlotParts`). Two ticks per slot, so a timer drifting
across a slot boundary never skips one (the slot's second tick finds it claimed). So:

- **two replicas never double-send**: a deploy's overlap (`canari.deploy.replace: overlap`) runs two
  ticks in one slot, the row lock serialises them, and the second finds the slot written;
- a process restarted inside a slot does not send it again;
- a tick never overlaps the previous one in its process (a skipped tick says so at WARN);
- **a replica crashing between the claim and the sends loses that one slot**, and a slot no replica
  ticked in is not caught up: its phones are woken at the next round, ten minutes later. No clock
  heals it; the cost is one round of latency, never a lost or a doubled notice (the cursor is the
  device's);
- the same statement reads the stored slot as it was BEFORE the claim, so a refusal says why:
  `taken` (already claimed - the ordinary answer of every second tick) or `ahead` (the stored slot is
  later than the clock's: no ordinary path writes it, it blocks every claim until the clock passes it,
  and it is said at ERROR once per stored value).

**Each iPhone is woken in ONE slot of each round**: `mailCheckSlotOf(deviceId)` is the first four bytes
of the SHA-256 of its device id, modulo 60 - a pure function, the same on every replica, at every
round, across a token rotation (the row keeps its device id) and a restart. Every device falls in
exactly one slot, so a round whose sixty slots are claimed wakes each subscriber exactly once
(`mail-check-push.service.spec.ts` sends a round's sixty slots to 600 phones and finds each once).

### Spread over the round: what one address costs the school's mail server

**There is no Canari relay on this path.** In the app, `platformTransport` (`connect.ts`) is the
NATIVE socket (`tauriSocketTransport`): a woken iPhone dials the school's mail server (Partage) itself,
from its own network. The relay and its limits (nginx's per-address rate, the gateway's connection
caps) serve the WEB client only and never see these checks. What the slots protect is therefore the
school's mail server, which Canari never configures and must stay gentle with (lot 5 refused), seen
from ONE address: the campus NAT, behind which most subscribers sit.

What one woken iPhone costs it (review of #4265, 2026-12-05):

| The process when the push lands | TLS handshakes | Password sign-ins (`AuthRequest`) | SOAP requests of the check |
| --- | --- | --- | --- |
| still in memory, mailbox open (suspended, not ended) | 1 (the check's own connection) | 0 | 1 `SearchRequest` page, more only when more than a page is new |
| ended by iOS since (a COLD launch by the push) | 2 (the sign-in's, on the screens' connection, then the check's own) | **1** (the session token lives in memory only, so a cold launch always signs in with the remembered password) | the same, plus the sign-in's `GetInfoRequest` |

With **N** subscribed iPhones behind the campus NAT, and the WORST case of every wake a cold launch:

- **per slot** (the burst, from one address, within a few seconds): about N/60 phones, so **N/30 TLS
  handshakes and N/60 password sign-ins**. For N = 300: 10 handshakes and 5 sign-ins; for N = 1,000:
  about 33 and 17.
- **per round** (ten minutes): 2N handshakes and N sign-ins, at an even N/300 handshakes per second -
  1 a second for N = 300.
- **per account**: one sign-in per cold wake, so up to six an hour and 144 a day from one iPhone that
  iOS keeps ending - each one a real sign-in on the school's server.
- Without slots (the first draft) the same 2N handshakes and N sign-ins left in ONE burst: 600
  handshakes and 300 sign-ins in a few seconds for N = 300. With ten one-minute slots (the second
  draft), 60 and 30.

APNs and iOS also deliver over seconds, not at one instant, so the real burst is lower; these are the
bounds when every phone of a slot wakes at once. **What the school's server accepts per address and
per account is not known** (no documented limit, and we never ask it by testing): parked in
[open-questions](open-questions.md#what-does-the-schools-mail-server-accept-from-one-address-and-one-account-parked-2026-12-05),
and read on the server's answers in the first days after the release (the
[reading entry](decisions/2026-12-11/readings-emulator-tests-and-owner-hand.md)). A refusal it answers is
classified like any mail failure (`classifyMailFailure`) and logged by the check, never retried by it:
the next wake is the next round.

### What the server sends

The claimant reads `platform_config.mail_mode` (`readMailMode`, as `push-mode.ts` reads `push_mode`):
`off` wakes nobody, so the mail feature's kill switch reaches this push. **No new admin switch**: the
repository's pattern for a new background mechanism gates it on the switch of the feature it serves,
and `mail_mode` is that switch (on on dev, off on production). An unknown value throws, never guessed.

Then ONE silent push per subscribed iPhone of the slot (`findMailCheckDestinations`, migration 061's
partial index, kept by `mailCheckSlotOf`), sent `MAIL_CHECK_SEND_CHUNK` (500, `sendEach`'s ceiling) per
FCM call, and **one answer handled per token**:

- a refusal is logged per device (`[MAIL_CHECK] round=<n> FCM failed user=... device=... code=...`,
  the one classifier `describeFcmFailure`) - **except our own misconfiguration** (Firebase or APNs
  credentials refused: every device fails alike), which is ONE error line per slot with its count
  (`FCM refused OUR credentials for <k> device(s) code=...`);
- **`Unregistered`** (FCM's `messaging/registration-token-not-registered`, or an invalid token - the
  allowlist `isTerminalPushTokenError`) deletes the registration row, as every push path does, and the
  subscription goes with it; any other failure deletes nothing. **The delete names the id AND the
  token**: an iPhone re-registering during the round keeps its row id under a new token, which the
  refusal of the old one must not delete (the same predicate on every `Unregistered` prune of
  `messaging.service.ts`);
- a call the provider refuses WHOLE (transport, credentials) is one line for the batch, a failure
  counted per device, and prunes nothing;
- the round's counts go to `push_delivery_daily` under kind `mail_check`, and **never stamp
  `lastPushSentAt`**: that column answers "when was this device last sent something it shows or acts
  on", and a push every ten minutes would overwrite that answer with a cadence;
- ONE line per slot (`round`, `slot`, `subscribed`, `sent`, `failed`, `pruned`): at WARN when any
  failed (a prune follows a failure), at DEBUG otherwise - a slot is ten seconds, and six INFO lines a
  minute saying "all sent" would be noise; the day's counts are in `push_delivery_daily`. Never a line
  per device sent.

### Why a clock is allowed here

The rule "idempotence comes from durable state, termination from a proof - never from a clock" is
about a clock standing in for a FACT (a timeout guessing that a peer is gone). **This cadence is the
product**: how often an iPhone may look, the latency the owner accepted for path A, now final (path B abandoned 2026-12-31). It
decides nothing about mail: what is new is still the device's durable cursor, and "has anything
changed" still the mailbox's answer, so a round that is late, lost or doubled costs latency or one
empty check - never a missed or a doubled notice ("never twice" is lot 4's cursor-before-notice
order). What IS state is durable: the round claimed and the subscription. If the cadence were wrong,
the answer is "more or less latency", which is exactly what it was chosen for.

### What it cannot do

- **A force-quit app gets nothing** ([mobile](frontend/mobile.md#force-quit-constraint)): iOS
  delivers no silent push to an app the user swiped away until it is opened again. Path B was
  the answer and is abandoned (2026-12-31): this is the known iOS limit.
- **"Every ten minutes" is what is SENT, not what is woken.** iOS budgets background pushes: Apple
  documents that it may throttle or drop them (Low Power Mode, a device that rarely opens the app) and
  advises two or three an hour; we send six. How many of them wake the phone is the reading owed
  below, never a number this page may state.
- **The cold launch within the budget** is lot 4's unverified question (MAIL-N), now asked of the push
  too.

### Tests

- `mail-check-push.service.spec.ts`: one silent push per subscribed iPhone carrying only its type; a
  slot wakes only its own phones, and a round's sixty slots wake every phone exactly once, no slot
  near three times its share; a device id falls in one slot, always the same; a stored slot ahead of
  the clock is accused once and an ordinary refusal not at all; an all-sent slot logs at DEBUG; our
  misconfiguration is one line per slot; a slot another replica claimed sends nothing; `mail_mode` off wakes nobody; an unknown mode is never
  guessed; no Firebase claims nothing, said once; a refusal logged per device and costing the others
  nothing; `Unregistered` deletes the row by id AND token, and never a token registered since;
  batches of the FCM ceiling; a batch refused whole prunes nothing; an overlapping tick claims nothing; the claim's SQL on the
  database clock; the expiry; no `lastPushSentAt` stamp.
- `push.controller.mail-check.spec.ts`: the boolean on the caller's own iOS row only, the typed 404,
  a non-boolean refused. The integration spec below reads the registration's `mailCheck` answer.
- `061_mail_check_subscription.integration.spec.ts` (real PostgreSQL): the column, index and seeded
  row, replayed; a re-registration keeps the subscription and an Android row takes none; a session
  end and an erasure remove it; two concurrent claims, exactly one wins.
- `mailCheckSubscription.test.ts`: the want before any registration, repeats, a row written, a kept
  subscribed row believed from the registration's answer, the typed 404 (another 404 is a failure)
  and the failure re-sent at the next registration, serialisation, the sign-out, a stale answer; the
  request's shape and its typed answers.
- `iosSilentFrames.test.ts`: `mail_check` on the allowlist, handed to the shared check, writing no MLS
  state; the completion called once, the budget ended by the system, no timer; no budget granted
  answered at once; an expiry abandons the page's check; the ask and its expiry carry one token, the
  native script records it before the hook exists; `watching` is no new data; the expiry released
  once finished.
- `mailWatch.svelte.test.ts`: a second wake joins the check in flight; a check that never settles is
  ended by the expiry, its wakes settle, and the next wake runs its own; an ask whose token expired
  before it began starts nothing (recorded by the page or by the native script), another ask's expiry
  leaves the check alone; the loop answers `watching`; no subscription without a remembered password.
- `mailWatcher.test.ts`: `checkOnce` reads over its own connection, which an abort closes - the frozen
  read fails and the next check reads; an abort before it began opens nothing.
- `mailModesAgree.test.ts`: chat-delivery's `MAIL_MODES` is one of the copies - a mode added in core
  and not here would fail every round.

**Owed on the iPhone 12 bench (MAIL-N):** the switch on, the app backgrounded, then suspended by the
system (not swiped): a mail sent to the account notified within a round, with `[CanariPush] onMessage
background frame type=mail_check` and `[CanariMail] push check ended: page-done` in the syslog; and
`[MAIL_CHECK] round=... slot=... sent=1` on dev's chat-delivery (the phone's slot: up to ten minutes after the switch). Then the SHARE of rounds that wake the phone
over about two hours (Apple advises two or three background pushes an hour; we send six), and the
server's `mailCheck` still `true` after a cold launch woken by a push.

### Path B - the notification filter (abandoned, 2026-12-31)

**ABANDONED 2026-12-31: Apple refused the entitlement** ([decision](decisions/2026-12-31/apple-refused-the-notification-filtering-entitlement.md)). Path A (the periodic silent push, throttled, nothing after a force-quit) is the shipped iOS limit and the design below is kept only as the record of what was not built.

Had Apple granted the `com.apple.developer.usernotifications.filtering` entitlement (the owner is
requesting it), the server sends each subscribed iPhone an **alert** push instead - `mutable-content:
1`, `apns-push-type: alert`, a generic body, the same collapse id - and the notification service
extension (`canari_NSE`) checks the mailbox itself: it opens the sealed password (the extension
already reads the shared keychain for the device key), reads the delta since the shared cursor, and
either **rewrites** the notification with the new mail's sender and subject or **drops it** (the
filtering entitlement is what lets an extension deliver nothing). Unlike a silent push, an alert
reaches the extension after a force-quit and is not throttled as background work. It needs: the
cursor and the sealed copy in the App Group container, the Zimbra delta in the extension (Swift or the
Rust FFI the extension already links), and the subscription column reused as it is. Never planned further.

## Markdown and typeface in the composer (2026-12-10)

Owner request (2026-12-08): format a mail like the markdown used elsewhere, and choose the font. Built
on the composer of #4651 (a reply opens with an EMPTY field, the quote apart behind a pill, joined to
the text on send): that design is untouched, this adds the formatting on top of it.

- **Same dialect, same renderer.** The typed body is markdown rendered by the `marked` instance chat and
  posts use (`markdownParser` in `utils/markdown/emphasisTolerance.ts`: GFM, `breaks`), after the same
  emphasis tolerance. Mentions and hashtags (`preprocessPostMarkdown`) are NOT applied: they mean nothing
  to a mail reader. No second parser.
- **Sanitising.** The app had no HTML sanitiser (`marked` passes raw HTML through), so `mailMarkdown.ts`
  rebuilds the output from an allowlist (p, br, strong, em, del, code, pre, lists, blockquote, headings,
  table, hr, a): the DOM is walked and only those are written, each with its own INLINE style (mail
  clients drop classes and `<style>`; raw colours are allowed there and only there). `a` keeps an
  `isSafeMailLink` address only (a rejected link logs its SCHEME, never the address); an image is replaced by its
  alt text; scripts and every attribute are dropped; other tags are unwrapped to their text. Newline-only text
  nodes are dropped only under block parents (`ul`, `table`, `blockquote`...), so a newline between two inline
  elements stays.
- **Two halves, decided in ONE place (`composeSent` in `mailCompose.ts`).** text/plain is the typed
  source joined to the quote exactly as before (what Gmail's plain alternative does); the HTML half is
  the rendering. **A mail with no formatting and no typeface stays plain text, `html: null`, quote or
  not** - the rule of #4651 ("an HTML half built when the composer opened would no longer say what the
  text says") holds, because the HTML half is built at send from what the field holds NOW. With an HTML
  half, a reply's quote goes below it in Gmail's block (`div.gmail_quote`, a `blockquote.gmail_quote` with
  the inline left bar of `mailSentHtml.ts`, so Gmail, Apple Mail and Outlook draw the same bar); a
  forward's goes under its header with no bar. The quote is rebuilt from its own text, escaped, never
  parsed as markdown, and never the server's HTML. The HTML half is built at send or save only, never per keystroke (the device copy tracks a text-only snapshot). With formatting present the text half keeps the markdown source as typed (raw HTML, markdown images) while the HTML half drops or unwraps them - by design.
- **No "De" row with one identity** ([decision](decisions/2026-12-10/mail-composer-has-no-de-row-with-one-identity.md)).
  The composer shows the sender only when `senders` holds more than one address, as chips like the
  recipients; the From header of the sent mail is unchanged.
- **Bar.** Bold, italic, list, link, quote and code are pure text edits (`mailFormatBar.ts`) applied to the
  selection; a preview toggle shows the exact sent rendering, and a click on a link in it is cancelled (the preview
  must never navigate the webview away from the unsent mail).
- **Typeface.** `mailFont.ts`: Default (no `font-family`), Canari (the `--font-body` stack plus Arial;
  most mail clients do not load web fonts, and the composer says so), sans, serif, mono. No font file is
  ever embedded. The stack is ONE `font-family` on the outer wrapper of the HTML half. The choice is
  kept per account on the device (`ACCOUNT_KEY.mailComposeFont`) and erased with the mailbox (D8).
- **From the unshipped quote-bar branch, deliberately NOT ported** (main's design wins): the quote held
  as a structured `MailQuote` on the message (main keeps it as text, split by `splitQuote`); stripping every
  `Re:`/`Fwd:`/`RE:`/`TR:` marker to write one (main keeps an already-marked subject as it is,
  `mailCompose.test.ts`); RFC 3676 space-stuffing of the plain quote (`quoteLines` is unchanged); a quote
  drawn in the composer with the bar (main's pill and `border-l-2` block); the body-growth code (main's
  `ResizeObserver` fit already stops the clipping).

### The undo window of a send (2026-12-10)

A send from the composer is written to the outbox with a not-before time five seconds ahead and leaves at the first drain after it, under the same suid as every replay; nothing in the transport changes. A send queued just before the app is backgrounded leaves at the next drain (the page may be frozen, so the wake-up timer is only a nudge). The mechanism, the cancel rule and its tests are in [mail-client](mail-client.md#undo-send-owner-2026-12-10).

**The "Uploading..." chip that never went (2026-12-16).** `MailCompose` removed a finished or failed
upload's pending entry by object identity; the entries live in a `$state` array, whose items are
read back as proxies, so the test never matched and EVERY upload (a success too: a fresh attachment
showed twice, once as a file and once as a phantom "Uploading...") left its chip and the send button
disabled. Entries are keyed by `id` now, and each carries a cross. The device-kept copy never
holds an upload in flight (`MailLocalDraft`: typed fields, plus a taken-back send's FINISHED
uploads), so a reopened composer starts with none (`a failed upload, the composer closed and
reopened`). A taken-back send's finished uploads come back as removable chips, never as "uploading";
an id Zimbra dropped (15 minutes after its last use) is refused at send as `upload_expired` and
dropped by `retakenMessage` (`a taken-back send reopens with its finished uploads as removable chips`).
`MailScreen` keys the composer on its request (`{#key compose}`): the composer reads `initial`
once, so a NEW request (a retake, an undo, a `mailto:`) while one is open used to keep the old
composer, its draft and its uploads in flight; it now remounts.

**Cancelling an upload really stops it (2026-12-16).** `MailApi.upload` takes an `AbortSignal`
down to `ZimbraSoapClient.exchange`. On abort the caller is released at once and, when the upload
is ALONE on the connection (`Http1Connection.inFlight === 1`), the stream is closed and forgotten:
the rest of the file is never sent and the next call opens a new connection, as for a spent one.
Closing the composer aborts every upload it started and starts no further file; the files queued
behind a cancelled one go on. **The limit (before the slices below):** a connection shared with another call (a `SendMsg`
in flight, or one queued behind) is never cut, because that call did not cancel; the caller is
released but the bytes still go, bounded by the 25 MB upload cap - **since 2026-12-16 the upload stops itself at its next slice, shared connection or not**. Tests: `soapClient.test.ts`
(`a cancelled exchange`), `MailCompose.svelte.test.ts` (cancel aborts and the next file proceeds;
closing aborts). **A message above the 4 MiB read ceiling** still ends as a bare 1006 (no close
code can follow a library capacity error); a correct client never reaches it, since it slices at 256 KiB.

### An upload is sent slice by slice (owner, 2026-12-16)

**Why.** The upload used to read the whole file into memory (`file.arrayBuffer()`), serialise head and body
into one more copy, and hand that to the stream: two to three copies of the file at once, a bound that grew
with the size. The owner asked for memory bounded whatever the size.

**How.** `HttpRequest.bodyStream` (`http1.ts`, `HttpBodyStream`) replaces `body` for an upload: a `length`
(the exact `Content-Length`), `read(offset, size)` and `onSent`. `Http1Connection.writeSliced` writes the head,
then loops: **read ONE slice (at most `BODY_SLICE_BYTES` = 256 KiB), `await stream.write(slice)`, only then read
the next.** The page therefore holds one slice (plus the 1.33x base64 of the native write) whatever the file.
`MailApi.upload` builds the body with `mailUploadBody.ts` (`uploadBody`): a `Uint8Array` is sliced as a view, a
`Blob`/`File` is read with `blob.slice(...).arrayBuffer()`, so the composer hands the `File` itself (never its
bytes; the same `File` feeds a rebuild). A reaction's text and a downloaded file of a reopened draft are small
or already bytes and go through the same path. `FakeZimbra` (test fakes) reassembles a request from its writes.

**"Has left".** `PlaintextStream.write` settling: the slice was handed to the TLS stream and the transport accepted
it (the native socket write returned, or the WebSocket accepted the frame). It is NOT proof the server received it
(TCP acknowledgement is below this layer). **Progress** (`onSent`, the chip's percentage and bar in `MailCompose`) is
the running total of settled slice writes: it never counts a slice that was only read or queued.

**Cancelling** (`signal`, the chip's cross, closing the composer): checked before every slice and again after a slice
was read; once aborted nothing further is read or written, the half-sent request makes the connection unusable, so
the stream is closed (`closed_by_us`, debug, never a failure) and the next call opens a new connection. The slices of
a request cancelled while it still waits behind another call are never written. **What cancelling cannot undo:**
(1) the slice being written when the stop lands - it is already on the wire; (2) slices already sent: the server
holds an incomplete upload and discards it by its own rules (this client neither configures nor can inspect the
school's server); (3) an upload whose last slice had already left and whose answer comes after the cancel: Zimbra
keeps that file in its upload store for 15 minutes with no message naming it, and this client has no way to delete it
(it is simply never attached). Nothing is attached or sent in any of the three cases.

**Other edges.** A file that cannot be read mid-way (deleted, permission) fails the upload with the cause typed as an
untyped throw (`internal`) and the chip says which file was not attached (`mail_attach_failed`). A session renewed
mid-upload (a 401) rebuilds the request and starts again from byte 0 (the source is random access); the progress then
restarts, because it counts only what left in the current attempt. A source answering other than the slice's length is
`malformed` and closes the connection. **Not bounded:** a file of a REOPENED draft is downloaded whole (the answer body
cap is 64 MiB) when the draft is opened in the viewer or has to be replaced. Tests: `http1.test.ts` ("a body sent slice by
slice": the next slice is read only after the previous write settled - mutating the connection to read ahead fails it -
the stop between two slices, the stop while queued, a short source), `mailApi.test.ts` (a `File` in 256 KiB slices,
the progress), `mailUploadBody.test.ts`, `MailCompose.svelte.test.ts` (the `File` is passed, never read whole; the
percentage).

## The upstream name fails to resolve for minutes after a deploy (2026-12-24, open)

**Measured** (1.12.2 deploy, production, read-only): the replica started and its first lookup
failed 10 s later; eight connects failed, the last ~5 min after the start, then every connect
succeeded. Every failure was `EAI_NONAME` ("Name or service not known"), never a timeout. The
container uses Docker's embedded DNS (127.0.0.11) with a `search` domain and `ndots:0`. Queried
directly from the host, every upstream resolver of the host answers the name with a record, so it is
not split-horizon and not a dead resolver. The cause is NOT named; the suspect is the embedded
resolver's first minutes.

**What the relay does about it, and what it must not.** It resolves at every connect (nothing cached),
so it is never stale. A first design gated `/api/health` on the lookup so the rotation would wait; it
was refused: `wait_healthy` allows 180 s, the window is ~5 min, so it would roll back the next release,
a stable included. **A mail relay detail must never be able to fail a release.**

**The report instead** (no gate, no retry): `report_startup_lookup` runs ONE lookup when the gateway
starts with the relay ON (spawned, it delays nothing) and logs INFO on success or WARN with the error
and its kind; `dial_upstream` separates the lookup from the connect (a `DialError`, a type, never read
from text), and every lookup failure at a connect logs the seconds since the process started. The next
deploy therefore yields the time to the first resolution.

**Separating the causes** (the lookup error alone is `EAI_NONAME` for all of them): (1) UPSTREAM
DOWN is a `DialError::Connect`, so it never reads as a name failure. (2) RESOLVER NOT READY versus
NAME NOT PUBLISHED: when the startup lookup fails, the report also resolves a CONTROL name, the host of
`CORE_SERVICE_URL` (a name of our own estate, answered by the same embedded resolver). The control
resolving means the resolver is up and the upstream name is the missing one; the control failing too
means the resolver itself is not ready. (3) NEVER RESOLVED versus FLAPPING: every connect-time lookup
failure says either "no lookup has succeeded since the process started" or "the last lookup succeeded
N s ago". The verdict assumes the control host is a DNS name served by the embedded resolver: an IP literal (bracketed IPv6 included) or `localhost` is skipped and logged "no verdict" (`ControlVerdict::NotAName`). The control runs once, at start, so it adds no traffic and no log line per connect.

**Both hops already resolve at request time (checked 2026-12-28, asserted by `mail-relay-route.test.mjs`):** nginx names the gateway through a variable under `resolver 127.0.0.11`, and the gateway's `dial_upstream_marking` looks the upstream up inside every dial and stores no address. So the "resolve at request time" design is already in place; the failure is the container's own resolver.

**Root cause: not fixed here, deliberately.** The evidence (one deploy, read-only) shows the failure
inside the container's resolver path only; nothing in the compose files or nginx of this repo sets a
resolver, `dns`, `dns_search` or `ndots` for the gateway, so any change there would be a guess, and a
guess that shipped as a fix would close the entry without a measurement. The reading at the next deploy
(startup line plus the control verdict) names where the cause lives. Tests: `a_name_that_does_not_resolve_is_a_lookup_failure_not_a_connect_failure`, `the_startup_lookup_returns_what_it_concluded`, `an_ip_control_host_gives_no_verdict`, `a_successful_lookup_sets_the_marker_even_when_the_connect_fails`, `the_lookup_history_separates_never_resolved_from_resolved_then_failed`, `the_control_host_is_read_from_the_service_url`.

### The watch notification is minimum importance (2026-12-24)

A user asked to hide the "Receiving mail" notification, always in the shade. **New mail cannot be
learned without the service**: the school mailbox is read over a connection the client itself keeps
open through the relay, there is no server-side push wake for it (the relay has no way to reach a
sleeping phone, and FCM carries Canari messages only), and a process with nothing in the foreground
loses its network. So the service stays, and the notification Android requires for it is made as quiet
as the OS allows, on its own channel:

- `MAIL_WATCH_CHANNEL_ID = canari_mail_watch_min`, `IMPORTANCE_MIN` and `PRIORITY_MIN`: no status-bar
  icon, collapsed at the bottom of the shade, silent. A channel's importance cannot be raised or
  lowered by the app once created, hence a NEW id; the former LOW `canari_mail_watch` is deleted at
  the first start (`SUPERSEDED_MAIL_WATCH_CHANNEL_IDS`). The reader's own choices on the old channel
  were only the default LOW, so none is lost.
- Settings, under the "Notifications de nouveaux mails" switch on Android: a button "Régler cette
  notification" sends the `watch-settings` bridge op, which opens the channel's system settings
  (`ACTION_CHANNEL_NOTIFICATION_SETTINGS`), where the reader can switch the channel off.
- **What hiding the channel costs: nothing.** The foreground service, its type (`specialUse`) and the
  watcher run exactly the same; only the notification is not drawn. Android 14+ also lets the reader
  swipe it away with the same result. No trick is used: the notification is still posted, as the OS
  requires.

**Mi 9T reading (the lead, on the first alpha holding this change; not a gate on a stable).** Install
the alpha over the existing app, data kept. Turn the new-mail switch on (password remembered), lock the
phone and open the shade: the "Réception des mails" row is at the bottom with NO icon in the status
bar, and `adb shell dumpsys notification` shows channel `canari_mail_watch_min` with importance 1 and
no `canari_mail_watch`. Tap "Régler cette notification": the system page of that channel opens. Switch
the channel off, send the test account a mail, and confirm the new-mail notification still arrives and
`dumpsys activity services fr.emse.canari` still lists `MailWatchService`.

**The D8 reading's decisive line (2026-12-25).** Every refused `AuthRequest` logs, at info level and with no address or
password, `the AuthRequest was answered <fault code> (<kind>)` (`mailSession.ts`, `authenticate`). To read what Partage
answers for a mailbox that is gone, sign in once from a build with the in-app log for an `@etu.emse.fr` address that has
no mailbox (never a real person's) and write the code seen here: `account.NO_SUCH_ACCOUNT` keeps D8 as built,
`account.AUTH_FAILED` means D8 never fires and is redesigned on a fact that separates the two.
