# Testing methodology: watching, time, and the build under the check

Part of [testing-methodology](testing-methodology.md). Rules 10-17, 35 and 36.

## Watching, and what a window means

### Rule 10. Forgiving an event means taking it out of the gate, never out of the record

A classifier decides what breaks `clean`, not what is kept. `ignoringOfflineCut` set `wsEvents: []`, which
destroyed the only DATED record of the instant the socket died (WP-RECONNECT-2 turned on exactly that
instant). Expected is not uninformative: the events a check provokes are the best-timed in its capture.
A line with no clock cannot be placed and bucket order is not a clock (`[WS] Disconnected` is a
`console.warn`, undated, placed by bucket order, which reversed a diagnosis). CDP carries real clocks (epoch
ms on console events, monotonic seconds on network events, convertible through the one event with both).
Keep two fields: `wsEventsDuringCut` beside a `wsEvents` the gate may empty, and a `timeline` that dates and
interleaves everything. The question a capture is asked is rarely the one it was written for.

### Rule 11. A cap is not a count, and a summary as long as its source is unread

`srvlog.mjs` kept `errors.slice(0, 40)` and printed `errors.length`: 40 whether the window held 40 or 900
(the window that was read held 1 154). Every truncated bucket carries its own `...Count` taken BEFORE the
slice. A 1 154-line list is read by nobody: collapsing each line to its shape (identifiers replaced by kind)
gave 33 sentences, the seven-service window 72. **The normaliser decides how big the work looks, so it is
load-bearing and tested**: 8-character correlation ids survived a 16-hex rule (287 copies counted as 287
shapes), and the device rule ran after the id rule so `web-<id>-suffix` stopped looking like a device. Both
are pinned in `srvclassify-selftest.mjs`, beside the assertion that different sentences must NOT collapse.

### Rule 12. An instrument's own limit arrives wearing the system's fault

`chat-delivery-service` reported `unreachable: spawnSync ... ENOBUFS`: Node's default `maxBuffer` is 1 MB
and that service writes about 11 824 lines a day. A limit scaling with activity fails precisely on the
subject with the most to say, while the quiet services read fine. Choose a ceiling against the loudest
case. `srvReport` files an unreadable service as `unreachable` and breaks `clean`, never `[]`: **an
unreachable service is not a quiet one**.

### Rule 13. An observation window must know whether its subject was replaced during it

Five `Connection reset without closing handshake` errors within 3 ms across four users were the teardown of
the old `frontend` containers 0.7 s earlier. **nginx is the single public entry point, so a frontend redeploy
severs every proxied WebSocket at once**; a run straddling a deploy attributes the fallout to whatever it
measures. A service STARTING inside the window (`Listening on http`, `Nest application successfully
started`) is `notable`, never benign. Also check which bundle a tab runs (`webstate.mjs`: `__sveltekit_<id>`
versus the served one): re-running without a reload measures the old bundle again.

**The same rule pointed at the CLIENT, where the replacer is the check itself.** READ-1/2/4 came back
PASS-DIRTY on one `Network.webSocketClosed` plus `[WS] Disconnected. Code: 1006`. The first attribution
(the window inherited the previous page's close) was wrong though its probe was right: **a probe answers the
question it was written for, the measurement is reusable, the inference is not.** Two controls settled it:
`wsidle.mjs` left W1 and W2 untouched for eight minutes (zero closes: nothing drops an untouched socket) and
`navclose.mjs` navigated three times (3 `Page.frameNavigated`, 3 `webSocketCreated`, 3 `webSocketClosed`, 3
`1006`). `openDM` is `goto` is `Page.navigate`: each check tore down its own socket.

- **Forgiveness is bounded by a counted proof.** `ignoringNavigation` forgives at most `documentsReplaced`
  closes; the (N+1)th still breaks `clean`. "Ignore a close whose open I never saw" would silence the very
  class the campaign exists to catch. The right counter is main-frame `Page.frameNavigated` (1:1);
  `Runtime.executionContextsCleared` fired six times for three navigations.
- **The window opens BEFORE the navigation** (`gotoWatched` watches first, navigates second); a late window
  is blind to the boot, where a startup defect lives.

### Rule 14. A fix must name the observer whose signal it improves, and that observer must be able to see it

`closeForUnload` (close with `1001 - going away` so a routine navigation stops spending the code that means
"an intermediary dropped the link") was measured inert and reverted. The client cannot see it:
`CloseEvent.code` carries the code the SERVER sent in its half of the handshake, and at unload the document
is gone first, so the browser fills `1006` (3 navigations, 3 x 1006). The gateway cannot either: it matches
the app's `{"type":"disconnect"}` frame with `handle_disconnect(...); break` (`chat-gateway/src/handlers.rs`)
and has left its read loop, so `Client closed connection: {:?}` never fires for a self-announcing client (0
against 12 explicit disconnects in 25 minutes of production). Before writing a fix, name the log line,
counter or screen that will read differently, and check that something reaches it.

- **A discriminator firing identically with and without the change discriminates nothing**
  (`unloadframe.mjs` counted the `disconnect` frame, which predates the fix; W2 on the old bundle emitted
  it too). Run the negative control before believing the positive.
- **A navigation does not pick up a deploy; only a cache-busting reload does** (`Page.reload
  {ignoreCache:true}`). `bundle-id.mjs` reads loaded chunk hashes off the resource timeline; an EMPTY
  fingerprint compares equal to itself and reports "unchanged" for ever.

### Rule 15. A discriminator carried in a label discriminates nothing

The mailbox barrier separated NESTED (caller inside the open catch-up session: a deadlock) from CONCURRENT
(beside another's: wait) by `caller.includes(s.groupId)`, "by convention `<site>:<groupId>`". No call site
carried one (all seven pass bare literals; only unit tests used `'history ask:g-abc'`), so every real
occurrence read CONCURRENT and a recurring deadlock would have said "nothing to fix". A convention the code
does not enforce is a comment; test the discriminator against the population it will run on (one grep for
call sites); then carry it as a parameter (`waitForMessageQueueIdle(caller, catchUpGroupId)`: a value the
compiler demands cannot be forgotten). Classify where the fact is known, as a type.

## Time

### Rule 16. Wait for the event, never for a delay; a wait that can end two ways asserts the state between

A fixed delay is too short (MUT-11 flapped on `sleep(300)`, the real spread 157-1453 ms: "never happened"
equals "not yet") or too long (every run pays). The condition to wait for is the one the verdict asserts
(MUT-18 waits for convergence itself: `convergedInMs: 22` against a 3 s guess).

- **An absence can only be waited out, and the constant comes from the run's own measurement**, ending early
  on the refuting event: MUT-13 watches `silenceWindowMs = max(1500, 6 x reactorNotifyMs)` where
  `reactorNotifyMs` is the positive leg's measurement, breaking the instant a notify POST appears; NOTIF-9
  uses `max(8 s, 2 x notifiedInMs)`. **The window is recorded in the row** (`0 over 1500 ms when the same
  request took 156 ms` can be judged; a bare `0` cannot).
- Two delays are legitimate and say so where they sit: one that IS the behaviour (`longPressBubble` holds
  700 ms against the app's 420 ms threshold) and one pacing a poll.
- **A unit test's `setTimeout(0)` is a delay.** `channelSeal.followerTab.test.ts` waited one macrotask for the
  executor to reach the salon gate (it first opens the payload with WebCrypto): on a loaded runner the gate
  fired inside the NEXT test after `vi.clearAllMocks()`. It awaits the gate mock's own call.
- **A wait that can end two ways asserts the state between them.** `openChannel` waited 15 s for the
  composer; "click received and never HANDLED" and "handled and the chat area rendered nothing" (`ChatArea`
  renders nothing while its conversation is missing from the store) end identically with opposite fixes. A
  channel selection changes no URL, so assert the intermediate state (the row becoming `aria-current`, which
  already existed for screen readers: an affordance that makes a state announceable makes it assertable).
- **The setup runs inside the observation window.** Both `watch` calls opened after `openChannel`, so the
  throw carried no console line. A setup that fails IS the check failing: watch first (`report` forgives the
  navigation by counting `Page.frameNavigated`) and drain reports into the setup failure's own record. **A
  re-run is not a recovery**: four green passes destroyed the only window in which the fault was visible.

## The build under the check

### Rule 17. Date the build before believing anything it says; the build's own log strings are the date

A1 was measured for hours against a stale DEBUG APK. The phone printed `[QUEUE] STUCK: messageCallback has
not settled after 60s`, a string a commit had deleted that day; one `git log -S` dated the build in seconds.
A log string is version-stamped evidence a process hands you free, while `versionName` is a constant
edited at release time (read `0.13.1` on both).

- **A debug build is not the app.** Debug is about 10x release on the WP-ANR-1 fixture: behavioural verdicts
  survive the distinction, performance verdicts do not.
- **Check the signature before planning an install.** `dumpsys package | grep pkgFlags` says `DEBUGGABLE`; a
  debug-keystore install and a release-signed APK cannot replace each other
  (`INSTALL_FAILED_UPDATE_INCOMPATIBLE`) and the only way across is an uninstall that wipes `mls.bin`.

### Rule 35. A build label is evidence only if resolved against a history that contains the build

`/_app/version.json` carried a millisecond timestamp and `resolveStamp` asked for the newest `origin/main`
commit at or before it: exact for a deployment (built from a pushed commit), not for a phone APK built from
the working tree and pushed hours later. A1's one bundle was `6748f6b8` on 207 MUT rows and `a7981206` on the
NOTIF rows. The tell is the PAIR: identical `builtAt` under two commits is impossible and only a query
against a MOVING ref makes it. **Since 2026-10-05 the build names its own commit**: `kit.version.name` is
`<builtAtMs>-<sha>` (`frontend/kit.config.js`, which throws without git) and `parseBuildStamp` in
`tools/cross-client-harness/buildstamp.mjs` reads it back; no ref, no clock, no inference; a bare-number
bundle is refused, not guessed. The stamp is computed ONCE per process (a `Symbol.for` slot on `globalThis`;
#1476 stamped at every load, giving one output two ids and failing `check-bundle-consistency.mjs` on
`v1.0.4-alpha.1`); deliberately not an env var (it would outlive the build);
`src/svelteConfigStamp.test.ts` loads the config twice and expects one name, while two builds of one commit
still differ (the `updated` poll needs that). `builtAt` is the identity, the commit the label; the ledger is
append-only and the board carries corrections.

### Rule 36. A client's build must be read from the client; pointing at production is not running it

`ORIGIN` is `{ W1: SITE, W2: SITE, A1: 'http://tauri.localhost' }`; every A1 runner stamps `a1Build` since a
deploy cannot reach an APK. `clientBuild()` read a same-origin `fetch('/_app/version.json')`: true for the
APK's own asset, but for W1/W2 a round trip answering what production serves NOW, not what the tab executes.
**A browser left open across a deploy keeps executing the old bundle and its console looks reloaded** (GRP-3
PASS-DIRTY on an `[OUTBOX] ... evicted` spelling replaced four commits earlier, absent from all 205 served
chunks).

- The stamp cannot be repaired after the fact: such rows are CONFIDENTLY MISATTRIBUTED and cannot be audited.
- Staleness is per-check, not per-run (SvelteKit polls `version.json` and reloads on the next navigation, so a
  client is stale for an unpredictable PREFIX of a run): the gate sits before EVERY job (one CDP connect when
  current).
- The discriminator comes from where the decision is made: `ORIGIN[device] === SITE` says which clients the
  deployment serves, not a device-name list kept elsewhere.
- The proof for the web half: the shell writes `__sveltekit_<id>` as a GLOBAL baked into the bundle, so a
  running page carries its own build id in `window`, compared with the served shell's.
- It went unseen because "reload W1/W2 onto the current bundle before any repair check" was a prose rule;
  `bundle-id.mjs` detected and `reload.mjs` repaired, and the only caller of each was a comment in the other
  (rules 21 and 22). The seam that can refuse a run is the preflight, where the question now lives.
