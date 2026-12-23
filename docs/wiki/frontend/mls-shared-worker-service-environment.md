# The browser-wide MLS worker: pull request 4a, the service runs in a worker scope

Part of [mls-shared-worker](mls-shared-worker.md#the-slices) (the design, the owner decisions and the other slices live there). Built 2026-12-23, behind the switch that stays OFF (`SHARED_WORKER_MLS_COMPILED = false`): nothing here changes what the page runs, and the leader-tab path is proved unchanged below.

## What 4a closes: gate 7

`WebMlsService` now LOADS, BUILDS, connects, pauses its socket and is destroyed in a worker scope (no `window`, `document` or `localStorage`): `workers/workerMlsService.test.ts` runs the real class in a `worker_threads` thread, bundled the way the worker bundles it. Pull request 3 had pinned the failure (`rune_outside_svelte`, 23 page modules); that test is now the gate-7 run, and its inventory reads the bundle's module graph so a page module joining the service's graph fails it by name. The one module the graph still reaches is `mls-client/tabLeader.ts`, on purpose: plain TypeScript, the election's reader, which answers `undecided` in a worker (the worker's own locks are its election).

## How each reach was cut

| Reach | What the service needed | The cut |
| --- | --- | --- |
| The `$lib/mls-client` barrel (the page's pipeline, with 14 stores behind it) | types, errors, WASM loader, the delivery client | `BaseMlsService` and `WebMlsService` import the files they use. The barrel stays for page callers |
| `toast.svelte`, `connectivity.svelte`, `groupTreeMembers` (and, through it, `displayName`, `user`, `pinStore`, the nickname store, `blocks`, `localCopyStore`, `adminQueueCounts`) | say something to the member, read and feed reachability, refresh a group's drawn label | **the service environment** (`mls-client/mlsServiceEnvironment.ts`): three things the service ASKS, not modules it imports (below) |
| `connectivity.svelte` through `trackedFetch` (the delivery API's HTTP) | count each request | `trackedFetchCore.ts` is `trackedFetch` parameterised by WHO COUNTS (`createTrackedFetch(source)`); `trackedFetch.ts` binds the page's store (every other caller unchanged); `MlsDeliveryApi` counts with the environment |
| `noHolder.svelte` | the pure parsers of the server's no-holder answer | `utils/chat/noHolderFacts.ts` (re-exported by `noHolder.svelte.ts`) |
| `history.ts` (the whole replay: `displayName`, the pin store, the system events) | the seen-ciphertext ledger (`noteFrameConsumed`, the checkpoint staging...) | `utils/chat/historySeenLedger.ts` holds the ledger and its in-memory sets; `history.ts` imports the internals back and re-exports the public gestures, so the replay shares ONE set as before |

## The service environment

`MlsServiceEnvironment` has three members: `showToast`, `connectivity` (`isOffline`, `trackRequest`, `notifyServerReachable`, `notifyServerUnreachable`) and `groupTreeChanged`.

- **The page** installs `pageServiceEnvironment` (the real stores) in `createMlsService`, the one place a service is built, before the service exists: the page's behaviour is what it was (`mlsService.host.test.ts`).
- **The worker** installs `createWorkerServiceEnvironment` (`mlsHost/workerServiceEnvironment.ts`) at its first connect. A toast, a reachability change and a group label refresh become ONE `effect` message each (protocol 5, `MlsHostEffect`, `MlsHostCore.broadcastEffect`, `MlsHostConnection.onEffect`), unversioned and carrying no state, like a signal; a toast's action is its LABEL (a function never crosses a port). Reachability is the worker's OWN fact, kept from the outcomes of the requests it sends (a transport failure marks the server unreachable, an answer marks it back; a deadline, a cancellation and an HTTP status say nothing) and reported on each CHANGE, never per request. The page's latency floor and "slow" hint stay the tabs' own.
- **Never a fallback:** a service that asks before any environment was installed is a defect, answered neutrally and accused at error ONCE per member (`[MLS-ENV] ERROR`), so it is found by its first line.

Tests: `mlsServiceEnvironment.test.ts` (installed answer, unbound accusation once per member), `workerServiceEnvironment.test.ts` (each effect, change-only reachability, what is NOT evidence), `mlsHostWorkerSocket.test.ts` (an effect reaches every attached tab over the real core and connection, unversioned, one throwing listener never starves the next), `trackedFetchCore.test.ts` (the given tracker counts, read at each request), `mlsService.host.test.ts` (`createMlsService` installs the page's answers), `workerMlsService.test.ts` (the gate-7 run).

## The leader-tab path is unchanged

The page installs the environment that forwards to the stores the service used to import; the moved code is moved, not rewritten (the ledger, the parsers, `trackedFetch`); the whole frontend suite ran green with only the mock paths of five tests retargeted to where the moved functions now live.

## What 4b still owes (and what 4a did not touch)

- **The tabs APPLY the effects**: `MlsHostConnection.onEffect` has no consumer yet. 4b installs one at each attach that shows the toast (an action label `reload` becomes the page's reload), feeds the page's `connectivity` store a reachability change, and calls `noteGroupTreeChanged`.
- **The worker's history, display names and pins.** `history.ts` (the replay), `displayName`, the pin and nickname stores are page-side and stay so: the worker holds the seen-ciphertext ledger only. Whether the replay (`fetchHistoryBatch`, `processIncomingMessagesBatch`) runs in the worker or stays a tab's job is 4b's design question: running it there needs the user directory, the pin and nickname application and `apiFetch` handed over or reported, which 4a deliberately did not decide.
- **Boot and connect**: wiring `mlsHostStart`, `connect` with a mirrored fence and the token, the reconnect owner and the registrations as worker events, the typed-error allowlist (gate 5), the tab installing `portSignalTransport` at each attach, the flush at "every tab hidden", and the persister in the worker (none exists there until the pipeline does: every final checkpoint accuses at error, so no switch without it).
- **Gates 5 and 6 stay open** ([entry](../backlog.d/mls-state-ownership-native-checkpoint-and-resume.md)); the three tab-role readers `stateAuthority`/`tabLeader` answer for a worker as in pull request 2b.
