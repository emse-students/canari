# The browser-wide MLS worker: pull request 3, the persister, the gateway signals and the gates

Second half of [the socket and the persister](mls-shared-worker-socket-and-persister.md), split to stay under the page budget; the design is in [mls-shared-worker](mls-shared-worker.md#the-slices).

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

## The gates recorded for pull request 3, and the seven of the entry, one by one

Each re-checked against the code on 2026-12-17.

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
| 7. `WebMlsService` runs in a real worker scope | CLOSED by pull request 4a (2026-12-23) | the PERSISTER and the SERVICE both run in a real thread (`workerMlsService.test.ts`): the service builds, connects, pauses its socket and is destroyed with no window, document or localStorage, and the graph inventory reads one module (`tabLeader`, not a store). How: [4a](mls-shared-worker-service-environment.md) |

**What pull request 3 found, and why the service did not run in a worker (CLOSED by [4a](mls-shared-worker-service-environment.md), 2026-12-23).** `workerScope.test.ts`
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

