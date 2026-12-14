# MLS WASM client

**Source**: `frontend/mls-core/` (shared Rust logic), `frontend/mls-wasm/` (WASM bindings), `frontend/src/lib/mls-client/` (TypeScript wrapper layer)

## Overview

The MLS WASM client is the cryptographic core of Canari. It is a Rust library (OpenMLS) compiled to WebAssembly via `wasm-bindgen` and `wasm-pack`. All MLS group operations - key generation, message encryption/decryption, commit processing, group membership changes - execute inside the WASM sandbox. The server never touches plaintext or private keys.

In the Tauri desktop app the same Rust code runs natively (not WASM); the TypeScript side calls it via `invoke()` commands instead of WASM bindings.

## Package structure

```
frontend/mls-core/          # Shared Rust crate (no WASM-specific code)
├── src/
│   ├── lib.rs              # Core MLS operations
│   └── ...

frontend/mls-wasm/          # wasm-bindgen bindings
├── src/
│   └── lib.rs              # #[wasm_bindgen] exports
└── Cargo.toml

frontend/src/lib/mls-client/   # TypeScript wrapper layer
├── ARCHITECTURE.md
├── IMlsService.ts          # Interface (Web + Tauri)
├── incomingDelivery.ts     # Incoming message dispatch
├── IMlsService.ts          # The interface both platforms implement
├── mlsPlatform.ts          # Which platform is live, resolved once
├── initializeConnection.ts # syncAfterConnect(), single-pass reconnect
├── keyPackages.ts          # mintKeyPackages(): the fallback (last-resort) vs the pool
├── messagePipeline/        # handleWelcome, handleKnownGroup, handleUnknownGroup
│
│   # Inbound - receiving, decrypting, and not losing a frame
├── incomingDelivery.ts     # The inbound entry point
├── frameDelivery.ts        # One frame's journey from the socket to the store
├── inboundFrameLedger.ts   # What has been seen, so a replay is not a duplicate
├── mlsBulkIngest.ts        # Ingest depth; disk writes deferred while it is open
├── mlsBatchDecrypt.ts      # Decrypting a page of history in one crossing
├── mlsDecryptSession.ts    # A decrypt session and its lifetime
├── mlsDecryptError.ts      # Decrypt failures classified AT THE THROW, as types
├── ackRetry.ts             # ACK retries
├── mlsQueueAckPolicy.ts    # ACK exactly once, at-least-once delivery
│
│   # Outbound - and the ratchet it moves
├── sendRatchetLedger.ts    # Generations emitted vs persisted; what the burn reads at load
│
│   # Workers - crypto off the main thread
├── mlsCryptoWorkerSession.ts  # The crypto worker session
├── mlsEncryptWorkerSession.ts # Encryption off-thread
├── mlsWorkerProtocol.ts       # The message contract with the workers
│
│   # State at rest
├── mlsStatePersister.ts         # Save/load MLS state (IndexedDB / filesystem)
├── mlsStatePersisterLifecycle.ts# When a persist is armed and when it flushes
├── mlsStatePersisterRegistry.ts # Who is persisting for whom
│
│   # Transport, scheduling, tabs
├── mlsDeliveryApi.ts       # High-level API calls (groups, messages, invitations)
├── mlsDeliveryHttp.ts      # Low-level fetch helpers (keepalive POST, URL utils)
├── mlsPerGroupScheduler.ts # Round-robin drain under the ONE MLS mutex, lent by a commit across its request
├── tabLeader.ts            # BroadcastChannel-based single-tab leader election
├── tabMessageSync.ts       # Keeping other tabs' stores in step
│
├── mlsRecoveryMetrics.ts   # Recovery attempt counters + alerting
├── catchupBenchmark.ts     # Measuring catch-up rather than guessing at it
├── mlsWasmLoader.ts        # WASM init + lazy load
├── historyTypes.ts         # History exchange types
└── mlsTypes.ts             # Shared TypeScript types
```

`ARCHITECTURE.md` sits in that directory, next to the code it describes, and is the boundary
document for the package.

## Package boundaries (from ARCHITECTURE.md)

### Preventive (normal online operation)

Measures that avoid entering bad MLS states:

- Single MLS tab leader + `BroadcastChannel` coordination (`tabLeader.ts`).
- Distributed add-lock (`acquireAddLock` / `releaseAddLock` on `IMlsService`).
- One staged commit transaction (`runCommitTransaction`): stage -> validate epoch server-side (`POST /api/mls/commit`) -> merge on accept / roll back on reject.
- Shared delivery HTTP helpers (`mlsDeliveryHttp.ts`): URLs, keepalive POST, response assertion.
- Correct Welcome-before-commit ordering (handled in the message pipeline).

### Resilience (partitions, crashes, multi-device)

Measures that restore correctness after failures:

- Redis delivery queue + ACK policy (`mlsQueueAckPolicy.ts`).
- Reconnect drain, `forgetGroup` / reinvite, phantom-group handling (message pipeline).
- Push wake (platform notification services).

## WASM exported API (`WasmMlsClient`)

The primary TypeScript interface to the WASM module, used by `WebMlsService`:

```typescript
class WasmMlsClient {
  static async new(userId: string, deviceId: string, savedState: string | null, deviceKeyB64: string, stateWasExpected: boolean): Promise<WasmMlsClient>

  // Key packages
  generateKeyPackage(deviceKeyB64: string): Promise<KeyPackageBundle>
  generateKeyPackages(deviceKeyB64: string, count: number): Promise<KeyPackageBundle[]>

  // Groups
  createGroup(groupId: string): Promise<void>
  addMembersBulk(groupId: string, keyPackages: Uint8Array[]): Promise<CommitBundle>
  processWelcome(welcomeBytes: Uint8Array, ratchetTree: Uint8Array | null): Promise<string>

  // Messaging
  sendMessage(groupId: string, plaintext: Uint8Array): Promise<Uint8Array>
  processIncomingMessage(groupId: string, ciphertext: Uint8Array): Promise<Uint8Array>
  processCommit(groupId: string, commitBytes: Uint8Array): Promise<void>

  // State
  saveState(deviceKeyB64: string): Promise<string>
  forgetGroup(groupId: string): Promise<void>
  getLocalGroups(): Promise<string[]>
}
```

### The type boundary, and the one place it is load-bearing

`loadAndInitWasm` returns `Promise<any>`, and `WebMlsService` holds the client as `any`. So at
every call site the generated typings are inert: nothing checks an argument against
`mls_wasm.d.ts`. Where a helper takes the client as a narrow structural interface, that interface
becomes the ONLY description of the contract the type system holds - and if it was written by hand,
it can be wrong for as long as nobody reads the binding.

It was. `KeyPackageMinter` declared `existing_last_resort_key_package(nowSecs: number)` while the
binding takes a `bigint`: wasm-bindgen marshals Rust's `u64` through `BigInt.asUintN`, and
`ToBigInt` throws a `TypeError` on any Number. Every web key-package publication threw from #458
until 2026-09-11 - the worker and the main-thread path it falls back to alike, because both mint in
`mintKeyPackages` - so no web client published a key package at all, and the two paths that need
one both stopped there: a peer had none to claim, and the device's own `welcome_request` was
deferred to a next connection that failed identically.

**Any such interface is `Pick`ed from the generated client**, so a signature moving is a compile
error rather than a runtime `TypeError`:

```typescript
type WasmClient = import('$lib/wasm/mls_wasm.js').WasmMlsClient;
export type KeyPackageMinter = Pick<WasmClient, 'generate_key_packages' | ...>;
```

The inline `import(...)` is a type position, erased before Vite resolves anything, so it pulls
nothing into a bundle. And the mock in
the helper's unit test carries the same parameter types for the same reason: the previous one
accepted a Number and its assertion (`Number.isInteger` on the clock) demanded exactly the type the
binding refuses.

### `stateWasExpected`, and why the constructor cannot work it out

The constructor is handed a device key and, sometimes, an encrypted state. **A key with no state
beside it has two completely different meanings and one shape.** On a device enrolling for the first
time it is ordinary - there has never been a state to load. On a device that has booted before it
means a snapshot went missing, which is worth waking someone for.

`lib.rs` used to warn on both, because from inside the constructor they are indistinguishable. The
result was a warning that fired on every fresh client, which the cross-client harness had to forgive
per row in `FRESH_CLIENT_NARRATION` - a line nobody could act on, and one whose reader learns to skip
it. That is the standing rule about never learning by failing what a fact could have told you,
pointed at a log line rather than a request.

**The fact was already computed one layer up.** `BaseMlsService.resolveDeviceId` either finds this
device's id or mints one, and that IS the question:

| Where the device id came from | `stateWasExpected` | Why |
| --- | --- | --- |
| `localStorage` | `true` | This device has booted before; a snapshot should be here. |
| Native restore (Tauri) | `true` | The id belongs to a device that already enrolled and whose WebView stores were evicted. A state missing there was lost. |
| Freshly minted | `false` | A first enrolment. There is nothing to have lost. |
| After `rotateDeviceIdentity` | `false` | A new identity is a new device, and the load that follows deliberately passes no state. |

A factory wipe (`wipeDeviceToFactory`) clears the native app data as well as `localStorage`, so it
lands on the minted row rather than the native-restore one - a wiped device re-enrols silently, which
is what it should do.

The flag is **required** at `loadAndInitWasm`, not optional with a default. Every off-thread path
that builds its own client - `mlsKeyPackage.worker`, `mlsCrypto.worker` - therefore has to state
which case it is in, and `MlsKeyPackageRequest` carries it across the worker boundary rather than
guessing from whether a snapshot was attached: the worker is sent a snapshot only when the live
client has one, so absence there proves nothing.

**If `device_key_b64 provided but no encrypted state` ever appears again, it is a finding.** It now
means a device whose id pre-existed the boot came up without its state.

## IMlsService interface

Both `WebMlsService` (WASM) and `TauriMlsService` (native) implement `IMlsService`:

```typescript
interface IMlsService {
  init(userId: string, deviceId: string, deviceKeyB64: string, savedState?: string): Promise<void>
  generateKeyPackage(deviceKeyB64: string): Promise<KeyPackageBundle>
  createGroup(groupId: string): Promise<void>
  addMembersBulk(groupId: string, devices: DeviceInfo[]): Promise<CommitBundle>
  sendMessage(groupId: string, appMessageBytes: Uint8Array): Promise<Uint8Array>
  processIncomingMessage(groupId: string, bytes: Uint8Array): Promise<Uint8Array>
  processWelcome(bytes: Uint8Array, ratchetTree: Uint8Array | null): Promise<string>
  processCommit(groupId: string, commitBytes: Uint8Array): Promise<void>
  forgetGroup(groupId: string): Promise<void>
  getLocalGroups(): Promise<string[]>
  saveState(deviceKeyB64: string): Promise<string>
  acquireAddLock(groupId: string): Promise<boolean>
  releaseAddLock(groupId: string): Promise<void>
}
```

## When the binary starts downloading (web)

Two starts, one download. `wasmPreload.ts` writes an inline head script (substituted for a marker in
`app.html` by `hooks.server.ts`, which knows the content-hashed URL through `?url`) that appends a
`<link rel=preload as=fetch crossorigin=anonymous fetchpriority=low>` as soon as `localStorage` holds a
`mls_device_id_*` key - from the first bytes of the document, beside the JavaScript. Later
`prefetchMlsWasmAtBoot` (in the bundle, `hooks.client.ts`) and then `loadMlsWasmModule` run their own
`fetch(url, { credentials: 'same-origin' })`, which the browser answers from the preload in flight: the
`as=fetch` + anonymous-CORS pair is what makes the request identical, and a test pins it
(`hooks.server.test.ts`). One predicate, one prefix constant (`MLS_DEVICE_ID_PREFIX`), so an anonymous
visitor never pays for the engine. Tauri is excluded (the frontend is embedded). Measurement and the
reason `low`: [offline-and-weak-network](offline-and-weak-network.md#10-package-status-2026-10-09).

## State persistence

WASM state is serialized by `saveState(deviceKeyB64)` as an encrypted blob using ChaCha20-Poly1305 directly with `deviceKeyB64` (no Argon2id derivation). A framed v2 format sealed by WebCrypto AES-GCM is built and READ (opened by WebCrypto in `loadAndInitWasm`, by `mls-core` elsewhere) but not yet written - [mls-protocol](../protocols/mls-protocol.md#v2---the-browser-seals-with-webcrypto-every-platform-reads-it-2026-10-12). Storage backend:

| Platform | Storage |
|---|---|
| Browser | `IndexedDB` (key: `mls_state_{deviceId}`) |
| Tauri | Filesystem (`mls.bin`, format: `[nonce 12 || ciphertext]`) |

The persister (`mlsStatePersister.ts`) debounces writes and flushes immediately on `visibilitychange` (page hide) and on commit completion.

## Message queue

All WASM calls are serialized through a single message queue to prevent concurrent state access:

```
WebSocket frame / fetchPendingMessages
        |
  enqueueMessage()
        |
   messageQueue[]
        |
   processQueue()  <- one message at a time
        |
  messageCallback()
        |
  messagePipeline handlers
```

**Welcome priority**: Welcome messages are shifted to the front of the queue. Messages for groups with a pending Welcome are buffered until the Welcome completes.

## Tab leadership

`tabLeader.ts` elects a single leader tab with a Web Lock (`canari-tab-leader`), and falls back to
a `localStorage` heartbeat only where `navigator.locks` is missing (WebKitGTK):
- Only the leader opens the WebSocket and runs `discoverMissingGroups`.
- Followers skip `initializeConnection()` entirely, and hand their sends and commits to the leader
  ([chat](modules/chat.md#a-follower-tabs-commits-are-run-by-the-leader-2026-11-08)).
- The lead goes to a tab that can serve it. It transfers when the leader closes. A hidden leader
  hands it to a visible tab that needs it, and a frozen one releases it
  ([chat](modules/chat.md#the-lead-goes-to-a-tab-that-can-serve-a-hidden-leader-hands-it-over-2026-11-10)).
  A leader whose own session ended (the keypad, a sign-out, an expired session) releases it, and
  rejoins the election at its next login
  ([chat](modules/chat.md#a-leader-whose-own-session-ended-gives-the-lead-up-2026-11-24)).
- **Planned for `1.9.0`:** one browser-wide worker holds the MLS state instead of a leader tab
  ([design](../backlog.d/mls-state-ownership-native-checkpoint-and-resume.md#p2---a-browser-wide-worker-holds-the-mls-state-instead-of-a-leader-tab)).

## Building

`frontend/src/lib/wasm/` is a **build artefact and is not in git** (2026-08-18). It is produced from
`frontend/mls-wasm/`, which is bindings over `frontend/mls-core/`.

```bash
cd frontend
bun run wasm:build   # wasm-pack build mls-wasm --target web --out-dir ../src/lib/wasm
bun run generate     # the same, plus the protobuf bindings
make install         # a fresh clone: dependencies, svelte-kit sync, then generate
```

`make build-frontend` calls `generate` before `vite build`, so a full build never needs the step by
hand. After a change to `frontend/mls-core/` or `frontend/mls-wasm/`, run `bun run wasm:build` before
testing the frontend - `svelte-check` and Vitest both import the generated bindings.

### One emit, because a `?worker` import is a second rollup pass

Vite builds every `?worker` entry in its own bundling pass, and SvelteKit gives that pass its own
asset directory: `_app/immutable/workers/assets/[name]-[hash][extname]`, where the app bundle uses
`_app/immutable/assets/[name].[hash][extname]`. Three workers import `mlsWasmLoader`
(`mlsCrypto`, `mlsEncrypt`, `mlsKeyPackage`), so `mls_wasm_bg.wasm` was written **twice**, under two
URLs - and two URLs are two cache entries the browser cannot share.

Measured on Firefox against production, 2026-09-15: `assets/mls_wasm_bg.ZX5A_PDr.wasm` in
**7 664 ms** and `workers/assets/mls_wasm_bg-ZX5A_PDr.wasm` in **8 782 ms**, both in flight at once,
5,4 Mo each. The identical content hash in the two names is the proof they are one file.

`oneWasmAsset()` in `frontend/vite.config.js` points the worker pass at the app bundle's asset
pattern, so both emits resolve to the same path: one file, one URL, and the worker's fetch is a cache
hit. Three things about it are deliberate:

- **the pattern is READ from `build.rollupOptions.output.assetFileNames`, never copied.** A literal
  would be a second copy of a SvelteKit internal, silently wrong the day it changes - and silently is
  the whole problem, since a wrong pattern just brings the duplicate back. The plugin throws if that
  option is not a string rather than falling back to a guess.
- **`order: 'post'` is load-bearing.** Vite merges each plugin's `config` result OVER the user
  config, so the same three lines written directly in `defineConfig` are overwritten by
  `vite-plugin-sveltekit-compile` and do nothing at all. Measured here, with a full build.
- **the artefact is asserted, not the config.** `scripts/check-bundle-consistency.mjs` groups every
  `.wasm` under `build/` by content and fails on any binary written more than once, because nothing
  about the duplicate is visible at runtime except a slow first load.

### A worker loads in a worker scope

A worker has no `window`, no `document` and no SvelteKit client runtime, so a module that touches
any of them **at load** kills the worker before its first message - and nothing in the page's graph
says so, since the page has all three. A type-check sees an import edge, never the scope it runs in.

**What shipped (`1.4.1-alpha.2`, found on dev 2026-10-24).** #2261 turned `mlsWasmLoader.ts`'s
`import type` from `$lib/crypto/graineV2` into a value import (`packGraineSignatureChecks`). That
reached `graine.ts`, then `utils/hex.ts`, which took `isTauriRuntime` from `utils/openExternal.ts` -
the link-click module, a re-export - and so pulled in `appLinkNavigation.ts` -> `$app/navigation`
and `stores/auth.ts` -> `$app/paths`. SvelteKit's client runtime reads `window.fetch` when it loads,
so `mlsCrypto`, `mlsEncrypt` and `mlsKeyPackage` all died with `window is not defined`. The state
export then failed (`MlsCheckpointNotWrittenError ... at its export - nothing was stored`), nothing
was ever persisted, and every reload found no state and rotated the device identity. `1.4.0` and
`1.4.1-alpha.1` predate #2261; native builds do not spawn the MLS workers (`TauriMlsService` runs MLS
in Rust, and `sealWebMlsState` refuses inside Tauri), so only the WEB client was hit.

**The fix is the edge, not the scope**: `hex.ts` imports `isTauriRuntime` from
`utils/tauriRuntime.ts`, its dependency-free home. The `window = globalThis` line at the top of each
MLS worker is NOT the answer and must not be moved before the imports: it exists for the wasm-bindgen
`window.wasm_bindings_log` import, which only runs on a call, and widening it would let a page module
load half-working inside a worker instead of failing.

**The guard runs the worker, it does not read it**: `src/lib/workers/workerScope.test.ts` finds every
`?worker` import in the source (and fails on any other way to start one of ours), bundles each entry
with Vite so tree-shaking and type-only erasure are the real ones, refuses `$app/*`, `$env/*` and
`__sveltekit/*` at resolution with the importer named, then imports the bundle in a
`node:worker_threads` thread - `fetch` and `crypto` but no `window` or `document`, `self` set as a
worker scope has it - and requires the load to succeed. On the pre-fix tree it fails the three MLS
workers and names `appLinkNavigation.ts imports $app/navigation`; an added top-level
`window.location` read in a module they share fails all three with `ReferenceError: window is not
defined`. The call worker (`encryption.worker.ts`) is covered by the same test and loads clean.

**The AudioWorklet too (2026-10-31).** The call microphone's RNNoise processor
(`workers/rnnoise.worklet.ts`) is a `?worker&url` import, so the same inventory finds it; it loads
in a thread shaped like an AudioWorkletGlobalScope instead - no `fetch`, no `self`, and the
scope's `AudioWorkletProcessor`, `registerProcessor` and `sampleRate` - and must register
`canari-rnnoise`. `audioWorklet.addModule` is allowed in ONE file, `utils/callNoiseSuppression.ts`
([calls](modules/calls.md#noise-suppression-rnnoise---decided-2026-10-31-built-its-clean-speech-row-fails)).

### Why it is not committed

It was, until 2026-08-18, and it went stale. Only `deploy.yml` and `cd-dev.yml` rebuilt it (the latter
was deleted on 2026-09-01, dormant and wired to production's secrets); the three
release pipelines (`android-release`, `ios-release`, `appimage-release`) shipped whatever the tree
happened to hold. The result was two different cryptos in the fleet: the web ran the current
`mls-core`, the phone and the desktop app ran the binary from the last commit that thought to
regenerate it. Nothing anywhere compared the two, so nothing said so. Rebuilding the untouched
sources on 2026-08-18 produced a binary of 1 664 493 bytes against the committed 1 664 508 - the
drift was real and measurable, not inferred from dates.

**Every pipeline that ships a client now builds it**, through one composite action,
[`.github/actions/build-mls-wasm`](../../../.github/actions/build-mls-wasm/action.yml):

- one pinned `wasm-pack` (0.15.0, installed from the official prebuilt release by
  `scripts/install-wasm-pack.sh`) - two pipelines on two toolchains would put two cryptos back in
  the fleet;
- one cache keyed on `frontend/mls-wasm/**` + `frontend/mls-core/**` + `rust-toolchain.toml`, so an
  unchanged crate never pays for a rebuild and a changed one can never miss it;
- a verification step that fails the job when the artefact is absent, rather than letting a module
  resolution error three steps later say it in a job that has nothing to do with crypto.

`ci.yml` builds it too, because the frontend gates import it, and its change detection now treats
`frontend/mls-core/` as a frontend change for the same reason.

The generated protobuf module (`src/lib/proto/canari.js`, `.d.ts`) left git in the same commit and
for the same reason. `src/lib/paraglide/` had always worked this way and never drifted once.

**One note kept so nobody reaches for the wrong tool:** the binary is the largest thing in the
repository's history - a dozen full copies, roughly 19 MB of a 34 MB pack, since wasm does not delta
well. That is not a reason to rewrite history. A `filter-repo` would force-push a public repository
with another active contributor to reclaim 19 MB. The history stops growing here, which is enough.

## One MLS client in a SharedWorker - decided 2026-08-17, not scheduled

It would remove the multi-tab class outright, and that class is not theoretical: W2 was measured carrying seven `canari-emse.fr` tabs, each a full MLS client with its own gateway socket and in-memory counters, sharing one IndexedDB key. Two campaign findings dissolved on that fact alone ([testing-methodology](../testing-methodology.md), rule 5), and the harness's answer (`client()` refusing an ambiguous browser, `onetab.mjs` repairing it) protects the INSTRUMENT and not the user. The cost is not the worker but its TRANSPORT, the startup sequence, the PIN unlock and the Safari/mobile fallback, all of which have to be redone; doing it before the campaign would invalidate every verdict already taken, since the boot path is what half of them measure.
