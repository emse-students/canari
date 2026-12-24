# Testing methodology: environment traps, reconciliation and the wire

Part of [testing-methodology](testing-methodology.md). Platform behaviours that read as application bugs,
plus the two measurements that need a different instrument than a per-check verdict.

## Environment traps that read as application bugs

### Backend and server

- **A backend integration spec runs in UTC whatever the workstation zone.** Production runs the app and
  PostgreSQL in UTC and instants are bare `timestamp` (`baseline.sql`), which node-pg reads in the PROCESS
  zone; on a Paris machine a spec read a row an hour off and the server rightly bounded a read mark while CI
  was green. Each service's jest `globalSetup` pins `TZ=UTC` (`jest-utc.cjs`, `jest-global-setup.cjs`); a spec
  never pins it itself. Postgres stores UTC while the prod host is `Europe/Paris`: a DB timestamp is two
  hours behind a wall clock a test wrote down; convert, never "fix" the server clock.
- **A push to `main` is a restart of the server under the run.** Prod IS the test server; every commit
  reaching CD (even `tools/` only) stops the containers and nginx drops what was in flight (COMM-22's fifth and
  sixth cycles reported two sentences about the product). **A redeploy makes a run VACUOUS, never FAIL** (a
  transport failure is not an answer). `deploy.mjs`: the preflight WAITS for a deploy in flight, and `gate()`
  demotes a verdict whose window a deploy overlapped; when `gh` cannot answer the record says `deployWindow:
  unknown - <why>` and the verdict stands (a blind spot is reported, never guessed away).
- **The Cloudflare edge drops connections in bursts** and takes the SSH tunnel with it
  (`[ssh] <alias>: transport failure (255)` plus `ERR_CONNECTION_CLOSED`, no deploy nearby; 2026-08-21, prod
  uptime 59 days). A run in that window arms nothing: re-run it.
- **The test account is a real account and its other sessions join every group a check makes.** Three web
  devices of W1's user heartbeated at once, two driven by nobody; every device of a creator is fanned in, so
  they were slow on their Welcome and one asked again (the repair that kicks the stale leaf; `[KICK] Stale leaf
  ... removed` is `unexplained` BY DESIGN, `actions.welcomeRequest.test.ts`: GRP-8's PASS-DIRTY was correct dirt
  about a real device). The preflight diffs `user:online:<user>:*` against the driven devices and prints `FLEET
  #tag: N device(s) online that this run does not drive`: a NOTE, never a failure.
- **Reading one row's log finds what the ladder cannot ask.** HEAL-NEW-3 passed while the client log had
  `[SettingsBlockedSection.load failed] Error: blocks 500` and the server `EntityMetadataNotFoundError: No
  metadata for "UserBlock" was found` eleven times: all of blocking was down in production (`isBlockedWith`
  guards 1-to-1 and group invites). No row asks; the classifier does not fire on a 500 on a section the row
  never opens; the deploy was green (Nest maps every route); the fault was two lists disagreeing in one file
  (`forFeature` versus the root DataSource). A run's logs are read every pass, and the useful half is what the
  row was NOT asking about (here also: reconciliation covered 7 of 11 groups, deferring the rest for want of a
  probe sender; and `TooDistantInThePast` past-epoch noise sat three lines from the 500).
- **An observer pointed at the wrong estate answers, and its answer is always "no".** The campaign moved to the
  local estate on 2026-09-03; `psql` and `redis` followed `SITE` but `srvlog.mjs` still spelt `ssh <prod alias>
  docker logs <compose project>-<service>-1`, and production is never quiet, so it read as working for two
  days. COMM-14 recorded FAIL on `[CHANNEL_PUSH] channel=<id> message=<id> recipients=N` absent while the phone
  held both notifications (the local container had thirty such lines). **Every observer follows `SITE`, there
  is no second mechanism**: `estate.mjs` decides once at import for database, cache and logs; `srvlog.mjs`
  stays PURE (it may not import `names.mjs`: eleven gated self-tests run it in CI from a checkout without it),
  so `srvReport` takes its reader as an argument. **An absence is the weakest evidence and fails silently in
  both directions**: the same row read "no `[CHANNEL_PUSH]` line" as "the server notified nobody"; the service
  logs `recipients=0 of N ...` for that. Assert a COUNT, never a silence.
- **Reading the server's logs before filing a client defect.** See the section below.

### The phone

- **The phone's link to Google fails `ESTABLISHED`, and a push row cannot tell that from a silent app.**
  NOTIF-9 and NOTIF-11 FAILed twice each (`notifiedInMs: null`, 2026-09-07) while every reachable fact said
  ready (Doze whitelist, standby bucket 5, `deviceidle` ACTIVE, `ping` 24 ms, the app's own FCM token, `FCM sent`
  with no exception: Google ACCEPTED all six messages), the TCP connection to `:5228` ESTABLISHED and carrying
  none; forcing Play services onto a NEW connection delivered the backlog in five seconds. NOTIF-10 (the only row
  cutting the radios) repaired the link as a side effect, so the row after it passed and the rows after THAT
  failed, over two cycles. **The transport is a PRECONDITION, established before a row**:
  `phone.refreshFcmLink()` forces a new connection and proves it new; `fcmlink.mjs` refuses (a push row over a
  dead transport measures Google); every runner calling `phone.awaitNotification` renews first and
  `archive/transport-selftest.mjs` refuses one that forgets; the renewal is RECORDED (`fcmLinkMs`).
  `fcmSocket()` returns endpoints, never a boolean ("is there a connection" is yes in the exact state to catch;
  a link surviving a Wi-Fi toggle UNCHANGED is the dead one). Worst case is not a red row: MENTION-3's claim half
  asserts SILENCE, so a dead transport makes it pass.
- **A dump is not a screen.** Notification checks match the whole `NotificationRecord`; a Mi 9T drew a sender
  name with nothing under it while the record carried the decrypted text (NOTIF-1b passed
  `itCarriedTheMessageAndNotJustASenderName`). `InboxStyle` with zero lines renders `textLines`, never
  `contentText`: `phone.bodyIsDrawn` reads the template from the same dump and `drawnHits` is what a preview
  clause counts; hits without drawn hits IS the finding. Looking at the shade found it.
- **A cold start is not a steady state.** After `install -r`, NOTIF-1b sent while the app drained fifty pending
  invitations (the ten-second backstop delivered at 29 s; it had passed in 2190 ms warm). The fix is not a
  sleep: a warm-up message received in the FOREGROUND proves the socket is up and routing
  (`theAppWasRoutingBeforeItWasHidden`, a rig precondition named apart from a product verdict).
- **MIUI cuts a backgrounded app's network outright.** One fetch from the same page over CDP (adb, not the app's
  network): `status 404` in 49 ms in front, `error sending request for url` in 32 ms behind HOME; the FCM
  handler's `fetchWelcomeBundle` then fails as `Unable to resolve host "localhost"` (reads as a rig
  misconfiguration). `dumpsys netpolicy` is no help (identical foreground and background). Lift with
  `adb shell cmd appops set fr.emse.canari RUN_ANY_IN_BACKGROUND allow` and
  `adb shell dumpsys deviceidle whitelist +fr.emse.canari`, and assert it inside the row (`theOsLetTheHiddenAppKeepItsNetwork`). On a phone configured as
  it ships, the JS notification path does not exist and push is the only one.
- **`am force-stop` is not "the user killed the app"**: the STOPPED state cancels every FCM broadcast until a
  manual launch; use a swipe from recents or `am kill`.
- **A locked phone is a live app that is not connected, and the window it focuses is `NotificationShade`.**
  `dumpsys window` showing `mCurrentFocus=Window{... NotificationShade}` is the keyguard; `am start` answers
  "intent has been delivered to currently running top-most instance"; the socket is gone because the webview
  went `hidden` and the native foreground guard released it (design). `input keyevent`, `cmd statusbar
  collapse` and swipes fail against a keyguard; `wm dismiss-keyguard` clears it when there is no credential;
  `svc power stayon usb` keeps the screen on, not the device unlocked.
- **`logcat -b all` is the whole PHONE.** Scope to the app pid (`adb shell pidof fr.emse.canari`) before a word
  (an unscoped `forbidden` counted 26, all the modem printing `Received Forbidden PLMNs`).
- **The phone's message store is not IndexedDB.** On A1 the `CanariDB_<hash>` database has the expected
  `conversations`/`messages`/`outbox` stores, all count 0 while `/chat` lists a full list (the WebView creates the
  schema; the data is in the native Rust/SQLite store). A browser-shaped probe "proves" a total loss most
  convincingly right after a reinstall. Assert against the screen or the native store.
- **The phone's devtools socket is named after the PID and the app restarts on its own**: a forward from earlier
  points at nothing while the app is healthy, and a process with no WebView (the background push handler) is
  also a valid `pidof` answer with no devtools socket. Re-derive (`a1forward.mjs`); "no targets" means
  re-forward, never "the app is down".
- **A PIN gate mounts only on `/chat` and `/communities`**, so a LOCKED client reads unlocked elsewhere. Any
  launch, kill, reboot, radio cycle, `install -r` or self-restart re-locks it; a locked client decrypts and ACKs
  nothing. `input[type=password]` is wrong too (mobile is a KEYPAD with no input). `state.mjs` answers `LOCKED` /
  `unlocked` / `unknown (gate not on this route)`; `unknown` means run `pin.mjs` (idempotent).
- **The mobile login does not happen in the app.** Tauri hands the OIDC hop to a Chrome Custom Tab, a different
  devtools endpoint (`phone.mjs` forwards the WebView on the device port, Chrome on the next: 9333 / 9334 for A1).
  A script on the WebView alone saw a `/login` that never changed (2026-08-28, the form sat in Chrome for sixty
  seconds because CAS's cookie had not survived). `login.mjs` ends its wait on EITHER client and fills whichever
  holds the form. **The WebView may not survive the hop** (Android may kill the process): re-resolve the target,
  never hold a connection across it.
- **A freshly enrolled device is offered biometrics, and the offer must be DECLINED.** "Connexion rapide" says
  "Votre PIN sera efface de cet appareil": accepting destroys the one credential the harness can present.
  `clearOverlays` answers "Plus tard" before its Escape logic and reports it as debris. HEAL re-enrols on every
  pass.
- **Clicking through to an external app backgrounds the WebView** and throttles it: later reads are of a frozen
  page. **An offline RECEIVER cannot be faked in the browser** (`emulateNetworkConditions` fails new requests in
  about 10 ms and the receiver still renders); a true one needs `svc wifi disable` + `svc data disable`.
- **An install can succeed over a WebView serving a cached page.** Compare the loaded `_app/immutable/entry/*.js`
  names with the local build output, read from `performance.getEntriesByType('resource')`, not `script[src]`
  (SvelteKit boots from an inline module: a selector version asserts nothing).

### Chrome, CDP and the host

- **Chrome discards input events on a page it considers hidden**; native occlusion marks a covered window hidden
  with `windowState` `normal`. Launch flags `--disable-features=CalculateNativeWinOcclusion
  --disable-backgrounding-occluded-windows`; make a backgrounded tab by focusing another TAB. **Only one OS
  window has focus**: asserting `hasFocus: true` on two browsers asserts the impossible.
- **`client()` turns FOCUS EMULATION on, pinning the page `visible`**, which defeats backgrounding (`window.open`
  opens a sibling and the page stays `visible`). `background()` toggles it off for the duration; the restore asks
  for `Page.bringToFront` explicitly; a failed attempt closes its own tab (else stale `about:blank` windows).
- **CDP's Network domain is blind to the app's own requests on mobile**: `hooks.client.ts` swaps `window.fetch`
  for the Tauri plugin's Rust client. Record and inject failures from INSIDE the page, and keep such navigation
  client-side (a reload takes the patch with it).
- **`Log.enable` and `Runtime.enable` REPLAY what the page buffered**: a probe that connects, reloads and counts
  attributed 29 `SecretReuseError` (stamped 35 minutes earlier) to a fresh boot. Take a cutoff instant before the
  reload and drop events at or below it. **A reload DESTROYS the execution context they were enabled against**:
  3 classified events across a whole boot is a detached agent, not a quiet client. Re-send both on a tick across
  the window (idempotent).
- **A frozen Chrome renderer still answers `/json/list`** while every `Runtime.enable` times out; a fresh tab on
  the same profile does not help, the browser process is wedged: relaunch with `launch.mjs` and re-enter the PIN.
- **`window.open` returning `null` is not proof of a blocked popup** (the spec permits `null` for a cross-origin
  window that opened).
- **A node script holding an open CDP socket never exits**, and a buffering pipeline (`| Select-Object -Last N`,
  `tail`) prints nothing and reads as a hang: redirect to a file.
- **The message store is CIPHERTEXT at rest** (only `id` and `conversationId` are plaintext): a marker search in
  rows is VACUOUS, not negative. Assert on the rendered pane for presence, on id sets for reconciliation.
- **A conversation looked up by NAME is ambiguous** once the campaign created test groups (a group containing
  the peer matches the peer's name): resolve the id and report which conversation was used.
- **A virtualised count needs a FRESH MOUNT and the max over repeated polls**; a baseline needs a polled budget,
  not a fixed wait (a fixed sleep reported a healthy link as lossy).
- **A conversation-scoped banner only renders inside `ChatArea` and its phase store is in memory**: "no banner" is
  meaningless unless the conversation is open AND the window spans a fresh attempt (after a reload it is
  guaranteed).

## Reconciliation: the only way a silent loss can be seen

A silent loss leaves no mark where a SINGLE client can look (sender keeps its echo, server answered 201, receiver
never had the row): the evidence is a **set difference** between two clients' views of one thread. Every
campaign message carries a unique `PREFIX-<base36>` marker (DOM rows have no id; the marker embeds its send
time). The first version stated a wrong conclusion twice over: the list is VIRTUALISED (`innerText` holds only
rendered rows; two messages reported lost were held by the peer), and unequal windows make the diff noise (two
consecutive runs disagreed). A diff reported without `covered` AND `trustworthy` is not a result: the window is
FIXED (`RECON_WINDOW_MIN`, 90 min) and each side must hold a marker OLDER than it. **Both moved to the STORE on
2026-08-11** (a window onto the history is not the history: the pane read 60 rows of 1 804). No per-check
verdict substitutes for it: it found WP-LOSS-1 and WP-ECHO-1.

**The phone**: `recon.mjs` reconciled web clients only (a native client keeps messages in SQLite behind Tauri;
the `CanariDB_*` IndexedDB is a permanently empty vestige), leaving the device most likely to lose a message
unseen. Rejected: `adb pull` of `canari_<uid>.db` (2.4 MB of a real account's conversations: the credential leak
`mlsdb.mjs` refuses; a debugging motive does not change what the bytes are) and `sqlite3` in place (no binary
under `run-as fr.emse.canari`). **Ask the application, which already holds the file open**:
`plugin:sql|select` over IPC, callable from CDP, so only ids and counts return (`cipher_text` is never named).
The database is `sqlite:canari_<userId>.db` with the id taken from the page's own `mls_send_ledger_<userId>`
key (no account id on a command line); the RUNTIME picks the reader, not the port or label. First run:
RECONCILED across nine shared conversations, `onlyW1: 0` and `onlyA1: 0`, including the 4 282-message DM. When
data cannot be moved or read in place, the process already holding it open is the third option and usually the
only privacy-preserving one.

## Reading a repair on the wire

The history repair is invisible to the network panel (encrypted MLS application frames; the server sees one
`POST /api/mls/history-request` in `messaging.controller.ts`, which elects one online member and logs
`FORWARDED target=...` or `NO_PEER_ONLINE`). It is observable only in the CONSOLE
([chat](frontend/modules/chat.md) holds the design).

| Console prefix | Emitted by | Tells a check |
| --- | --- | --- |
| `[HISTORY_REQ]` | requester + responder | the whole negotiation, both ends |
| `[HISTORY_DIGEST]` | requester broadcast, responder receipt | leg 2 arrived, and in which mode |
| `[HISTORY_PULL]` | responder to requester | the REVERSE direction (requester holds more) |
| `[HISTORY_BUNDLE]` | responder | what was shipped, filtered by id |
| `[MLS]` | `setupMessageHandler` | escalation from a decrypt failure into the diff |

Four lines decide a verdict: `...: N to send, M to pull (identical stores)` (the diff RAN, the success line);
`no digest from <identity> ... - sending the whole store` (the fallback fired: the `HISTORY_DIGEST_GRACE_MS`
rendezvous lost, the old full dump under the new name; re-run); `store unreadable - staying silent so another
member answers` and `nothing to add and we are awaiting history too - staying silent` (deliberate silence).
**A responder that stays silent looks like one that never got the request**, so a "no repair happened" check
reads the responder's console too. The digest logs its MODE (`ids, N id(s)` exact diff; `range, N slice(s) at
depth D` the size fallback over the id space): say which ran. **A responder is elected at RANDOM** among online
devices except the requester's own (`messaging.service.ts`): record which device answered; the greener verdict
is the one that says less. Since there is exactly one repair, every HEAL check answers a quantitative question:
**how much traffic did the repair cost?** (the deleted rung broadcast about 450 frames/min for over ten minutes,
repairing nothing; a frame rate that does not fall back to the ordinary send rate is a finding).
