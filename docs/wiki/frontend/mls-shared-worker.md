# The browser-wide MLS worker

**Status (2026-12-17): designed, feasibility measured, slice 1 built, the worker hosts the MLS
service interface (slice 3, pull requests 1, 2 and 3: the close discipline of a worker that holds a
socket and a persister, the gateway signals over the ports), behind a compiled switch that is OFF.** The entry and its plan: [backlog](../backlog.d/mls-state-ownership-native-checkpoint-and-resume.md#p2---a-browser-wide-worker-holds-the-mls-state-instead-of-a-leader-tab).
The model it replaces: [multi-tab leadership](../protocols/mls-protocol.md#multi-tab-leadership) and
[chat](modules/chat.md#a-follower-tabs-commits-are-run-by-the-leader-2026-11-08).

On the web, one tab per browser profile holds the MLS state today, and every other tab proxies
through it. Every defect of the multi-tab chantier came from that role living in a DOCUMENT, which
the browser hides, freezes, discards and navigates under the member. This page moves the role into
a `SharedWorker` that no tab owns: tabs become views over one state.

## The owner's decisions of 2026-12-06

Recorded in [decisions](../decisions/owner-decisions-of-2026-12-06.md) (items 4 and 5).

1. **Straight to the `SharedWorker`.** The interim fix (keep the leader tab, skip the promotion
   reload) is not built: it would add one more seam to a model this change deletes.
2. **The unlock becomes browser-wide.** Unlocking one tab unlocks the other open tabs of that
   browser; closing every tab relocks; a lock from any tab locks them all. This touches charter
   principle 1, _your messages are yours_ ([principes](../../principes.md)):
   one unlock now opens every window of the browser. What keeps the principle whole: the key is
   held in MEMORY only, never in storage - by the worker, and by each attached tab for as long as
   tabs still read the stores sealed under it (`SealedStore`: `messages`, `graine`, `outbox`,
   `db/types.ts`), exactly as each unlocked tab holds it today; it dies with the last tab of the
   browser; and nothing about where content is encrypted changes - on the device, before it leaves.
   The member who closes the last window has locked the device, as today. Whether the sealed reads
   move behind the port, so the key never reaches a tab, is a question slice 4 answers before it
   ships, written here when decided.

## What was measured (the spike, 2026-12-06)

A probe page and a shared worker (`tools/shared-worker-probe/`, run it with
`bun tools/shared-worker-probe/server.mjs`, open `http://localhost:8787/` and `/death.html`) asked
each engine on this workstation what a `SharedWorker` may do. Reported to the server by the page,
never read off a screen.

| Inside a `SharedWorker`                                              | Chrome 158 (Windows)             | Firefox 161 (Windows) | WebKit (Playwright build, Windows)         |
| -------------------------------------------------------------------- | -------------------------------- | --------------------- | ------------------------------------------ |
| `new SharedWorker` in the page, classic and `type: 'module'`         | yes                              | yes                   | yes                                        |
| `Worker` constructor (a nested dedicated worker)                     | **absent**                       | yes, answers          | **absent**                                 |
| IndexedDB open, put, get                                             | yes                              | yes                   | yes                                        |
| `navigator.locks` request and query                                  | yes                              | yes                   | yes                                        |
| `WebAssembly.instantiate`                                            | yes                              | yes                   | yes                                        |
| `WebSocket` to the origin, with the `HttpOnly` cookie on the upgrade | yes                              | yes                   | yes                                        |
| `fetch` with the `HttpOnly` `SameSite=Strict` cookie                 | yes                              | yes                   | yes                                        |
| OPFS (`navigator.storage.getDirectory`)                              | yes                              | yes                   | **absent** (`navigator.storage` undefined) |
| Two builds of one worker (same `name`, different URL)                | two workers; the lock grants ONE | same                  | same                                       |
| A worker that closes releases its held lock to a queued tab          | yes                              | yes                   | yes                                        |

What the sources add, for engines this workstation cannot run:

- **Chrome for Android has `SharedWorker` since Chrome 148** (stable 2026-05-05): _"SharedWorker is
  being re-enabled on Android while this behavior is investigated"_, with the warning that instances
  _"might terminate unexpectedly, without notifying users or web developers"_
  ([release notes](https://developer.chrome.com/release-notes/148)). The backlog entry's "no
  `SharedWorker` on Chrome Android" predates that; caniuse lists Chrome Android 158 as supporting it
  ([caniuse](https://caniuse.com/sharedworkers)). A worker killed silently is exactly what the death
  proof below answers, so Chrome Android takes the worker like any engine that has it.
- **Samsung Internet** has no `SharedWorker` (caniuse, versions 5 to 31): it keeps the tab model.
- **Safari macOS and iOS** have `SharedWorker` since 16.0 (caniuse). WebKit does not expose `Worker`
  inside a shared worker ([WebKit bug 265263](https://bugs.webkit.org/show_bug.cgi?id=265263)), which
  the Playwright WebKit build confirms. Real Safari is a reading owed (below).
- **Chromium has no nested worker in a shared worker** (tracked by crbug 31666; measured above).
- **Firefox for Android** is listed from 161.

**What follows from the measurements.**

- The three page-started MLS workers (`mlsCrypto`, `mlsEncrypt`, `mlsKeyPackage`) **run inline in
  the shared worker, on every engine**, never as nested workers: two of three engines cannot start
  one, and one code path for all engines is the simpler fact. They existed to keep the work off the
  main thread, and the shared worker already is off it.
- **OPFS stays out of the worker**: WebKit has no `navigator.storage` there. A path that needs OPFS
  (the segmented media writer) stays in the tab or a dedicated worker a tab starts.
- **The socket and the auth reach the worker without storage.** The web socket authenticates by the
  `canari_ws_token` cookie, which the worker's upgrade carries; the refresh cookie reaches the worker's
  `fetch`. The access token stays in memory: the worker joins the cross-realm refresh already
  serialized by the `canari-refresh` Web Lock ([sessions](../sessions.md)), so a worker refresh and a
  tab refresh never race, and a tab hands its fresh access token to the worker over the port (memory
  to memory). Nothing moves to `localStorage`.

## The capability, chosen once at boot

`mlsHostCapability.ts` answers ONE of three, logged once with the engine:

- `single-webview` - Tauri (iOS, Android, desktop): one webview, the native engine. Unchanged.
- `shared-worker` - `SharedWorker` and `navigator.locks` both exist, AND the build compiles the
  worker in (`SHARED_WORKER_MLS_COMPILED`).
- `tab-election` - everything else: the leader-tab model as it stands after `1.8.0`. Samsung Internet
  is the engine named today.

This is a capability, not a fallback: a `SharedWorker` that fails to start on an engine that has one
is a defect, accused at `error`, and never a quiet switch to the tab model.

## The design

### One owner, proved by a lock

- **The worker alone owns** the `BaseMlsService` web client and its WASM instance, the gateway
  socket, the inbound pipeline and the ACK hold, the checkpoint persister, commits, key packages and
  the outbox flush. A tab never loads the MLS state.
- **The worker takes `canari-tab-leader` BEFORE it loads the state, and holds it for its life.** The
  worker URL is content-hashed per build, so a deploy can run two workers of one name at once (an old
  build's still serving its open tabs, and the new one): measured, both start, and the lock grants
  one. The second WAITS, with no state loaded, and says so to its tabs (`phase: waiting-for-lock`).
  Uniqueness of the worker is never assumed: it is the assumption that broke the leader tab.
- **The lock is the same name the leader tab takes, AND the worker also holds `canari-tab-serving`.**
  An old build's tab may steal `canari-tab-leader` in a hand-over, but only while holding
  `canari-tab-serving` (`tabLeader.ts`, `takeHandedOverLead`, taken `ifAvailable`); a worker holding
  it closes that steal with no new code on the old side. The worker is `owner` only once it holds
  BOTH; a steal that lands anyway (its thief took the serving lock first) rejects the worker's lock
  request, and the worker goes `lost` - it writes nothing again until it re-elects (below) and lets the serving lock
  go (first adversarial review of slice 1).
- **Between two builds that both have the worker, the build the server serves NOW decides the deploy
  window, never an order of versions** (slice 2, `mlsHostCore.ts`). The first draft ordered builds
  by `compareSemver`, and its adversarial review broke it twice: production may be ROLLED BACK to an
  older release (the newest build is then the stale one, and its tabs would reload for ever), and
  the lock queue grants in ARRIVAL order, so retiring "to the newer build" handed the lock to
  whoever queued first - possibly an older one. The fact used instead is the one the stale-build
  recovery already reads: `/_app/version.json` (`staleBuild.ts`, `readServedVersion`), compared with
  the build a worker IS: SvelteKit's `version.name`, compiled into every bundle as `VITE_WEB_BUILD`
  (`vite.config.js`), the worker's included. That also makes each build's worker a different script,
  hence a different `SharedWorker`; a tab of another build reaching a worker is a defect, refused
  (`other-build`). Never learnt from a tab: the second review showed a build learnt from the first
  `hello` let two builds share one worker that carried the wrong one. Read at each decision, never
  remembered:
  - **a worker whose build is not served never QUEUES** for the locks: it goes `superseded` at once
    and its tabs reload into the served build;
  - **the GRANT is a decision too**: a worker granted the owner lock reads the served build again
    and stands down (`superseded`, the lock released) if the server stopped serving its build since
    it queued - so the arrival order of the queue cannot hand the state to a stale build;
  - a queued worker announces `successor-waiting { workerId, build }` on `canari-mls-host`; one that
    becomes OWNER announces `owner`, and every waiter answers it by announcing itself again - so a
    waiter that spoke before anyone owned is heard by the next owner, by an event, never a retry;
  - the OWNER answers an announcement from its own read of the served build: the waiter's build is
    served and its own is not - it goes `retiring` (slice 3 drains here), releases both locks and
    goes `retired`, terminal; its own build is served and the waiter's is not - it posts
    `superseded { to }`; anything else (the same build, or two stale ones) - neither displaces;
  - a waiter told `superseded` stands down only if ITS OWN read says its build is no longer served:
    a word from an owner that has since died, or that read a server since redeployed, is not a fact;
  - only a QUEUED worker listens or speaks: one that never queued (a stale build, a refused alive
    lock, no hello yet) has nothing to offer, and an owner must never retire to it;
  - **the served build unreadable decides nothing**: offline or a transport failure is evidence
    about the network, never about the build. A starting worker then queues as the build its tab was
    just served (that page IS the evidence), a granted one takes the lock, and an owner keeps what
    it has - and the question is asked again on the next EVENT, never on a timer: every `hello` a
    queued worker welcomes (a new tab is a fact) and the worker scope's `online` make it announce
    itself again (`nudge`), so a waiter's answer reaches an owner that can now read the server. A
    read has no end of its own beyond the browser's network failure: a stalled one leaves a starting
    worker unqueued (its tabs see `waiting-for-lock`) or an owner undecided until the next event -
    and a stall at the GRANT holds the origin-wide leader lock for its whole duration, so everyone
    behind it (served waiters and old election tabs alike) waits with it, ended only by the browser's
    or the edge's own failure. The failure most likely during a deploy, a 5xx from
    `/_app/version.json` while the containers swap, fires no `online`: that hand-over waits for the
    member's next tab or reload, which slice 3 makes visible;
    The channel carries no account, on purpose: a stale owner of ANY account retires to a waiter of the
    served build, since the build is a fact about the origin. The reload of `retired` and
    `superseded` tabs is slice 3's, through the stale-build recovery's once-per-build record (so a
    shell the server keeps serving old cannot loop); slice 2 publishes the phase. Until that reload,
    a `retired` worker's tabs have no owner of their own build, and if the worker it retired to dies,
    nobody owns until a tab of the served build starts the next one.
- **A worker that retires because its own writer ended** (not to a served build) is the other
  `retired`: it re-elects itself at the next tab that attaches ([pull request 3](#pull-request-3-the-socket-and-the-persister-in-the-worker-2026-12-17)).
- **The FIRST deploy (an old build with no worker) has no such order**, and its cost is stated
  rather than hidden. An old leader tab hears nothing on `canari-mls-host`, so the new worker waits
  until that tab closes or reloads. Meanwhile (slice 3): a new-build tab whose worker is
  `waiting-for-lock` runs as a FOLLOWER of the old leader through the existing follower path, as the
  backlog's migration step 3 planned, and reloads once when the worker becomes `owner`; and old
  followers whose delegation records the worker cannot run are answered `not-delegable` by the
  worker (which then reads the records' store), so they show the existing main-tab sentence instead
  of waiting. This window happens once, at the first deploy of the worker - and its mirror, a
  ROLLBACK to a build without the worker, costs the same: the served old-build tabs queue in the
  election behind a worker that never hears them and never retires, so they follow it until every
  worker-build tab closes.

### Tabs are views over a `MessagePort`

Every message carries the protocol number (`MLS_HOST_PROTOCOL`); a mismatch is a defect accused at
`error` (two builds never share a worker, since the URL differs, so it cannot happen by design).

- **`hello`** (tab to worker): the tab's id, its build, and the name of a lock the tab took BEFORE
  saying hello and holds while attached (`canari-mls-tab-alive:<tabId>`). The worker queues on it:
  the grant means the tab closed, crashed or was discarded, and its port leaves the broadcast - a
  fact, never a goodbye a dying tab cannot send. Answered by **`welcome`**: the worker's id, its alive
  lock's name, and the SNAPSHOT `{ version, phase, ... }`; or by **`unavailable`** with a typed
  reason: `alive-lock-refused` (its death would be unprovable, so it serves nobody),
  `other-account` (the hello names another account than the worker's), `other-build` (a tab of
  another build, which its own worker script should have served), or `not-hostable` (a scope
  without Web Locks, or a worker not named for an account - the entry builds its core at the first
  `connect`, never at load, and answers every hello rather than leave a tab waiting). The tab
  takes the snapshot in the very handler of the welcome, so an update queued right behind it finds
  the snapshot it follows (a defect the tests caught in review, 2026-12-06). A call made before the
  welcome is refused `not-open`: a tab that has drawn nothing has no view to act on.
- **Versions belong to ONE worker.** A new worker starts at version 0 again, so a tab that reattaches
  (slice 3) opens a NEW view - its snapshot and every `basedOn` are keyed by the worker id, never
  compared across workers.
- **`update`** (worker to every tab): `{ version, change }`. The version is a counter owned by the
  worker, bumped by exactly one for every change and posted to every port in the same turn. A tab
  applies `version === local + 1`, ignores `version <= local` (already in its snapshot), and on a GAP
  asks a fresh snapshot (`snapshot-request`). A `MessagePort` is ordered, so a gap means a defect,
  and it is accused; the resync is what keeps the view right while it is found.
- **`call`** (tab to worker): `{ id, op, args, basedOn }`. `basedOn` is the snapshot version the tab
  acted on. An op declared VIEW-BOUND (one whose meaning depends on what the tab showed: send into a
  group at the epoch it displayed, remove the member it listed) is refused `stale-view` with the
  current version if a change touching its subject landed after `basedOn`; the tab redraws from the
  updates it already has and the member decides again. Never a clock: the version says whether the
  view was current.
- **`signal`** (worker to every tab, protocol 4): a gateway signal the worker's socket received
  (`gateway-open`, a CanaQuiz game frame), unversioned and carrying no state ([pull request 3](#pull-request-3-the-socket-and-the-persister-in-the-worker-2026-12-17)).
- **`accepted { id }`** is posted the instant the worker's handler starts, and **`result { id, ok,
  value | error, version }`** when it ends. A tab knows, at every moment, which of its calls are sent,
  which are running, and which finished.

### A dead worker is proved dead; a wedged one is shown, not guessed

- **Death**: the worker holds a lock of its own (`canari-mls-worker-alive:<workerId>`) for its whole
  life; every tab queues a request on it right after `welcome`. The browser grants that request
  when the worker is gone. MEASURED for a worker that closes itself (`self.close()`) in the three
  engines; a crash, and Chrome Android's silent kill, release a dead context's locks by the Web
  Locks specification but are a reading owed. The tab then starts a new worker (`new SharedWorker`
  with the same URL and name gives the next one), which takes the locks and loads from disk.
- **Every call unanswered at a death is `worker-gone`, and MAY HAVE RUN** - accepted or not. The
  `accepted` message comes over the port and the death proof from the lock manager, two channels
  the browser does not order against each other, so a tab can learn of the death before it handles
  an `accepted` already sent: "never accepted" is not evidence of "never ran" (first adversarial
  review of slice 1). Nothing is replayed blindly: what a commit-bearing call needs to survive a
  death is a durable record and a run lock, as the leader-tab handover has today (slice 3 carries
  them over). For the same reason an `accepted` or a `result` the dead worker posted may still land
  after the death proof: it is dropped with a plain line (`answered worker-gone already`), never
  accused, while an answer naming an id this tab never sent stays an error.
- **A start the worker refuses releases what it took** (`startMlsHost`): the tab's own lock and the
  port are let go before the promise rejects, so a refused tab holds nothing.
- **A worker that dies BEFORE its welcome** (a tab attaching to an instance Chrome Android is
  terminating) - ANSWERED 2026-12-06, the gate of slice 3 (`mlsHostAttach.ts`), after an adversarial
  review of a first answer. **No event can prove that death, so none is waited for.** The obstacle:
  before the welcome the tab cannot tell "not started yet" from "died before taking anything". A
  Web Lock is released when its holder dies, but the tab does not know which lock the worker holds
  (the worker's id arrives in the welcome), and a name it could know in advance it could also be
  granted FIRST, before the worker's script ran, which reads exactly like a death;
  `navigator.locks.query()` is a snapshot, not an event. `SharedWorker`'s `error` event covers a
  script that fails to LOAD, never a kill; a `MessagePort` `close` event exists in Chromium (the
  engine where the kill happens) but not in every target engine, so it can only ever be one more
  event, never the proof. A timeout would only guess. So the design makes that death HARMLESS and
  RECOVERED BY AN EVENT:
  - **the boot never waits on a welcome**: `startMlsHost` returns the attachment at once and the
    page draws; a page handed a dying instance is visible from its first frame, so the events that
    rescue it are the member's own gestures, each of which `attach`es;
  - **attaching is idempotent**: `new SharedWorker(url, name)` reaches the live instance if there is
    one and starts a fresh one if not, and a worker welcomes every port. An attempt to a live but
    slow instance costs one more port and tab lock until the welcome, after which the losers are
    closed and the worker drops them by their tab locks;
  - **a tab attaches again on its own EVENTS, never a timer**: back to visible
    (`visibilitychange`), `pageshow` (back from the back-forward cache), `online`, and every gesture
    that needs the worker while no view is open. The triggers are removed by `detach` (sign-out), so
    nothing is said after it;
  - **an attempt ends on a FACT**: its welcome, a refusal (`unavailable`), its worker script's load
    `error` (a deploy removed the old chunk: `worker-failed-to-load`, the attempt closed and its
    lock released at once), or a close. A new attempt REPLACES the one still pending and carries its
    gestures, so at most one is ever in flight (an instance that never answers - a module whose
    top-level threw gives no `error` and no `connect` - costs one port and one lock, not one per
    event); each attempt holds a tab lock of its own (`<tabId>:<attempt>`), so it never waits for a
    replaced one; a refusal is accused once, by the attempt;
  - **a death proved AFTER the welcome closes the view and waits for the next event**: attaching at
    once would loop, with no member's act in it, on a worker that dies on every start (an OOM in
    WASM, a snapshot that kills its scope); event-driven, such a worker costs one start per act;
  - the tab id must be unique per DOCUMENT (slice 3 takes `crypto.randomUUID()` at boot): a
    duplicated tab copies `sessionStorage`, and a copied id would ask for a tab lock its original
    holds.
    What is left owed is a measurement, not a design: that a tab back from the background on Chrome
    Android 148+ reattaches and gets its welcome (readings, below).
- **A wedge** (alive, lock held, event loop not returning): no event proves it, and a timeout would
  only guess. The design removes the cause instead: every operation whose cost grows with a
  conversation (bulk decrypt, history, checkpoint export) runs in BOUNDED steps that yield between
  them, so the event loop is never held for a time that grows with the data. What is left is made
  VISIBLE, from state and with no threshold: the tab holds the list of calls sent and not answered,
  with their op and whether the worker accepted them, and a gesture that waits on one shows "busy:
  <op>" from the moment it waits; the in-app log names the op. A worker that hangs is visible in
  every tab at once rather than hidden in a background one, and closing the windows ends it - which
  is the whole recovery a hung leader tab offered, made honest.
- **The worker's own log** (`[MLS-HOST]` lines, its ERROR lines included) is `console` only in
  slice 1. Slice 3 forwards it to ONE attached tab's in-app log, or the export loses the half that
  matters (the 2026-11-10 lesson).

### The unlock and the lock

- The worker holds the device key, in memory only, from the first tab's unlock. A tab that attaches
  to an unlocked worker reads `unlocked` in its snapshot and shows no keypad.
- A lock (the member's gesture in any tab, a sign-out, a session that ended, any automatic lock a
  later change adds) is a `call` to the worker: it drops the key, ends the session and posts
  `update { change: locked }` to every tab, which shows the keypad.
- The last tab closing ends the worker (a `SharedWorker` lives while it has clients), and the key
  with it: the next tab starts a locked worker.

### When every tab closes, and freezing

- The worker ends with its last client; nothing is lost that a tab close loses today (the ACK hold
  keeps every frame until a landed checkpoint or a stored row covers it). Push stays the service
  worker's.
- Chromium freezes a worker only when all its clients are frozen, so one visible tab keeps it running.
  To be read before it is believed (below).

## The slices

Each is a draft pull request of its own, adversarially reviewed as MLS code.

1. **The shell, the lock, the switch** (this change): `SHARED_WORKER_MLS_COMPILED = false`,
   `mlsHostCapability.ts`, the worker entry (`workers/mlsHost.sharedworker.ts`), its core
   (`mls-client/mlsHost/mlsHostCore.ts`: the alive lock, then the leader and serving locks before
   anything, `lost` on a steal, the tab locks, the snapshot and update versions, `accepted` and
   `result`) and the tab side (`mls-client/mlsHost/mlsHostConnection.ts`: the version rules, the
   death proof, the pending calls). **Not wired into the boot** (`mlsHostStart.ts` has no caller
   yet, so the worker is not even bundled): with the switch on, the worker would take the leader
   lock from every tab's election, so the switch's revival condition is slice 3. The boot only logs
   the capability, the population reading for the rollout.
2. **The deploy-window order** above, and the account binding. **One worker per account**: the
   worker's `name` is `canari-mls:<accountKey>` (`mlsHostWorkerName`), so a tab of account B never
   attaches to account A's worker and can never be served A's state; the `hello` carries the
   account key too and a worker refuses a tab of another account (`unavailable`, `other-account`),
   the defect that would mean the name was built wrong. The key is never logged. **The owner locks
   stay origin-wide** (`canari-tab-leader`, `canari-tab-serving`) - the recommended, reversible
   option, decided 2026-12-06 under the owner's absence rule and written here: it keeps the first
   deploy's exclusion with an old leader tab, which knows only those names, and it is what the
   leader-tab model does today (a second account's tab cannot lead either). So a second account's
   worker of the same build WAITS while the first account has a tab open (a STALE owner of either
   account retires to a served one: the build is a fact about the origin); two accounts served at
   once would need the lock names to take the account key once no build without the worker can still be open.
3. **The MLS client moves into the worker**, the three page workers inline, the socket, the persister,
   the outbox; tabs call it. The switch goes on for dev here.
   **Its gate comes first, in a change of its own** (`feat/mls-worker-attach-gate`):
   - "a worker killed before its welcome" is answered ([the death
     section](#a-dead-worker-is-proved-dead-a-wedged-one-is-shown-not-guessed)): event-driven
     attachment that the boot does not wait on, `mlsHostAttach.ts`;
   - the build name reaches the worker chunk, proved at two levels. `workerDefine.test.ts` bundles a
     `?sharedworker` fixture with Vite and asserts the `define` is in the emitted worker chunk and
     that two build names emit two worker file names (Vite's behaviour). And
     `scripts/check-shared-worker-build.mjs`, in `bun run build`, reads the APP'S OUTPUT: the boot's
     capability line must be built with the build name (the app's own `define`); the worker chunk
     must be emitted exactly when a page can start it (`canari-mls-host:bundled` in the starter's
     log line), so a renamed chunk fails rather than reading as "the switch is off"; and every
     emitted worker chunk must carry the name.
     Owed by the change that wires the boot (second review of the gate): "a gesture" is broad - any
     `pointerdown` or `keydown` on the document, not only MLS actions - since a member only reading
     has no live delivery after a worker death until an event; an immediate re-attach may be allowed
     once the dead worker had PROVED progress (reached `owner`), a termination by proof and not a
     clock; and the attachment gets an `onConnection` hook, so a consumer of a closed view is told.
     The switch goes on for DEV in the change that moves the MLS client in, never before: on its own,
     a worker takes the leader lock from every tab's election and leaves each a follower of no one.

   **The rest of slice 3 is five pull requests, in this order** (plan approved under the owner's
   delegation, 2026-12-06):
   1. **The host interface, with an IN-PAGE host and no behaviour change** (`mlsHostInPage.ts`).
      `IMlsService` IS the host interface: every caller already holds it, through `mlsHolder.ts`,
      and `createMlsService` now returns `createInPageMlsHost(service)`, which forwards each member
      to the page's client (the same arguments, `this`, answer and throw; the method looked up at
      each call). `MLS_HOST_MEMBERS` enumerates the 169 members with a kind the COMPILER derives from
      the interface (`MlsHostMemberKinds`), so a member added or a kind written wrong fails to build:
      115 `async`, 53 `sync`, one `handler` (`onChannelEvent`, an assigned property, forwarded as a
      get and a set). One piece of state keyed by the service instance is written as `this` and read
      with the host: the external-commit window (`externalCommitVerdict.ts`), which resolves its owner
      through `mlsHostServiceOf` (`mlsHostIdentity.ts`) - a test proves the answer unchanged, and fails
      without the resolution.
   2. **The worker hosts the real `WebMlsService`** (built 2026-12-09), with `mlsCrypto`, `mlsEncrypt` and
      `mlsKeyPackage` run inline (no nested worker, measured above), and a port-backed host
      implementing the same interface over `call` / `result`.
      - **What moved.** The three page workers' bodies are handlers (`mls*WorkerHandler.ts`) that the
        dedicated workers wire and `mlsInlineWorkers.ts` runs in the caller's own scope as a
        `Worker`-shaped object (handled and answered in a microtask - synchronous work on the worker's own thread, so a long handler blocks every port - in order, nothing after
        `terminate()`). `WebMlsService(pageWorkers?)` takes the three factories; omitted, it starts the
        dedicated workers exactly as before, which a test pins. Protocol 3 adds the `mls` op
        (`{member, args}`): `mlsHostCore` answers it `not-owner` unless it holds both locks (a waiting
        worker builds and loads nothing), `no-service`, or runs it through `mlsHostService.ts`, which
        builds the service lazily at the first call (one build for concurrent first calls, a failed
        build retried and accused). `mlsHostPort.ts` is the port-backed `IMlsService`: each async
        member is one `mls` call. A result that does not clone after the member RAN is answered `ran-unanswered` (distinct from `failed`, so a caller never retries a commit or an encrypt that already advanced the ratchet), never silence. A call on a port that got no welcome (refused at hello) is `not-attached`. The stand-ins are linked into the MLS worker's bundle only (`workerStandIns.js` reads the bundle's entry), so a dedicated worker reaching the page still fails `workerScope.test.ts`.
      - **A typed answer keeps its code across the port.** An error class does not cross, so an error that is an ANSWER carries `portCode` (`NotAGroupMemberError`: `not-a-group-member`), the runner answers it as that `refusal` (`typedRefusalOf`), and a page caller matches `isNotAGroupMember` (class or code, never the name or the message). The epoch-gap arm of `setupMessageHandler.ts` is the first user; a new answer a caller acts on adds its code to `ERROR_PORT_CODES`. See [the hand-off gate](offline-and-weak-network.md).
      - **The hand-off hold fails closed, at both ends** (entry
        the hand-off-hold failure, closed).
        A `holdForHandOff` the port rejects (worker gone, tab not open, or the worker's own failure)
        is a hold not taken: until `releaseHandOff`, a hold that succeeds, or `reloadStateFromDisk`,
        the port host rejects every other member without sending, and the worker refuses `hold-failed`
        on its side. Tests drive a rejecting hold over the real core and connection and assert no
        send, decrypt or commit runs before the reload.
      - **Finding: the service cannot yet RUN inside a real worker.** `WebMlsService` reaches
        `stores/auth`, `$app/*` and the Svelte rune stores through `BaseMlsService`,
        `initializeConnection` and `setupMessageHandler`. The worker bundle builds and loads (a
        `workerScope` test proves it) because the service is imported lazily, and `workerStandIns.js`
        swaps the auth store and `openExternal` for stand-ins that throw `MlsHostNoTokenError` loudly;
        the three auth error classes moved to `stores/authErrors.ts` (re-exported from `auth.ts`).
        Running `create()` needs the inbound pipeline and the socket moved (pull request 3) and the
        token handed over the port (pull request 4). Nothing builds the port host or calls the `mls`
        op yet, and `mlsHostStart` is not reachable, so the production bundle is semantically unchanged, proven by reading.
      - **Left to later pull requests:** the typed-error CLASSES do not cross a port (only name and
        message: callers matching `instanceof` need pull request 4); the optional members
        `processIncomingMessagesBatch` and `fetchHistoryBatch` are defined on the port host and
        answered `failed` by a worker without them; the production worker pass honouring
        `worker.plugins` is untested until the chunk is emitted.
      - **GATES BEFORE THE SWITCH goes on - what pull request 2b closed (2026-12-16, each with a test that
        fails without it) and what it did NOT** (found by the deep review of pull request 2, then of 2b):
        1. **`aliasWindowToGlobal` made the page detectors take the page branch.** CLOSED for the worker's
           service graph: one predicate, `inPageDocument()` (`utils/pageScope.ts`, a `window` AND a
           `document`), replaces the bare `typeof window` in `WebMlsService` (`pagehide`/`pageshow`),
           `BaseMlsService`, `initializeConnection`, `tabLeader` and `utils/pageUnload.ts` (its `watch()`
           threw on the first gateway socket close, through `isPageLeaving`). The alias stays (the WASM glue
           needs it); `pageScope.test.ts` scans those files, asserts the rest of `services/` holds only
           `notificationReport` (a listener on the global, harmless), and runs `isPageLeaving` in a worker
           scope. NOT scanned: the other `utils/` files, which are not in the worker's graph today; a file
           that joins it asks the helper.
           A refused state write has its own worker answer now: `endDocumentAfterRefusedRotation` in a
           worker logs at `error` and calls the host's `onWriterEnded` listener, and
           `MlsHostCore.abandonOwnership` leaves `owner` (every tab hears the phase), drains and destroys
           the service and frees both locks, so a latched worker never stays owner losing every ratchet advance.
        2. **`retire()` neither drained in-flight `mls` work nor destroyed the service.** CLOSED for the
           calls and for the service's own writers, and for nothing more. The runner's `close()` refuses every
           new call (the hand-off pair included: a hold must not outlive the ownership, unreachable on web
           today since Tauri never uses the shared worker), drains every member EXCEPT the pure waiters, then
           FENCES the service's pulls and waits for its own pull and scheduler to go idle
           (`BaseMlsService.whenWritesSettled`: a pull a call started keeps decrypting and persisting after the
           call returned, a drain's own end issues the pull it owes, and `destroy()` latches the writes; with
           every pull refused from the fence on, re-reading the pull and the scheduler until neither moves
           ends by construction, and what a refused pull would have listed stays unacknowledged for the
           successor; with no message handler it answers at error and returns instead of hanging;
           `processQueue` refuses on a destroyed client at error, because reaching it means frames were queued after destroy; a pull that LANDS on a destroyed or fenced client drops its page at the pull, before the queue, at debug: the expected end of a sign-out, rows left on the server), then destroys it; `retire()` awaits all of it BEFORE any lock moves. The pure waiters
           (`MLS_HOST_PURE_WAITERS`: `whenInitialDrainSettled`, `whenDistributionEpochSettled`,
           `whenGroupDrained`, `whenGroupFrameApplied`, `whenBulkIngestsClosed`) are NOT drained: only
           `destroy()` releases them, so they are answered `not-owner` at close. `waitForMessageQueueIdle` and
           `waitForGroupQueueIdle` are NOT pure waiters (they start or join a pull and wait for a drain that
           writes): they are drained like any writer. The drain logs the members it waits for and, as each
           settles, who is still running, so a stuck drain is read from the last line. A drain that never ends
           keeps the locks, visibly (`retiring`), never on a clock. A steal during the drain leaves the worker
           `lost`, not `retired`. **NOT closed:** a checkpoint in flight (see the gates below) and a `lost`
           worker's service.
        3. **`holdFailed` was per worker, and the hold guard was read only when a call arrived.** CLOSED: the
           failed-hold state is a `WeakSet` keyed by the tab's port (the core passes it to `run`), ended
           by that tab's own release, and the guard is read again after the service build is awaited.
        4. **Inline crypto and key-package work blocked every port and shared WASM memory.** CLOSED for the
           mint only: an inline worker handles a request on a MACROTASK (`yieldToMainThread`), never a
           microtask, and the key-package handler mints in steps of five (`mintKeyPackagesInSteps`, which
           fails loudly on a client that answers no package), yielding between whole WASM calls;
           `terminate()` sets the flag the mint checks between steps and nothing is saved or posted
           afterwards. **NOT closed:** `save_state` (the checkpoint export) and one `decryptPage` call are
           single WASM calls that cannot be split, so a very large state still holds the thread for that one
           call; the persister moving into the worker (pull request 3) must bound it. The 15 s WASM load
           timeout (`mlsWasmLoader`) is a KNOWN CLOCK DECISION, kept as it is and not part of this proof.
      - **The four gates recorded for pull request 3: CLOSED by pull request 3** (2026-12-17, each with a
        test that fails without it, `mlsHostWorkerSocket.test.ts`; the section below says how).
   2b. **The gesture host** (`mlsGestureHost.ts`, [below](#the-gesture-host-a-step-of-slice-3-between-pull-requests-2-and-3-2026-12-06)):
      every commit-bearing gesture asks one seam which tab runs it; in-page, no behaviour change.
   3. **The socket and the persister move into the worker** (built 2026-12-17, [below](#pull-request-3-the-socket-and-the-persister-in-the-worker-2026-12-17)):
      what the worker does with a socket and a persister it holds, and the gateway signals over the
      ports. What it could NOT do - run the service in a real worker scope - is pinned, with its work
      list, for pull request 4.
   4. **The boot is wired**, with the gate review's three items: "a gesture" is any `pointerdown` or
      `keydown`; an immediate re-attach once the dead worker PROVED progress; an `onConnection` hook.
      **Plus what pull request 3 hands it:** the 23 page modules the service's graph reaches
      ([the work list](#pull-request-3-the-socket-and-the-persister-in-the-worker-2026-12-17), the facts
      handed over, the UI effects reported, the barrel narrowed) so that the service RUNS in a worker
      scope and the pinned load failure of `workerMlsService.test.ts` flips into the gate-7 run; `connect` with a mirrored fence and the
      token; the reconnect owner and the registrations as worker events; the typed-error allowlist (gate
      5); the tab installing `portSignalTransport` at each attach; the flush at "every tab hidden"; and the
      `hello` or call that makes a worker out of the race re-elect (a call from a single tab is the
      event, already handled); and the persister in the worker (open gate: none exists there, so every
      close accuses).
   5. **Only then `SHARED_WORKER_MLS_COMPILED` goes on for DEV**, together with the deletion of the
      leader-tab model on engines that have the worker.

   **What a port cannot carry as it is - the risk pull requests 2 and 3 settle** (pull request 1
   changes none of it):
   - **53 members answer in the same turn** (`sync` in `MLS_HOST_MEMBERS`). Reads a tab must answer
     from a mirrored snapshot: `getEpoch`, `getLocalGroups`, `heldGroupsKnown`, `getDeviceId`,
     `socketFence`, `isWsOpen`, `isDestroyed`, `isDistributionGroup`, `isDistributionBaseSettled`,
     `distributionGroupFor`, `distributionScopes`, `keyGroupWaitsOnKeptFrame`, `isGroupDrained`,
     `groupDrainedNow`, `mailboxListing`. Fire-and-forget notes that become a one-way post:
     `releaseHandOff`, `holdInboundUntilRowsSeeded`, `endRowSeedingHold`, `notifyCommitsApplied`,
     `registerDistributionGroup`, `noteDistributionGroup`, `notifyConversationsRestored`,
     `notifyConversationRowsSeeded`, `notifyConversationAvailable`, `forgetGroup`,
     `noteWelcomeInstalled`, `sendDisconnect`, `pauseSocket`, `sendTyping`, `logKeyPackageCensus`,
     `destroy` - each ordered against the calls around it today by being synchronous, which a post
     keeps only if the port's order is the order the caller relied on.
   - **Members that hand over or return a FUNCTION or an object with methods**, which no structured
     clone carries: the registrations (`onMessage`, `onDisconnect`, `onWelcomeProcessed`,
     `onWelcomeDelivered`, `onBaseRefreshRequest`, `onWelcomeRequest`, `onDeviceRevoked`,
     `onPinResetElsewhere`, `onKeyPackagesLow`, `onHistoryRequest`, `onDistributionFrame`,
     `onDistributionGapVerdict`, `onChannelEvent`, `addBulkIngestObserver`,
     `setDeviceEventConsumer`, `setOwedInvitationReplanner`, `setDistributionGroupInfoTransport`,
     `setDistributionGroupStore`) become worker events; `runUnderMlsLock` and `runUnderGroupHold`
     run a tab's closure under the worker's lock, and `addMembersBulk`, `acquireAddLockAnswer` and
     `addRowBuffer` take callbacks - each needs its work moved into the worker or a lock of its own;
     `leadGroup` and `addRowBuffer` return a release function, `beginBulkIngest` a handle,
     `createDecryptSession` a session, `graineSignatureEngine` and `historySealEngine` engines.
   - **An `AbortSignal`** (`whenGroupDrained`, `whenGroupFrameApplied`) does not cross a port: an
     abort becomes a call of its own.
4. **The unlock moves into the worker** (the decision above).
5. **The deletion**, on the `shared-worker` engines: the promotion reload, the hand-over, the freeze
   release, eligibility, `stateAuthority`'s load fact, the follower boot, `tabCommitDelegation`'s
   executors and the `emit-frame` / `seal-salon-message` handovers. In the same change as slice 3's
   switch-on for production: removing the reload-on-lead-change and the follower boot is one change.

### Pull request 3: the socket and the persister in the worker (2026-12-17)

The service already owns its gateway socket (`WebMlsService`) and its checkpoints (`persistCheckpoint`,
the persister of the inbound pipeline), so "moving them" is not a transplant: it is what a worker that
HOLDS them must do, and what the page's lifecycle did for them from a document. Built here:

- **The close order** (`mlsHostService.ts`, `close(reason)`): refuse every new call, drain the members
  in flight, PAUSE THE GATEWAY SOCKET (the fence stops pulls, not live frames, so a frame arriving
  mid-close would queue behind the wait for ever), FENCE THE SERVICE'S COMMITS (`fenceCommits`, below), wait
  for the service's own pull and drain (`whenWritesSettled`), WAIT FOR THE COMMITS THE SERVICE STARTED ITSELF (`replanOwedInvitations`,
  `settleUnresolvedCommits`, `startCommitBatch` take a lead hold, not an `mls` call, so the member drain
  never saw them: the same barrier the tab model waits on before it gives the lead up,
  `leadHoldsInFlight`, `settleWorkerLeadHolds`), AWAIT THE FINAL CHECKPOINT, then `destroy()`, then forget
  the service's persister (unconditionally: the worker runs one service at a time and no owner is passed). `destroy()` latches the writes, so a checkpoint still owed afterwards would
  resolve `ended` and its state be lost: the flush comes first and the destroy, the phase and both locks
  wait for it (test: a deferred flush keeps `retiring`, both locks held, no destroy). A failed flush is
  accused at error and the close goes on (the disk keeps the last landed checkpoint, the server every
  frame no checkpoint covers). A flush that finds NO persister registered is a typed refusal
  (`MlsHostNoPersisterError`) accused at error, never a logged success; a runner built with no flusher
  says so at error at every close. **Not paused before the member drain** (decided, reversible): no member waits on the socket, so
  pausing early would not hang the drain. The real cost is the other way round: while the socket stays
  open, sustained traffic keeps feeding the scheduler and can PROLONG the drain; a live frame arriving
  during it is processed and settled by `whenWritesSettled`. Left as is because the drain is raced
  with the lock loss, so a long one costs time, never correctness, and the pause that follows it is what
  stops the traffic for the waits that need an end.
- **THE COMMIT FENCE (N1 and N2 of the delta review, closed here).** The barrier on lead holds waits for
  a first zero, and nothing stopped the NEXT commit: `drainOwedInvitationsOnce` re-plans several, so a
  second commit was granted while the final checkpoint was written, `destroy()` latched, and the
  successor loaded a state without that epoch (reproduced). `BaseMlsService.fenceCommits()` refuses
  every NEW commit transaction (`runCommitTransaction`, so each add, remove, replace and leaf refresh,
  batched or not), external join and group creation, with the typed `CommitsFencedError` - NOT
  `FollowerTabCommitError`, whose consumer tells the user to use the main tab. The checkpoints of
  commits already running are NOT refused, so what a started commit owes still lands. The close raises
  it right after the pause and BEFORE the waits, so the count the barrier reads cannot be raised
  again: the wait terminates by construction, like `whenWritesSettled` for pulls (a service with no
  fence is accused at error). The runner fences before EVERY destroy it performs (`destroyNow`), which closes N2: after `lost` a member already
  running used to post its second commit, because the entry read `refusesCommitsHere()`, never true in
  the worker. **It is the runner that fences, NOT `destroy()` itself** (tried first, refused by the suite:
  `BaseMlsService.joinAfterRegistration.test.ts` runs an external join after a `destroy()`, and a tab's
  own destroy must behave as it always did). **With the switch off nothing changes:** the field is
  false for the life of a client nothing fences, and `fenceCommits` has one caller family (the worker's
  runner); the whole frontend suite and the `twoTabCommit` gestures run unchanged, and a test pins that
  a commit after `destroy()` still reaches the commit. A commit batch queued BEFORE the fence needs no reading, it is PROVEN
  clean for `handed-over` (deep review of `7787ec60d5`): from its entry check to the commit-lock
  waiters queue `runCommitTransaction` is synchronous, so a batch past the entry is already queued, and
  the lock grants the next waiter BEFORE the hold of the previous one drops - the lead-hold count never
  reads zero between two queued batches, so the barrier waits through all of them. **An external join
  is the one commit that parks BEFORE the lock with no hold**: it reads the fence again under the lock
  just before `joinByExternalCommit` and again before `submitCommit`, on every attempt (an instance
  built and not yet sent is dropped in memory, never posted), and `settleEach` stops its loop once
  fenced; a join fenced there leaves as `CommitsFencedError`, never as `build_failed`. Tests: `BaseMlsService.commitFence.test.ts` (each
  gesture, an external join, a creation, a commit already running is not cut, `destroy()` alone does not fence; a join parked on its fetch and fenced, handed-over and lost; the
  runner fencing a member that is running when the lock is lost; `settleEach`), and the
  close order `fence, holds, flush, destroy` in `mlsHostWorkerSocket.test.ts`.
  **OPEN GATE, belongs to pull request 4a/4b:** the worker has NO persister today - the persister is
  created by `setupMessageHandler`, which runs where the pipeline runs - so until the pipeline (or an
  equivalent registration) runs in the worker, every final checkpoint is accused at error and none is
  taken. That is correct accusation of a real durability hole, and it must be closed before the
  switch goes on: no switch without a persister in the worker (4a/4b).
  **OPEN GATES BEFORE THE SWITCH GOES ON, from the deep review of `7787ec60d5` (4a/4b; none is closed
  by this pull request, and each names its mechanism):**
  - **B2, `CommitsFencedError` has no consumer by type.** `processBulkAddition` (`groupCreation.ts`) answers
    `'failed'` to it, so `drainOwedInvitationsOnce` DELETES the owed invitations and announces a failure.
    It must mean "waiting": the loop stops, the entry survives for the successor. Recovery
    (`recovery.ts`) must return instead of asking for a Welcome. The tab mapping of the refusal is
    "not-owner". Enumerate every consumer of the three entries, never just the ones that mention it.
  - **N3, a destroyed client must post nothing.** After `lost` then a re-election,
    `persistMlsStructuralCheckpoint` uses the MODULE-GLOBAL persister, so the old client's queued batch
    can be posted with its stage on no disk. Either a destroyed client posts nothing, or the persister
    is bound to its service (the unconditional `forgetWorkerPersister` is the stopgap, not the fix).
  - **`await building` in `closeService` is not raced against the loss.** A build that never settles
    keeps a close past `lost`; race it against `lostSignal` like every other step.
  - **`retired` after `writer-ended` must behave like `lost` when the served build is unreadable**
    (`mlsHostCore.ts`, the null guard of `reelect`): the null guard keeps a `retired` worker out, but a
    writer-ended retirement is not a statement about the served build.
  - **Re-election on `online`**, or a tested 4b contract that says which member act re-elects when the
    only open tab never calls again.
- **Three reasons to close, three closes.** `handed-over` (a waiter of the served build): all of the
  above. `writer-ended` (the service's own write was refused as stale): the same without the flush,
  its writes being latched already. `lost` (the owner lock was STOLEN, so another writer may exist):
  NO drain, NO pause, NO flush, and the built service is destroyed SYNCHRONOUSLY in the very call
  (`close('lost')`), whatever step a close in progress is at - a flag read at the next await would
  leave the old service writing, or its put landing, until then. Every wait of a close is raced against
  the theft; a call parked on the service's build is refused `not-owner` after the build (checked
  again, per generation), and a service whose build resolves after the theft is destroyed on arrival.
- **A worker out of the race re-elects ITSELF at a member's act** (`MlsHostCore.reelect`). `retired`
  (to the served build, or because its writer ended), `lost` and `superseded` used to be terminal while
  the worker kept living for as long as a tab kept it (a `SharedWorker` with clients is never
  re-created, so a tab cannot start a same-build successor). Their causes can end: the thief tab
  closed, the server was rolled back to this build, the stale writer left. So a tab ATTACHING (`hello`)
  or a tab's `mls` CALL on a worker that is not the owner (a single open tab sends no hello: its view
  is kept, so its call is the event; that call is refused `not-owner`, nothing ran) makes the worker
  read the served build FRESH (unreadable decides nothing; a build that is still not served stays out),
  and, once its previous service is destroyed (the runner refuses while a close runs), go back to
  `waiting-for-lock`, queue behind whoever still holds the locks, and build a FRESH service from disk
  when it owns them (`reopen()` starts a new GENERATION: a late `writer-ended` of the old service is
  ignored). Never a timer: a worker that re-queued by itself would loop on a cause that persists; a
  cause that persists costs one attempt per member act. Terminal for good now: nothing.
- **The persister's lifecycle.** `installMlsStatePersisterLifecycle` needs a `document`
  (`visibilitychange`, `pagehide`) and installs nothing in a worker, by design. The worker's counterpart
  of `pagehide` is THE LAST TAB LEAVING, a fact (the lock grant of `watchTab`, never a goodbye): the
  core asks the runner to flush then (`flush('the last tab left')`, best effort, as the page's flush
  is). **It is NOT a durability gate:** a worker killed while a tab still lives (Chrome Android) never
  reaches it, and a worker with no persister accuses it at error; the checkpoints that make state durable
  are the service's own (a send, a commit, `persistNow` after a Welcome) and the final one of a close. **Not built, pull request 4:** the flush at "every attached tab is hidden" (the page's
  `visibilitychange`), which needs a tab-to-worker message the tab triggers send; until then a worker
  Chrome Android kills while every tab is backgrounded has only the checkpoints its writes took.
  `persistCheckpoint`'s other triggers (a send, a commit, `persistNow` after a Welcome) are in the
  service's own paths and move with it.
- **The gateway signals - how every tab hears a worker-owned socket** (the `tabSignalRelay.ts` question,
  decided 2026-12-17). The relay repeats two signals of the LEADER tab's socket (`gateway-open`, a
  CanaQuiz game frame) on the `canari-tab-signals` BroadcastChannel because only the leader holds the
  socket ([canaquiz](modules/canaquiz.md)). In the worker model NO tab holds it, so the answer is a
  transport, not a second mechanism: `tabSignalRelay.ts` now has a seam (`TabSignalTransport`,
  `setTabSignalTransport`), BroadcastChannel by default (the tab model, byte for byte what it was). The
  worker installs a sender that posts a `signal` message (protocol 4, unversioned: a signal is an event
  that means "ask the server again", carries no state, and a tab that attaches later has nothing to catch
  up on) to every attached port (`MlsHostCore.broadcastSignal`); a tab installs
  `portSignalTransport(connection)`, which listens to `MlsHostConnection.onSignal`. `onGatewayOpen` and
  `onGameSignal` do not change. Why not keep the channel: one ordered port per tab, bound to ONE
  account by the worker's name, replaces an origin-wide channel that carries no account stamp; a signal
  and the `update`s that follow it arrive in order; and the channel then carries nothing, so the relay
  is unnecessary in the worker model and deleted with the tab model in pull request 5. A tab that
  publishes in the worker model is accused at warn (`portSignalTransport.send`): it holds no socket.
  **Owed by pull request 4:** the tab installs its transport at attach (and again at each re-attach, the
  connection being a new one). The seam keeps handlers across `setTabSignalTransport`, detaches the
  previous transport (a signal is never delivered twice) and, at each install, tells a screen ALREADY
  mounted once, locally, that a `gateway-open` may have been missed (the worker's open can come between
  the mount and the welcome); a screen mounted later refetches at its own mount and is not told.
- **A tab attaching to a worker whose socket opened long before** hears no `gateway-open` of that open; its
  screens refetch at their own mount, as a follower tab's do today.

**The gates recorded for pull request 3, and the seven of the entry, one by one** (each re-checked
against the code on 2026-12-17):

| Gate | State | Test or reason |
| --- | --- | --- |
| `close()` FLUSHES a final checkpoint, then destroys (2b, recorded for 3) | CLOSED here, the persister's EXISTENCE is an open gate (4a/4b) | `drains the calls, pauses the socket, settles the writers, flushes the final checkpoint, THEN destroys`; `AWAITS the final checkpoint` (a deferred flush holds `retiring` and both locks); `waits for the commits the service started itself`; `fences the service commits BEFORE it waits for them` (N1: the barrier alone waited for a first zero, the next commit of a loop was granted while the final checkpoint was written); `BaseMlsService.commitFence.test.ts` (a fenced client grants no new commit, a running one is not cut, `destroy()` alone does NOT fence); `close(lost) fences the commits, then destroys, in the same turn` (N2); a flush with no persister is accused (`mlsHostCheckpoint.test.ts`); the persister is forgotten at the destroy; no persister exists in the worker until the pipeline does |
| No commit is granted once the close began (N1, N2, B1 of the delta reviews) | CLOSED for what the fence reaches: the entry of a commit transaction, of an external join (re-read under the lock and before the submit), of a creation, and `settleEach`; the CONSUMERS of the refusal are OPEN gates below | `fenceCommits()` before the waits, and before every destroy the runner performs; typed `CommitsFencedError`; mutation-checked. Nothing changes with the switch off: see the fence paragraph above |
| A `lost` worker closes or destroys its service (2b) | CLOSED here | `destroys it at once...`; `cuts short a retirement...`; `close(lost) destroys the built service SYNCHRONOUSLY` (runner level, mutation-checked); `while the final checkpoint is still being written`; `while the service writers are settling`; `a call parked on the build when the lock is stolen is refused` |
| A self-abandoned worker has no successor (2b) | CLOSED here, generalised to `lost` and `superseded` | `ONE open tab: its next mls call is the event...`; `a new tab's hello re-elects too`; `a retirement to a build the server still serves stays terminal; once the server serves THIS build again it re-elects`; `a lost worker re-elects once the thief is gone, behind it while it stays`; `a stale service's late writer-ended signal is ignored (generation)` |
| PAUSE THE SOCKET before `whenWritesSettled` (2b) | CLOSED here | the order test above (`pause` before `writers`); mutation: removing the pause fails it |
| 1. `retire()` drains or destroys the service before releasing the locks | closed in 2b | `keeps the locks while a member runs, then destroys the service and releases them` (`mlsHostMlsOp.test.ts`) |
| 2. `runMlsCall` re-checks the owner after the service build | CLOSED here | the runner reads closed, stolen and generation again after `await building`: `a call parked on the service build when the close starts is refused not-owner and never runs on the service`; `a call parked on the build when the lock is stolen is refused`; a call arriving after `close()` is refused `not-owner` (`refuses a call that arrives while it drains`) |
| 3. a `service.run` that rejects answers `failed` | CLOSED here (core) | the runner already answered `failed`; the CORE did not catch a runner that rejects (an unhandled rejection and a tab waiting for ever): `a service runner that rejects still answers the call` |
| 4. a `DataCloneError` at `postMessage` leaves nothing pending | CLOSED here | `MlsHostConnection.call` left the pending entry (a tab showing "busy" for ever): `an unclonable argument leaves nothing pending`; mutation fails it |
| 5. `errorName` re-raised as typed classes from one allowlist | LEFT TO PULL REQUEST 4 | the allowlist must be derived from the CONSUMERS of the port host (every `instanceof` on a member's error), and those consumers exist only once the boot routes callers through it; an allowlist written now would list the classes the service throws, not the ones a caller matches, which is the audit the rule forbids |
| 6. the worker stand-ins apply to worker BUILDS only; under `vite dev` the worker loads the real `stores/auth` | LEFT TO PULL REQUEST 5 | `worker.plugins` (`vite.config.js`) is the only place the swap is linked, so a dev-server worker would load the page's auth. The switch is a compile-time constant, OFF, and the dev estate runs the production build, so no dev-server worker is requested until pull request 5 flips it; the check then is "request the worker module from a dev server and read its auth import" |
| 7. `WebMlsService` runs in a real worker scope | PARTLY: a KNOWN GAP, pinned | the PERSISTER runs in a real thread (`workerMlsService.test.ts`). The SERVICE does not: its graph reaches 23 page modules (below) and dies at load with `rune_outside_svelte`. Pinned as an inventory plus a test that the load fails with `rune_outside_svelte` and for no other reason; it fails the day the graph is clean, and the skipped gate-7 run takes its place |

**What pull request 3 found, and why the service does not run in a worker yet.** `workerScope.test.ts`
proves the worker ENTRY loads; the service is imported lazily, so its graph was never evaluated. Evaluated
in a worker thread (`workers/fixtures/mlsServiceInWorker.fixture.ts`) it reaches 23 page modules that a
worker pass cannot run - Svelte rune stores (`*.svelte.ts`, which the worker pass does not compile) and
three orchestration modules - by two roads: (1) `WebMlsService` and `BaseMlsService` import the
`$lib/mls-client` BARREL, which also exports the page's pipeline (`setupMessageHandler`,
`initializeConnection`, `tabLeader`) and so drags the whole UI-coupled inbound pipeline, with its stores
(`pinStore`, `pollStore`, `reactionStore`, `typingStore`, `notificationPreferences`, `outboxActivity`,
`uploadProgress`, `salonTailLedger`, `controlRefusals`, `newPersonAsk`...), into the service's graph; (2) the
service itself reaches `toast.svelte` (`showToast`), `connectivity.svelte` (`isOffline`,
`notifyServerUnreachable`), `noHolder.svelte`, and through `displayName` and `history` the user, pin and
nickname stores and `apiFetch`'s `tokenIdentity`. The list is `EXPECTED_REACH` in
`workers/workerMlsService.test.ts`, READ OFF the bundle's module graph, so a store joining the service's
graph fails that file. **This is pull request 4's first work list, and it is a design question, not
plumbing:** each reach is either a FACT the tab hands the worker over the port (the user id and device
key, connectivity, the token), a UI EFFECT the worker reports to a tab as an event (a toast, a pin,
a poll or a reaction applied to a conversation), or a module the service should not import at all (the
barrel: narrowing `WebMlsService`'s and `BaseMlsService`'s imports to the files they use removes the
pipeline from the graph, but ten test files mock the barrel, so that is its own change). Compiling
the runes into the worker pass would make the graph LOAD and give every store a worker-local, EMPTY value
(`userState` reads `localStorage`, which the worker lacks), a silent wrong answer: refused here.

**What `connect` still needs (kept `not-crossable`, pull request 4).** `connect(token, fence)` takes the
socket FENCE the caller read BEFORE its token fetch, which is how a pause that lands during the fetch
leaves no socket open; a tab cannot read the worker's fence in the same turn, so it is a snapshot field
the tab mirrors (an update, like the phase), with the token hand-over. The reconnect loop (`scheduleReconnect`,
`openGatewayConnection`'s retries, the scope's `online` event, the tab's visibility) is a set of
registrations (`onDisconnect`, ...) that become worker events, with the callbacks list above. The pipeline's
UI effects need the same event channel. None of that has a caller before the boot, so it moves with it.

### The gesture host, a step of slice 3 between pull requests 2 and 3 (2026-12-06)

`IMlsService` forwards the service's methods (pull requests 1 and 2), but a commit-bearing GESTURE
(a send, an invite, a rename, a pin change, a Graine seal) never called the service on its own: it
first asked which tab runs it, reading `refusesCommitsHere()` or the tab role, and handed it to the
leader over `delegateCommitToLeader` otherwise. That decision lived in about thirty call sites. The
worker has no such tab, so the decision needs ONE seam before the boot (pull request 4) is wired,
or the boot would edit every site. **The web behaves exactly as before: the host is in-page.**

**`mls-client/mlsGestureHost.ts`** - `runsHere()` (may this document write: `!refusesCommitsHere()`),
`handsOver()` (is a gesture routed to the owner: this tab follows - a leader promoted in place still
runs it, and the service refuses it, typed) and `handOver(op)` (the delegation, answered by value).
33 sites that read `refusesCommitsHere()`, called `delegateCommitToLeader` or routed a gesture on
`getTabLeadership() === 'follower'` ask the host instead, and `mlsGestureHost.test.ts` fails any new
one. The service's own write guards stay, allow-listed: they move with the service. Every OTHER read
of the tab's role (57, in 20 files: the three accessors `getTabLeadership`, `getIsTabLeader`,
`whenTabLeadershipDecided` and the session's `isTabLeader`, however the answer is compared or bound:
read gates, the outbox, repair, calls, tab-to-tab message sync, the connection and watchdogs) is
pinned by an exact inventory in that test, each file classified (none hands a commit over;
two refuse a commit off the leader without a hand-over, `commitRemoval.ts` and `departureCommitter.ts`, and are PR 4's first look). It is pull request 4's work list, since
a tab that runs no election would otherwise read as a leader. So is `promotedSinceLoad()`, which still guards hand-overs
(`frameFromAnyTab`, `channelSeal`, `outbox`, `repair`): pull request 4 gives it a meaning under the
worker host, or pull request 5 deletes it with the promotion it describes. **About fifteen gestures check only `runsHere()` and have no `handOver` branch** (the key-package
top-up in `keyPackageTopUp.ts`, the outbox flush gate and the take writes in `outbox.ts`, the
background service's `ownsMlsState`, the history-range ask, `groupActions.ts`, `recovery.ts`, the
seal and repair runs): under a worker host, where `runsHere()` is false in every tab, they would
go dead in every tab. Giving each a hand-over (or the worker's own run) is pull request 4's work,
so "no gesture changes when the worker installs" is NOT claimed. Pull request 4 then
installs a worker gesture host (`runsHere()` false in every tab, `handOver` a call over the port).

**Proved, 2026-12-12 (the draft's resumption).** Two tests carry the claim "every commit-bearing
gesture goes through the one host and two tabs never both commit one group". (1) In
`mlsGestureHost.test.ts`: every `kind` of the `DelegatedCommitOp` union (the creations, `invite`,
`remove` - which is also the leave and the removal sweep -, `emit-frame` for a send, a rename and a pin
change, the Graine key-group entries and seals, the missing-seed ask) is read out of
`tabCommitDelegation.ts` and must have a caller that hands it over through `mlsGestureHost().handOver`
(or `enterKeyGroupOnGesture`, which does); a gesture calling `delegateCommitToLeader` directly fails
both that and the offender scan. (2) `BaseMlsService.twoTabCommit.test.ts`: the central guard is
`runCommitTransaction` (`refreshOwnLeaf` also refuses at its own entry, and `externalJoin` ONLY there, at
`BaseMlsService.ts` `externalJoin`: it does not pass through `runCommitTransaction`); each service
method that stages a commit (`addMember`, `replaceMember`, `addMembersBulk`, `removeMember`,
`removeMemberDevice`, `removeDepartedMembers`, `refreshOwnLeaf`, the external join) is refused,
typed, in a follower and in a leader promoted in place, and with two tabs of one account on one group
the leader reaches the commit once and the follower zero times. The guard is read when a commit asks for the lock, so a lead lost
afterwards is a third case, also tested: the checkpoint every commit awaits before its first request is
refused as a follower's (`checkpointBody`), the stage is cleared as unsaved
(`CommitStageNotSavedError`) and no request leaves, whether the lead goes before the lock is granted or
during the stage (mutation: removing that refusal fails both). Mutation: removing the guard of
`runCommitTransaction` fails 19 of the 23 tests (the leaf refresh survives only through its own entry
guard); routing one gesture around the host fails two. A rename and a leave have no commit method of
their own (the rename is a frame, the leave is a removal), so they are covered by the `emit-frame` and
`remove` kinds.

## Readings owed

On dev, once slice 3's switch is on for dev:

- two and three tabs in Chrome, Firefox and Safari (macOS, and iOS 16+): one worker
  (`chrome://inspect/#workers`, `about:debugging`), zero promotion reloads across closing the first
  tab, and the reload count of a deploy window (one per open tab, no more);
- message latency in a HIDDEN tab, and in a tab whose sibling is frozen (`chrome://discards`): the
  worker keeps running while one client is visible;
- Chrome Android 148+: the worker killed in the background is re-created on the next gesture with
  no message lost, and a tab whose worker was killed before its welcome reattaches when it comes
  back to the foreground (`visibilitychange`), and a tab's death watch is granted by that kill (not only by `self.close()`);
- the unlock (slice 4): a page kept in the back-forward cache, and a discarded tab, are they still
  clients of the worker? If they are, the key outlives the last VISIBLE tab, and "closing every tab
  relocks" needs that answer before the unlock ships.
