# Mobile architecture (Tauri)

**Stack**: Tauri 2 / Rust / SvelteKit  
**Source**: `frontend/src-tauri/`

Canari runs as a native mobile app on Android and iOS via Tauri 2, using the same SvelteKit frontend rendered in a WebView. This page documents mobile-specific architecture that extends the [frontend architecture](../architecture.md).

## Key differences from Web

| Aspect | Web (browser) | Tauri (mobile) |
|---|---|---|
| MLS | WASM (`WebMlsService`) | Native Rust (`TauriMlsService` via `invoke()`) |
| Which of the two ships | chosen when the bundle is BUILT - see below | idem |
| State storage | IndexedDB | Filesystem (`~/.canari/`) |
| HTTP | `fetch()` with cookies | `@tauri-apps/plugin-http` (bypasses CORS); a binary body to Canari's API uses the WebView's own `fetch` ([why](#a-binary-body-through-the-http-plugin-costs-85-times-its-size-and-50-mb-crashes-the-app)) |
| WebSocket auth | `canari_ws_token` cookie | `?token=` query param (cookie not sent on cross-origin WS) |
| MLS snapshot | Argon2 in worker thread → IndexedDB | Direct filesystem write under `mls_bin_write_lock` |
| Prekeys | 50 OTKPs | 200 OTKPs (more frequent offline periods) |
| Push notifications | - | FCM (Android), APNs via FCM (iOS) |

## Which implementation a build ships, and why it is not a runtime choice

`TauriMlsService` calls into Rust and cannot execute in a browser; `WebMlsService` needs the WASM
loader a Tauri build stubs out. Both were statically imported behind `isTauriRuntime() ? ... : ...`
until 2026-09-16, so each bundle compiled and evaluated the one it could never call.

The seam is `src/lib/mlsServicePlatform.ts` (web, and the file TypeScript, vitest and `bun run dev`
read) beside `src/lib/mlsServicePlatform.native.ts`. `platformMlsService()` in `vite.config.js`
redirects the import when the build is native - `TAURI_ENV_PLATFORM`, which the Tauri CLI exports to
its `beforeBuildCommand` for Android and desktop, or `TAURI_TARGET`, which the iOS workflow sets by
hand. `scripts/check-platform-service.mjs` then fails the build unless exactly the expected one
reached the output, because both mistakes are silent: a web build keeping the native half only
wastes bytes, while a native build keeping the WEB half would open a second MLS state beside the
real one.

`createMlsService()` is the only place an instance is made, and it refuses outright when the
bundle's platform and the runtime disagree - the one case a build-time choice can still get wrong
is a Tauri shell pointed at a dev server started outside the Tauri CLI.

### A native build carries the WASM binary, for the backup envelope (2026-10-04)

A `mls-wasm-stub` Vite plugin was meant to replace `mlsWasmLoader` in native builds and keep the
binary out. It was deleted on 2026-10-04 because it did nothing. The iOS bundle built with and
without it had the same 365 JavaScript files with the same sizes, the real loader in both. The
backlog had called widening it to Android "the whole WASM payload on Android". That prize did not
exist:

- once `platformMlsService()` has picked the native implementation, the only importer of the loader
  left in a native graph is `wasmPrefetch.ts`, whose call `hooks.client.ts` skips under Tauri. The
  loader chunk is 1 309 B, shipped and never called;
- what keeps `mls_wasm_bg.wasm` (2 084 950 B) in BOTH native bundles is `backup.ts`, which imports
  the bindings directly for the backup envelope (`encrypt_with_key` / `decrypt_with_key`). That code
  runs on every platform, so the binary is used there.

Taking the 2 MB out of a native build would mean a Tauri command for the backup envelope that writes
the same bytes, since a `.canari` file moves between web and native devices.

## Native MLS

`TauriMlsService` calls Rust functions via `invoke()` instead of WASM:

```typescript
// TauriMlsService.ts
async sendMessage(groupId: string, plaintext: Uint8Array): Promise<Uint8Array> {
  return invoke('mls_send_message', { groupId, plaintext });
}
```

The Rust side is in `frontend/src-tauri/src/` (Tauri commands) and `frontend/mls-core/` (shared MLS logic, same crate used by WASM). `BaseMlsService` provides the shared `runCommitTransaction` / `stageAddMembers` / `mergePendingCommit` primitives that both `WebMlsService` and `TauriMlsService` extend.

> **The command name is an untyped string on both sides.** Nothing checks that the literal passed
> to `invoke()` matches a `#[tauri::command]` listed in `generate_handler!` in `lib.rs`; a stale or
> renamed name compiles, lints and type-checks, then fails only at runtime with "command not
> found". v0.11.0 shipped `initialiser_mls_avec_clef`, `sauvegarder_mls_et_persister_avec_clef` and
> `generer_key_packages_et_persister_avec_clef` against Rust commands that had kept their original
> names - every native MLS init, save and KeyPackage publication failed for as long as it was live.
> When renaming a command, grep both sides.
>
> The same hazard applies to **plugin** commands, with two extra ways to get it wrong: the prefix
> is the Tauri plugin name (`plugin:keystore|…`), not the Android class id, and the command must
> also appear in the plugin's `build.rs` ACL array. See
> [auth - calling the keystore plugin from JS](modules/auth.md).

### Device key on the biometric path

In biometric mode the at-rest key never reaches JS: `ctx.getDeviceKey()` stays `''` for the whole
session, so every `invoke` carries an empty `deviceKeyB64`. `initialiser_mls` resolves the key once
(`MlsManager::resolve_at_rest_key`, keystore Path A) and caches it in `AppState.device_key`; the
save and KeyPackage commands fall back to that cache. Resolving per call would instead fire one
`retrieve_device_key` BiometricPrompt per save.

### Tauri-specific MLS

- **Epoch caching**: `_epochByGroupId` + `refreshEpochCache()` - Tauri cannot read the WASM group directly, so epoch is cached and refreshed after each queue item, Welcome, and commit.
- **Queue priority**: `group_reset` control → Welcome queue → application queue.
- **Filesystem state**: MLS state persisted under `mls_bin_write_lock` (no IndexedDB).

### Local message store

Conversations, messages and the outbox live in `canari_<userId>.db`, opened by `SqliteStorage`
through `@tauri-apps/plugin-sql`. It is **frontend-only**: the native side owns a different
database, `mls_pending.db` (queued push payloads), so the two never contend for the same file.

`getStorage()` falls back to `IndexedDbStorage` when `SqliteStorage.init()` throws. That fallback
is a last resort, not a supported mode - it is a `console.warn` in a WebView, so a permanent
degradation looks exactly like a healthy start. Check for `[DB] Using SQLite storage (Tauri)` in
the logs to confirm the real backend.

**A migration outlives the schema it was written against.** Branches are keyed on
`PRAGMA user_version`, and a brand-new database starts at 0, so every historical branch runs on it.
The v1 -> v2 purge named a `salt` column that the deviceKeyB64 refactor had removed from
`CREATE TABLE messages`, and every fresh install threw `no such column: salt` and silently ran on
IndexedDB. Two rules follow, both enforced in `db/sqliteMigrations.ts` and its tests:

- A database created by the `CREATE TABLE IF NOT EXISTS` statements has nothing to migrate: stamp
  it at `SCHEMA_VERSION` and skip every branch. `user_version` alone cannot detect this - a
  pre-migration-system database also reports 0 - so the check reads `sqlite_master` **before** the
  creation statements run.
- A migration that inspects columns must build its statement from
  `PRAGMA table_info(...)`, so dropping a column can never break the migration that mentions it.

### Local storage usage (WP-DEVICESTORAGE-1)

Settings shows a breakdown of what Canari is using on the device, distinct from
[storage-forecast](../infrastructure/storage-forecast.md), which is the SERVER's disk. Two
measurement paths, because there is no single API that answers this on every platform:

- The media and association-logo Cache Storage buckets (`mediaBlobCache.ts`,
  `associationLogoCache.ts` - each exports its cache name for this reason) are measured and cleared
  identically everywhere: Cache Storage works inside the Tauri WebView too, and everything in them
  is re-fetchable, so this is the only thing "clear cache" ever touches. **Both are keyed by a
  CONTENT** - an encrypted media id, and an immutable `/api/media/public/<mediaId>?v=<updatedAt>`
  logo - which is what makes keeping them indefinitely correct.
- **User avatars are deliberately NOT among them** since 2026-08-17, and the bucket they used to
  live in is deleted at start-up. Their URL names a PERSON, not a content, so a store with no
  expiry froze the first photo each device ever drew ([core-service](../services/core-service-avatars.md#the-proxy)).
- The local database above and `mls.bin` have no cross-platform size API. Native reads real file
  sizes via `get_local_storage_usage` (`src-tauri/src/commands/storage.rs`), bucketing
  `{app_data_dir}` by filename; on the web build there is no such command, so `deviceStorage.ts`
  falls back to `navigator.storage.estimate()`'s origin-wide total minus the (precisely measured)
  cache size, which folds the MLS IndexedDB store into "messages" there instead of reporting it
  separately.

`mls.bin` is reported for DISPLAY only and is never reachable from the clear action -
`get_local_storage_usage` is read-only and `clearMediaCache()` only ever calls `caches.delete()`
on the three named buckets by name, never lists the app data directory. Same shape of risk as
[WP-DIRECTBOOT-1's `getOrCreateKey`](#the-process-exists-before-the-first-unlock-and-nothing-in-it-may-assume-otherwise-wp-directboot-1)
below: a destructive control reachable from a Settings page needs an allowlist of what it may
touch, not a denylist of what to avoid.

**The media caches and the wipes (2026-12-09).** The association-logo bucket is capped at 200 entries
(`LOGO_CACHE_MAX_ENTRIES`, oldest written first) like the media bucket's byte cap. Deleting an account
or revoking a device empties both buckets and the ledger through `purgeMediaCachesOfAccount`, but only
when no other account lives on the install: the entries are keyed by content and the ledger holds no
owner, so a per-account purge is impossible and a shared one would cut another account's cache. A
sign-out keeps them. User avatars are not in Cache Storage. The test for "alone" fails CLOSED (review of #4675): the question is asked of every per-account key family in `localStorage` (`accountIdsIn`, so an account that signed in without a recorded device id counts) and of the native install list, and an unreadable store or any doubt means "not alone, keep", logged at warn. A purge that does run also revokes the idle decrypted and raw blob URLs (`dropIdleMediaBlobUrls`; the wipe does not always reload, held URLs are revoked by their holder on release) The decision:
[media retention](../decisions/media-retention-2026-12-06.md) (2026-12-09 device-cache item).

#### There is NO multi-statement transaction here, because the connection is not yours (WP-SQLTXN-1)

`tauri-plugin-sql` opens the database with sqlx's `Pool::connect`, i.e. `PoolOptions::default()` and
`max_connections = 10`. Each `db.execute(...)` is therefore its own **acquisition**: it takes a
connection from the pool, runs one statement and gives it back. So

```
execute('BEGIN');  execute('INSERT …');  execute('COMMIT');
```

is three acquisitions that may land on three different connections. The transaction stays open on
whichever connection began it - released back into the pool, still in a transaction - while the
COMMIT reaches a connection that never began one.

**Measured on device, 2026-08-11:** two `BEGIN`s issued concurrently on the same handle BOTH
succeeded, and one of the two following `ROLLBACK`s answered `cannot rollback - no transaction is
active`. That is the discriminator - on a single connection the second `BEGIN` would have failed
with `cannot start a transaction within a transaction`.

The damage is not theoretical. Under a multi-group MLS drain the app logged all three of

| line | what it means |
| --- | --- |
| `cannot start a transaction within a transaction` | the acquired connection already carried a leaked transaction |
| `cannot rollback - no transaction is active` | the recovery path landed somewhere clean |
| `database is locked` | a leaked transaction held the write lock; **the next writer simply fails** |

and the writers that failed were `[OUTBOX] Persist sent … failed` and `[OUTBOX] Enqueue failed` -
i.e. a message the sender does not keep and an outbox entry that was never queued. A leaked
transaction is also permanent: nothing closes it, so every later writer that draws that connection
fails until the process restarts.

**The rule: a statement is the largest unit of atomicity available.** One `execute` is one
acquisition, and SQLite wraps a lone statement in its own implicit transaction, so a batch insert is
built as a single multi-row `INSERT` (`db/sqliteBatch.ts`) rather than a loop inside `BEGIN`. A batch
past the bound-parameter ceiling becomes several statements and is no longer atomic as a whole -
acceptable **only** because every row is `INSERT OR REPLACE` under a key the caller already holds, so
re-running converges. A torn `BEGIN`/`COMMIT` across two connections has no such property.

Serialising in JavaScript does not help and was the original mistake: `runExclusive` ordered our own
transactional sections but could not bind them to a connection, and any concurrent `select` could
still be handed the one holding the open transaction.

**Verified on hardware, 2026-08-11.** A build carrying `db/sqliteBatch.ts` on A1, then a run driving
25 inbound bulk-ingest drains against the test DM with 11 sends interleaved into them: **zero**
occurrences of any of the three strings above in a continuous logcat capture of the whole run, and
every send still present after a reload. Before the fix the same shape of load produced them within
minutes. The assertion is now part of every phone check rather than a one-off - `sqlTransactionErrors`
in the harness reads the capture any check already keeps, so a write failing under load cannot pass
unnoticed again.

### Opening the app with no network

A cold start with biometrics enrolled, or a device-key vault from "stay signed in", unlocks with no
server at all: the history reads from the local store above and new messages queue in the outbox.
The gate that used to prevent it was `getToken()`, not the PIN. A PIN-only user still needs a
network, because the key derives from a server-issued salt that is deliberately never cached.

The rule to carry: **the two paths that can unlock offline are exactly the two that already skip
the server PIN check when online**, so nothing is verified less. Full reasoning, and the promotion
sequence that runs when connectivity returns, in
[`modules/auth.md`](modules/auth.md#offline-unlock).

## `fetch` is not `fetch` inside the WebView

On mobile `hooks.client.ts` REPLACES `window.fetch` with the Tauri HTTP plugin's, because the
WebView's own client cannot reach a third-party origin from under the app's custom protocol. Two
consequences that nothing type-checks:

- **The plugin is a NETWORK client** in a Rust thread. It implements `http:` and `https:` and
  answers everything else with `scheme <x> not supported` - a bare rejected promise, which reads
  exactly like the network being down.
- **The routing rule must name what the plugin CAN do, never the exceptions.** It was written as an
  exception list (relative paths, the dev server, cookie-bearing calls), so `blob:` - which nobody
  had listed - went to the network client. Saving a decrypted attachment reads its object URL back,
  so **every download on both platforms failed**, showing "le telechargement a echoue" while the
  ACLs, the save dialog and `fs.writeFile` were all perfectly correct. The predicate is now
  `shouldUseNativeFetch` in `utils/fetchRouting.ts`, pure and tested.

Also verified on hardware while chasing it: `XMLHttpRequest` is NOT patched and reads a `blob:` URL
fine, so a passing XHR next to a failing `fetch` is the fingerprint of this class of bug.

### A binary body through the HTTP plugin costs 85 times its size, and 50 MB crashes the app

**Measured on the Mi 9T (Android 16, 5.6 GB, app 1.2.2), 2026-10-10.** The plugin's JS (`dist-js/index.js`,
2.6.1 installed, **2.8.1 in the lockfile, byte-identical on this point; 2.8.1 is the latest on npm**, the
3.0 line is alpha) does `Array.from(new Uint8Array(await req.arrayBuffer()))` and ships it through `invoke`
as JSON: one JS number per byte, then a JSON string, then a Rust `Vec<u8>`. The RESPONSE side returns raw
binary chunks (`tauri::ipc::Response`), so it does not inflate - **but it is one `fetch_read_body` `invoke`
per chunk, queued behind every other `invoke`, and that is SLOW** (next section).

Resident memory above the pre-run baseline (`/proc/<pid>/statm` polled every ~20 ms for the app and the
renderer, upload of a random `FormData` blob to `dev.canari-emse.fr/api/media/upload` with an invalid token,
which stores nothing; same method as [section 9.2 of the upload design](../services/media-streaming-upload.md)):

| Body | Through the plugin (app / renderer) | Native WebView `fetch` (app / renderer) |
| --- | --- | --- |
| 4 MB | +326 / +167 | +5 / +5 |
| 13.4 MB | +1185 / +487 | +14 / +14 (+15 / +38 through the patched `window.fetch`) |
| 28 MB | +2209 / +1156 (earlier run) | +36 / +28 |
| 50 MB | render process killed, the app crashes | +52 / +100 |

**Why the override exists, and why this is safe to narrow.** `ad405e190` (2026-04-05) installed it when the
Tauri origins were not yet in the services' CORS allowlists. They all are now (`TAURI_WEBVIEW_ORIGINS`, three
spellings, asserted by name in chat-delivery's `cors-origins.spec.ts`, which proves the four byte-identical copies), and every credentialed call already goes native
(`shouldUseNativeFetch`), so the WebView's `fetch` already talks to every service from `tauri.localhost` in
production. Checked from the Android origin against dev: an `Authorization`-bearing POST with a `FormData`,
`Blob` or `Uint8Array` body, so a real preflight, answers 401 readably on `/api/media/upload`,
`/upload/public`, `/upload/chunk/init`, `/api/associations/:id/logo` and `/api/forms/:id/image`.

**The rule (`shouldUseNativeFetch`, third and fourth arguments, wired in `hooks.client.ts`):** a request with a
BINARY body (`Blob`/`File`, `FormData`, `ArrayBuffer`, typed array, or a `Request` whose `Content-Type` is not
text) to one of Canari's five service origins (`apiServiceOrigins()`) goes to the WebView. **So does every
READ (`GET`/`HEAD`) to those origins since 2026-10-15** (next section). JSON string bodies, JSON/text
`Request`s and third-party hosts stay on the plugin, which is what the override is for. **An address
another page chose** (a picture dragged into a composer) never reaches the plugin: it is fetched only when the app's
`connect-src` allows its origin (Canari's own hosts), through `webViewFetch`, the WebView's `fetch` captured before the
override; every other origin is refused before any request (2026-11-20, [chat](modules/chat.md)). A
`ReadableStream` or async-iterable body is NEVER native (WKWebView cannot stream a request body; the plugin
buffers it). A `Request` built from a stream looks like one built from an untyped `Blob` and counts as binary,
the one case `hasBinaryBody` cannot tell apart. The hook installs `createRoutedFetch` (`utils/fetchRouting.ts`),
the tested seam that forwards `init`, the `Request` and a freshly read origin list on every call. The three options
and why this won:

| Option | Verdict |
| --- | --- |
| Newer plugin-http | None exists: 2.8.1 is the latest JS and still has the `Array.from` path. |
| A Rust command taking a path/offset or a raw `invoke` payload and streaming with `reqwest` | Works and would also unlock a file-backed outbox, but it is new native code on two platforms, needs its own auth, 401-retry, cancel and progress, and cannot be exercised by any web test. Kept as the fallback if native fetch fails on a device. |
| WebView `fetch` for binary bodies to first-party origins | **Chosen.** One predicate, no native code, the same path web users run today (including the 401-refresh retry in `fetchUpload`), and no copy at all. |

**Which origin the release builds bake (read from the workflows and the relay, 2026-10-10).** `android.yml` and
`ios.yml` write the SAME `APP_URL` into every `VITE_*_URL`: the `BASE_URL` secret, read from the `production`
environment for a stable (the classifier accepts `canari.emse.fr` or `canari-emse.fr`; `BASE_URL` moved to
`canari.emse.fr` on 2026-09-25) and from the `development` environment for a pre-release, where it must be
`dev.canari-emse.fr` (the only dev name the classifier knows; it was the `DEV_BASE_URL` secret until 2026-11-13,
[cicd](../cicd.md#where-a-secret-lives-and-why)).
Measured with a 2 MB POST to `/api/media/upload`: `canari.emse.fr` answers `401` (straight to the Portail-etu
host, no cap), while `dev.canari-emse.fr` and `canari-emse.fr` answer **`413`** - both still go through the old
VM's nginx relay (`canari-relay-dev.conf`, `canari-relay-prod.conf`), which sets no `client_max_body_size` and
so keeps nginx's 1 MiB default. **So stable builds are unaffected; every pre-release (dev, tester) build uploads
through the cap.** The secret values themselves cannot be read; this is inferred from the classifier and the
measured answers. Removing the cap is a relay edit and not done here. In the meantime
`fetchWithAnswerDeadline` (`utils/uploadDeadline.ts`, used by `fetchUpload`) aborts an upload nobody answers
after `30 s + bytes / 16 KiB/s` and throws the ONE `UploadAnswerTimeoutError` (`uploadXhr.ts`, a `RequestDeadlineError`, the same type the XHR path raises), so `isTransportFailure` reads it by type and the UI shows the existing unreachable text (`auth_server_unreachable`); no second error type exists.

**Not verified, and why.** (1) The iPhone: nothing was run (the installed build has no inspectable page, see
[section 9.5](../services/media-streaming-upload.md)). The WKWebView sends `Origin: tauri://localhost`, which
every service allows and which already carries the credentialed calls, but a multi-megabyte `FormData` fetch
from WKWebView is a reading owed on the device. (2) A complete large upload: dev answers `413` above 1 MiB at its
legacy relay and a native fetch then waits instead of reading the 413 (an 8 s abort in the bench), while the
plugin reads it. No Canari server was reachable without that limit and a local server needs cleartext HTTP,
which the release build refuses. Bodies over 1 MiB therefore proved MEMORY, not delivery; delivery is proven
below 1 MiB (401 on a 500 KB body) and by the web client, which runs this very `fetch` path. The deadline turns
the wait into a typed error but was proven only by unit test (fake timers), NOT on a device. (3) Downloads were
not changed or measured. (4) That the deadline's 16 KiB/s floor suits a real member link is a choice, not a
measurement.

### A response body through the HTTP plugin takes seconds at launch, so every first-party READ is native (2026-10-15)

**Measured on the Mi 9T, `v1.2.9-alpha.1`**, the feed's first page (52 kB): through the plugin its body ended
**3.5-4.3 s** after its head during a cold start and 0.42-0.65 s after it at rest; through the WebView's
`fetch`, 3-13 ms. The main thread was idle for the end of the wait, so it is the bridge: one
`fetch_read_body` `invoke` per chunk, queued behind the cold start's other `invoke`s. It kept the feed's
stored copy on screen ~3.5 s after the server had answered ([posts](modules/posts.md#the-stored-copy-stayed-on-screen-for-the-plugins-body-read-2026-10-15),
where the method and the per-run numbers are). The same cost is F7 of
[community-open-budget](community-open-budget.md) (888 of 1114 ms for a 116 kB page).

**The rule:** a `GET` or `HEAD` to a Canari service origin goes to the WebView (`isRead` in
`shouldUseNativeFetch`). It was kept on the plugin on the belief that a response streamed in raw chunks cost
nothing; that belief is what the measurement refuted. What makes it safe is what made the uploads safe: every
service answers the preflight an `Authorization` header raises from the three WebView origins
(`cors-origins.ts` in the Nest services, `chat_gateway_cors_layer`), measured from the Android origin for the
whole cold start (0 warnings, every read answered). A cross-origin client sees only the safelisted response
headers plus the exposed ones: the reads consume `Content-Type` and `Content-Length` (safelisted),
`X-History-Head` and `Date` (exposed by chat-delivery, and read by the MLS client, which keeps its own plugin `fetch`; `Date` is the server's clock a group row read states, `GroupMeta.serverNow`) and
`Content-Disposition` (the XLSX exports, exposed by social-service with this change). A new response header a
read depends on must be added to its service's `exposedHeaders`, or the phone reads `null`.

**What a cross-origin read needs from the server, and where each is held (review of #1922):**

| Need | Where |
| --- | --- |
| The preflight names `Authorization` back. A `*` in `Access-Control-Allow-Headers` does NOT cover it (Fetch standard) | Nest: `corsOptions` in `apps/*/src/cors-origins.ts` leaves `allowedHeaders` unset, so `cors` mirrors the request (asserted in `cors-origins.spec.ts`). The chat gateway answered `*` and now mirrors (`AllowHeaders::mirror_request()`, test `names_back_the_authorization_header_a_bearer_read_preflights`): `GET /api/presence` carries a Bearer token |
| The preflight is cached | `Access-Control-Max-Age: 7200` on the four Nest services and the gateway (Chromium caps it at 2 h, WebKit at 10 min). Without it Chromium kept a preflight 5 s per URL |
| An error nginx makes ITSELF is readable | A 502/504 while a service restarts, or the 500 of a failed `auth_request` (maintenance included), carried no CORS header, so a native read got a `TypeError` - "unreachable" - where the status was an answer. `error_page 500/502/503/504` at server level now answers through `@api_error_<code>` with `Access-Control-Allow-Origin` mapped from an ALLOWLIST of the three WebView origins (`$api_error_cors_origin`). Gate: `.github/scripts/tests/api-error-cors.test.mjs`, which also holds the map equal to `TAURI_WEBVIEW_ORIGINS`. Checked with `nginx -t` and a container: a failed auth sub-request answers `500` with `Access-Control-Allow-Origin: http://tauri.localhost`, and nothing for a foreign origin |
| The response headers a read consumes | `Content-Disposition` (social-service), `X-History-Head` and `Date` (chat-delivery) |

Not covered by this repository: a 502 made by the HOST proxy in front of the container (the Portail-etu host's
own nginx, the Cloudflare edge) while this container itself is down, which still reaches a native read as a
transport failure.

**Left on the plugin:** JSON writes (their responses are small), third-party hosts, and `TauriMlsService`'s
delivery client, which imports the plugin's `fetch` directly and so still pays the chunk loop on history
pages (F7's remaining half). **Not verified:** the iPhone (`Origin: tauri://localhost`, allowed everywhere and
already carrying the refresh POST natively; whether WKWebView would have refused the gateway's `*` was not
seen either way), and the preflight's cost on a slow link: measured on Wi-Fi the native head was 189-256 ms
against the plugin's 246-779 ms, which also builds a new `reqwest` client per call.

### A relative `/api/` path is dead on mobile, and it fails as a SUCCESS

The WebView's origin is `tauri.localhost`, so Tauri resolves a relative path as an ASSET, misses,
and falls back to `index.html` - **HTTP 200 with an HTML body**. `res.ok` is therefore `true` and
only `res.json()` throws, inside whatever `catch` happens to be nearby. Seen on A1 on 2026-08-11 in
the app's own log: `[tauri::manager] Asset api/mls/security/pin-status/... not found; fallback to
index.html`.

Three call sites had it and **the third was destructive**: `handlePinReset` read that `res.ok` as
"the server cleared the verifier" and went on to wipe the device's MLS state, losing the history
while the verifier stayed registered. That is the WP-DIRECTBOOT-1 shape again - a "cannot read"
taken for a "not there", with a destructive branch behind it.

Always take a base from `utils/apiUrl.ts` (`coreUrl` / `socialUrl` / `gatewayUrl` / `deliveryUrl`)
or `historyBaseUrl`. `apiUrl.absolute.test.ts` is the guard.

## The native socket races IPv6 and IPv4

**The chat socket on a native build is a THIRD network stack**, beside the WebView and the HTTP
plugin: `tauri-plugin-websocket`, Rust `tokio-tungstenite`. Until 2026-10-20 it connected with
`TcpStream::connect("host:port")`, which tries the resolved addresses IN TURN and waits for each to
fail. On a Wi-Fi that hands out IPv6 addresses but routes no IPv6 traffic, the IPv6 attempt hung for
the OS connect timeout (20-21 s on the Mi 9T) before IPv4 was tried, past the page's 15 s deadline
every time: the phone sent, fetched and dialled (HTTP is `reqwest`/`hyper-util`, which falls back to
IPv4 after 300 ms; call signalling is the WebView's own socket), and received NO live frame and NO
call invite for as long as it stayed on that network (CALL-WS-V6,
readings).

- **The connect is Happy Eyeballs (RFC 8305)**, in [happy_eyeballs.rs](../../../frontend/src-tauri/src/happy_eyeballs.rs):
  addresses interleaved by family, the next attempt started 250 ms after the previous one (at once if
  it fails), first to connect wins, the others are dropped. The plugin is PATCHED to take it
  (`patches/tauri-plugin-websocket`, the `CANARI PATCH` hunks): `Builder::new` REQUIRES the connector
  and upstream's `init()` is gone, so no build can reach the sequential connect, `ws://` or `wss://`;
  TLS and the WebSocket handshake are upstream's. The dependency is pinned EXACT, and an unpatched
  version's `Builder::new` takes no argument, so it fails to compile rather than install silently. A
  vendored fork: Dependabot does not move it, an upstream release is rebased by hand.
- **A leaving page closes its socket with code 1001, and the plugin then forwards nothing more** (2026-11-27,
  the `LeavingConnections` patch). The reader task outlives the document: after `pagehide` the server's answer
  to our own close was forwarded into the dead page's channel, `[TAURI] Couldn't find callback id N` once per
  reload (iPhone 12, `1.8.3-alpha.1`, after the release itself was already sent without awaiting; the earlier
  fix removed the 15 s repeats, not this last frame). `TauriMlsService.pausePlatformSocket` sends the
  `disconnect` frame, then a `Close` coded `PAGE_LEAVING_CLOSE_CODE` (1001, "going away"); the plugin marks the
  connection BEFORE writing it and the reader drops every later frame. An ordinary `disconnect()` (1000) still
  reports its `Close` to a live page. The number is the contract between `TauriMlsService.ts` and `GOING_AWAY` in
  the patch.
- **The plugin's own lifecycle is fixed, not inherited** (2026-12-25, four upstream behaviours found by the review of #2167, all in the `CANARI PATCH` hunks):
  1. **`send` never holds the registry across an await.** Each writer sits behind its own lock (`Connections`), `send` clones it out and releases the registry before writing, so a stalled send (dead peer, full buffer) blocks only that connection.
  2. **No frame is lost before the page listens.** `connect` returns the id, the page then calls `addListener`, and the read task was already running: frames read in that gap reached a Channel with no listener, among them the connect-time `pending_welcome_notify` drain (the gateway deletes the key once the send succeeded). The reader now passes every frame through a `FrameGate` that HOLDS it, and the page releases them with one `listening` command (`startNativeFrames`, called right after the first `addListener` in `TauriMlsService`), delivered in order, live afterwards. A refused `listening` means the socket can never deliver: the page drops it and the open fails onto the reconnect ladder. A server that closes before the page listens keeps its frames (the close among them) until `listening`. A page that CLOSES a connection it never listened to (a pause during the connect, a late socket, a refused `listening`) abandons it: `send` of a Close drops the outlet and its held frames (`Outlets::page_closed`), so nothing outlives the abandoned open. `listening` on a connection the page already closed is refused, which `TauriMlsService` reads as the pause's doing (`GatewayOpenAbandonedError`), never as a gateway failure.
  3. **The writer is removed when the connection ends, not only on `Close`.** A read error or the end of the read stream retires the writer, the leaving mark and the outlet; a destroyed window closes and forgets every connection it opened (`on_window_ready`; a writer stuck in a stalled send is dropped, not waited for; a connect that finishes after its window died releases itself). A leaving mark is re-checked against the registry so a retired id is never re-marked. A page reload is covered by the leaving close above plus the read end.
  4. **One WARN for a connect that failed**: the caller's, which carries the decision (see the line below).
- **The line says what the race PROVES, not who won.** The preferred address won: `debug`. Another
  address won while the preferred attempt was still PENDING: `INFO` (`... while the preferred address
  was still pending - lost: ...`) - one lost SYN on a healthy link looks exactly like this, and the
  attempt is dropped before it could fail, so it accuses nothing. The preferred attempt FAILED with an
  error: `WARN` (`... the preferred address FAILED - lost: ...`). A blackholed IPv6, the CALL-WS-V6
  network, therefore shows as one INFO line per connect, and a WARN appears only where the preferred
  path refused or errored. Every address failing is a WARN on the CHAT path only (`connect(.., accuse = true)`): the name resolved, so the link is up enough, and the page reports the rejection at info as a transport failure - this is the one accusing line. The mail socket passes `accuse = false` and WARNs with its own decision (`connect failed`): one WARN each, never two (2026-12-25). A name that does not resolve (offline) is
  `debug`.
- **A connect the page abandoned is CLOSED when it completes** ([nativeSocketConnect.ts](../../../frontend/src/lib/services/nativeSocketConnect.ts)).
  The plugin's `connect` cannot be cancelled: before this, each late completion left an open,
  authenticated socket whose frames reached a listener set nobody would ever add to, and the gateway
  counts every socket of a device as a session, so the ghost kept the device "online" while what it
  received went nowhere. Logged at WARN, because a late socket means the connect was slower than the
  deadline. The patch registers a connection's writer BEFORE the id reaches the page (upstream did it
  in the spawned task), so that `disconnect()` cannot meet `ConnectionNotFound`.
- **Closing a late socket is necessary, not harmless.** Whatever the gateway sent it before the close
  is lost to this device: on connect the gateway drains `pending_welcome_notify:{user}` into the new
  socket and deletes the key once the send succeeded (`apps/chat-gateway/src/handlers.rs`), so a late
  socket can consume those signals - and so can an ON-TIME one, whose frames may reach the plugin's
  Channel before the page has called `addListener` (the P3 "the vendored websocket plugin" in
  [backlog](../backlog.md)); the delivery service's FCM resend of a still-pending
  `welcome_request` is what covers them. The cure is the connect being fast, which is what the race is
  for; the close only stops the ghost from going on consuming.

## Rules that hold across both platforms

**Push is all-FCM.** One transport for Android and iOS alike: the backend sends every `PushToken`
through `getMessaging().send()`, and FCM relays to APNs using the `.p8` key configured in the
Firebase console. There is no direct-APNs path for messages (VoIP calls are the exception, see
below), which is why `FirebaseAppDelegateProxyEnabled` must stay enabled. Architecture:
[`services/chat-delivery.md`](../services/chat-delivery.md).

**Firebase 12 moved the iOS data path.** `messaging:didReceiveMessage:` no longer exists. FCM data
now arrives through the `UIApplicationDelegate` swizzle (`CanariInstallRemoteNotificationHook`) and
the `UNUserNotificationCenter` callbacks, both funnelling into `CanariHandleFcmData()`. Hook new
iOS push work there.

**Branch on the runtime helpers, not on ad-hoc checks:** `isIosTauriRuntime()` and
`isMobileTauriRuntime()` in `appVersion.ts`. Several behaviours shipped Android-only and had to be
widened to all-mobile afterwards (heartbeat, notification suppression, `reloadStateFromDisk`) -
when adding one, decide deliberately which of the two it belongs to.

**A WebView has no download manager, so `<a download>` is a silent no-op on both platforms.**
Saving a file on the web is an instruction to the *shell*, not to the page: Chrome and Safari own a
download manager, Android's WebView forwards the request to a `DownloadListener` the host app must
install, iOS needs a `WKDownloadDelegate`. Tauri installs neither. The anchor click still dispatches
and still "succeeds", so there is no exception to catch and nothing in any log - which is how eleven
download buttons shipped dead on mobile without a single report until someone tried one. Everything
that saves a file goes through `utils/fileDownload.ts`, which keeps the anchor on the web and writes
through the native save dialog on Tauri (`ACTION_CREATE_DOCUMENT` on Android, the document picker on
iOS, the OS save panel on desktop). The dialog is given the name's extension as a filter, because
Android's documents provider only splits `X.mp3` into name and extension when the intent's MIME type
matches it - without one, a second save became `X.mp3 (1)` and lost its type. Two rules come with it:

- **A library that saves for you is that anchor wearing another name.** `pdf.save()` builds the
  object URL and clicks the anchor itself, so the PDF exports looked like the one family of
  downloads that had nothing to do with `fileDownload` - and stayed dead on mobile for as long
  (user, 2026-09-29, on the agenda sheet). `exportSearchablePdf` now hands its `pdf.output('blob')`
  to `downloadDecryptedFile`; its test's fake jsPDF throws from `save()` so the regression cannot
  return quietly. When a dependency offers to write a file, look for what it does under the name.
- **On Android, a saved document is written through ITS PROVIDER'S stream, never `plugin-fs`**
  (owner report 2026-11-04: an exported log "badly formed", Messenger refusing it or seeing 0
  bytes). `writeFile` on a `content://` URI asks the Kotlin side for a descriptor, and
  `tauri-plugin-fs` (2.7.1) answers `openAssetFileDescriptor(...).parcelFileDescriptor.detachFd()`;
  Rust writes the raw fd and closes it. A `detachFd()` tells the provider's close listener "closed"
  AT ONCE, before the first byte, so a provider that records the size on close records 0 and keeps
  it. **Measured on the Mi 9T (Android 16), `1.6.4-alpha.2`:** the log saved into the
  "Telechargements" root is 2 138 451 bytes on disk and in MediaStore (`_size`), and the Downloads
  root lists it as **"0 octet(s)"** - as it still lists three logs saved there on 15, 16 and 19
  October; the same log saved into the "Mi 9T > Download" root (external storage provider, which
  learns the size from the file system) lists 2,15 Mo. A file shared from the Downloads view
  carries that provider's size to the receiver. (Superseded 2026-12-16: the save is now `save_staged_document_as`, see the decision of that day.) It sent a
  `content://` destination to `write_staged_document` (gallery plugin): the bytes are staged in the
  app cache like a shared file, and Kotlin copies them through `contentResolver.openOutputStream`,
  closed AFTER the copy, so the listener fires once the bytes are in. iOS and desktop return a path
  and keep `writeFile`: the iPhone 12 save into "Sur mon iPhone" read 1,6 Mo in Files (2026-11-04).
  **Owed:** after a pre-release, a log saved into "Telechargements" on the Mi 9T lists its real size
  there, and shared from that view to Gmail and Messenger the receiver shows the size and opens it.
  **Read 2026-11-07 (Mi 9T, 1.6.6 data, MediaStore):** every saved `canari-log-*.txt` row holds
  `mime_type=text/plain` and the full `_size`, so the save dialog's `txt` filter already creates a
  `text/plain` document and the write leaves no stale metadata. "Cannot select the file in Canari" was
  the composer's `accept` list (now `*/*`, [chat](modules/chat.md)), not the write. Messenger's refusal
  is NOT reproduced here: if it persists, read the owner's row (Files > Details) before touching the write.
  Not read: an iOS save into iCloud Drive or a third-party provider, where the dialog plugin exports
  an EMPTY placeholder (`UIDocumentPickerViewController(url:in: .exportToService)`) before the
  write.
  **Read 2026-11-26 (Mi 9T, 1.8.2 pre-releases), the P1 of 1.8.1:** a log saved today into either root
  is stated at its full size (2 129 645 and 2 141 102 bytes, disk = MediaStore = the pick), but the
  pre-#3028 logs the Downloads root still states as 0 are picked as an EMPTY file by the WebView,
  which reads exactly the stated length - so an export was attached with zero bytes. The write now
  flushes, closes, then reads `OpenableColumns.SIZE` back and returns it (`recorded`): a short record
  is an ERROR natively, in Rust and in the page. The pick no longer trusts a stated size at all
  (`PickedFiles.kt`, [chat](modules/chat-outbox-sending.md)).
- **Never ask for a directory.** Android's storage access framework offers a *document* picker;
  `dialog.open({ directory: true })` has no equivalent there. `save()` is the portable shape.
- **`fs:default` is READ-ONLY.** It grants reading the app-specific directories and creating them,
  nothing more - so `fs` appearing in `capabilities/default.json` says nothing about whether a write
  is allowed. `fs:allow-write-file` is what makes this work, and like every ACL gap it builds, ships
  and installs before rejecting on a user's device. `tauriCapabilities.test.ts` pins it by command
  name. The destination itself needs no broad grant: the dialog plugin adds whatever the user picked
  to the `fs` scope.

**Kotlin nested types go on the outer class body, never inside a companion object** - declared
there they are unreachable by class name, and the failure only appears in the release build, which
is the [first real Kotlin compile](../cicd.md).

## The in-app log

**A store build logged no JavaScript anywhere** (read on a store 1.2.6 Pixel 6a, 2026-10-13). wry's
`RustWebChromeClient.onConsoleMessage` forwards `console.*` to logcat (`Tauri/Console`) only when
`BuildConfig.DEBUG`; WKWebView keeps it to Safari's inspector; and the layout's
`attachConsole()` - credited with "redirecting console to logcat" - did the opposite: it LISTENS for
`log://log` and writes Rust records INTO the JS console, an event only a `Webview` target emits, and
`lib.rs` configures none (its defaults are `Stdout` and `LogDir`). A dead listener on every
platform, so it is **removed**, with the `@tauri-apps/plugin-log` JS package nothing imports any
more. The Rust crate stays: Rust `log::` lines still reach logcat and the private `Canari.log`
exactly as before. The `log:` grants stay too, because `tauriCapabilities.test.ts` requires one for
every plugin with a JS command surface, and an exemption there is how that test stops working.

**THE LIVE CONSOLE IS REDACTED TOO, FOR PROSE FIELDS (WP-CONSOLE-PLAINTEXT, 2026-10-19).** The wrapper's second argument, `redactConsoleProse` (`appLogRedact.ts`), runs on every STRING argument before it is printed: the value of a prose field (`text=`, `contact=`, `body:` ...) becomes `[N chars]` by the same field rules as the stored log. Secrets and the rest of the line are untouched on the console (no cap, no accent stripping): a developer reads it. Objects passed as arguments are not touched. A call site still must not interpolate message text - `consolePlaintext.inventory.test.ts` fails on `text=${`, `plaintext=${`, `caption=${`, `draft=${`, `snippet=${` and `preview=${`; log `chars=${text.length}`.

**What replaced it** (`utils/appLog.ts`, `appLogRedact.ts`, `appLogExport.ts`):

| Part | Decision |
| --- | --- |
| Source | The ONE console wrapper, `installConsoleIdTruncation(captureConsoleLine)` in `hooks.client.ts`. `log`, `info`, `warn`, `error` enter; **`debug` does not** (it is `Log.d` at every function entry - the volume that would evict the `[SELECT]`/`[QUEUE]`/`[GRAINE]` lines a reading needs, none of which is debug). Workers have their own console and do not enter. |
| Privacy | Every line goes through `redactLogLine` BEFORE it is stored; the raw line never is. **And again when it is READ** (`readAppLog`, the one reader of the stored log): see [redacted at write AND at read](#redacted-at-write-and-at-read). See below. |
| Storage | IndexedDB `CanariDBLog`, store `chunks`, auto-increment keys (two web tabs never collide), an index on each record's size. The same database on the web and in the Tauri WebView: one implementation, nothing native to verify. |
| Write | Batched in memory, written as **one new record per batch**: at 32 KiB or 200 lines, when the app leaves the screen (`onAppScreenChange`, which is the only honest signal on Android, plus `pagehide`), and before an export. **Never on a timer.** Nothing already written is rewritten. |
| Write on events that matter | A process or WebContent kill loses the unwritten batch, exactly the lines that explain it (an iPhone call died in setup and its export had NO line from four minutes before the death until the cold relaunch). So the batch is ALSO written on every ERROR line (a WARN rides along in the next batch) and at `flushAppLogAtMilestone(reason)`, called by `CallService` at call start, accept, the first offer sent (the negotiationneeded path) or received, the first connection and the end (once per call, after `cleanup`'s own lines; each writes a `[APPLOG] milestone: <reason>` line, so a log that stops is read against the last milestone). Bounded by events, never by line volume: L, I and W lines never ask for a write, requests coalesce (one write in flight, at most one queued, which takes everything pending). The ring is bounded by size AND by record count (512), so many small writes cannot grow the (key, size) walk each write does. Still no timer. |
| Unclean end | A `localStorage` marker (`canari_applog_on_screen`) is set while the app is on screen (`1`), set to `leaving:<epoch ms>` at the leave-screen edge (`onAppScreenChange` false, `pagehide`), and cleared only once THAT edge's leave-screen write has settled - landed, or cut short by the suspension and kept for the return (said at the time). It used to be cleared synchronously at the edge, so a process killed while the write was on its way lost the session's last lines AND the report of their loss (owner's Android log, 2026-11-25: a session's last minutes vanished with no line at the next boot). A marker still set at boot, on the mobile shells only, the ones with the `canari:foreground` contract (two browser tabs share `localStorage`, and a desktop quit may fire neither `visibilitychange` nor `pagehide`), logs ONE line. `1` is a W, `the previous session ended while on screen (killed or crashed) - last written line at <stamp>`: nothing normal ends a session in front. `leaving:` is an I, `the previous session's leave-screen write never settled (killed while leaving, or suspended and reclaimed in background) - left the screen at <stamp>, last written line at <stamp>`, on every platform: WebKit settles a write it suspended only on RESUME, so a backgrounded iOS app jetsammed mid-write leaves exactly the marker a kill leaves (and Android's cached-app freezer can do the same). The marker cannot tell a fault from a normal reclaim, and a normal reclaim must never be reported as a fault, so the line accuses nothing - it marks where the log may have lost its last lines. A jetsam after the write settled finds the marker cleared and is never reported. **Owed a phone reading** (WebKit commits `localStorage` asynchronously): background, wait, kill, relaunch, confirm no false report - [readings](../device-verification.md). |
| Bound | After each write, the oldest records are deleted until the total is under **2 MiB** (UTF-16 code units; a redacted line is ASCII). Rotation is by SIZE. The newest record is never evicted. |
| Failure | No IndexedDB (stops for the process) or a failed write ON screen. **A failed write on screen no longer ends the writer** (a real defect found while investigating the 2026-12-15 loss, NOT its cause: one failure ended persistence for the session, and its own accusing line sat in the batch it could never write): the state reads `failed`, the failure is said ONCE per streak at `error` (`[APPLOG] the in-app log is no longer written to disk`), the lines stay queued in a 256 KiB memory tail (oldest dropped and counted), and the next write the app asks for anyway (every 200 new lines, an ERROR, a milestone, leaving the screen, an export) tries again; the first to land returns the state to `ok` and logs `written to disk again after N failed write(s)`. A `localStorage` marker (`canari_applog_write_failed`, mobile shells) holds the time of the first failed write until one lands: still set at the next boot, that boot warns `the previous session's log writer stopped at <stamp> and never resumed`, with the last line that reached disk. **The 2026-12-15 loss was the cadence, plus iOS** (iPhone 12 and Mi 9T, `1.10.3-alpha.3`): the writer was alive (Mi 9T read over CDP: quota 127 MB of 10.8 GB, 158 rows, newest 08:21:44, one more chunk at 08:31 when the photo picker hid the page), lines are written per batch (200 lines, an ERROR, a milestone, leaving the screen), and the iPhone's leave-screen write was cut by the suspension before it committed (boot line `the previous session ended while on screen - last written line at 07:57:56`; each home press before a pull lost its flush). **The background task did NOT fix it (read 2026-12-15, `1.10.3-alpha.7`, bench iPhone 12):** with lines pending, the file ended 40-60 s before the home press and stayed there for 70 s; the lines landed only at the next launch. The ring is IndexedDB, written by the WebContent process, which iOS suspends independently of the app process's `holdWhileLeaving` task. The fix is the native hand-off in the next row. The export header names the state. **The export still reads the ring already on disk** - it read the memory tail alone, 19 KB against 191 KB stored (iPhone 12, 1.2.9-alpha.3). Not a second storage path. |
| Write cut short off screen | WebKit aborts the IndexedDB transaction in flight when it suspends a backgrounded WebView, so on iOS the leave-screen flush lost that race (`log write failed` 69 ms after `[LIFECYCLE] App in background`, alpha.2 and alpha.3). A write that fails while the app is OFF screen (known from the same `onAppScreenChange` that asked for it) is not a storage failure: its lines go back in front, the connection is dropped, the batch thresholds stop asking until the app is back, and the return writes them. WebKit delivers that abort on RESUME, so the app may already be on screen when it arrives: the hold then applies only while the app is still off screen, and otherwise the lines are written again at once. One `info` line says so. `appLog.test.ts` pins it. |
| Native hand-off on leave (iOS only) | At the leave (screen change or `pagehide`), `handOffToNative` posts the pending lines NOT YET handed over (sequence numbers above `spilledThroughSeq`) to the native process, synchronously before the hold begins and before any IndexedDB write: `applog_spill_append` (`commands/applog_spill.rs`) appends one JSON record `{session, firstSeq, lastSeq, text}` to `applog-spill.jsonl` under the app data directory (bounded at 1 MiB, oldest records dropped and said). The lines also stay pending, so the IndexedDB write still runs on resume. At the NEXT boot `foldSpillIntoRing` runs first on the write chain: per session it stores only the sequence numbers above the highest stored one (so nothing is written twice and a resumed write is not doubled), discards the native records only once stored, and says `[APPLOG] native hand-off folded into the log`; a failure leaves the file for the next boot. `tools/ios-device/applog.mjs` merges the file into its pull, so a pull taken while backgrounded sees the lines. Android and the web never call it. **Read on the bench iPhone 12, `1.11.0-alpha.4`, 2026-12-16 (the lead): PASS.** The spill pulled WITHOUT relaunching, 10 s after the home press, held the leave's own lines as single-line records stamped at the press (`[WS] Paused`, `[LIFECYCLE] App in background`, `[MLS] state handed off`, `[ShareTargets] published (left the app)`); after a terminate and a cold relaunch the boot said `[APPLOG] native hand-off folded into the log: 1 lines in 1 of 7 record(s)` and each of the 77 spilled lines was in the ring exactly as often as in the spill, with no gap or overlap warning. A first count reported two lines missing: the workstation reader (`applog.mjs`) dropped a chunk's first line and kept junk after its last, fixed in `tools/ios-device/applog-decode.mjs` and confirmed by pulling the same phone again. **Off screen, EVERY line is handed over by the `push` that captured it** (alpha.3 reading, bench iPhone 12: an edge-only hand-off saved the lines before the leave and lost the leave's own - LIFECYCLE, WS paused, MLS hand-off, share targets - because the session's leave sequence logs after the edge listener, partly after an await). It runs before any write can take the line from the batch, needs no timer and no listener order, and the sequence-number dedup keeps each hand-off to the lines not yet handed over. **Volume is bounded by the platform, not by a timer**: iOS suspends the WebView seconds after the screen is left, so only a few dozen lines follow an edge (about 100 bytes of JSON overhead each, far from the 1 MiB spill bound). **A refused hand-off is said ONCE per off-screen stretch and stops the per-line hand-off until the next screen edge**: its own error line is captured after an await, and re-offering it would loop against a native side that keeps refusing; the failed record rewinds the handed-over mark to just before its own first line (never above another failed record's rewind), so the next edge offers those lines again. A failure is tied to its stretch (the screen-edge counter at launch): one landing after the screen changed rewinds and is printed at debug, never muting or speaking for the current stretch. **A run with holes (a memory-bound drop inside a re-queued batch) carries `seqs`, one number per line**, and the fold trims it by number, exactly (without it a count that differs from the span skipped the trim and stored the overlap twice); a contiguous record has no `seqs`. **The boot fold orders a session's records by sequence number** (a failed record re-offered later in the file would otherwise be trimmed by a later success's coverage and lose its first lines). **The IndexedDB write is started together with the hand-off, never chained behind its reply** (a frozen IPC must not delay it); the boot fold deduplicates whichever landed. **The fold discards by identity, not by count**: the page gives back the exact lines it read and the native side removes only those, so an append or a bound drop between the read and the discard cannot delete unread records. **PASS of the reading requires the spill file, pulled WITHOUT relaunching, to contain the `[LIFECYCLE]` line stamped at the home press.** |
| Wipe | `wipeDeviceToFactory` calls `discardAppLog()` (empties, closes, stops writing for the process) before the `CanariDB*` prefix delete removes the database; `onversionchange` closes the connection too, so the delete cannot block. A sign-out does NOT clear it: "I was logged out" is exactly the report it must survive. The cost, accepted rather than missed: the next account to sign in on that device can export the previous one's REDACTED lines (8-character id prefixes, times, error kinds). |
| Export | Settings > About > **Save the log**: user-initiated only, through `downloadDecryptedFile` - the browser download on the web, the native save dialog in the app (Android's document picker, written through the provider's own stream, for the reason given in the download rules above - iOS's Files picker, the desktop save panel). The file is `canari-log-<version>-<date>-<time>.txt`, `text/plain;charset=utf-8`. A header gives version, platform class (`android-app`, never the model), export time and UTC offset, line / redacted / dropped counts and the storage state. |

**Why IndexedDB and not a file through the log or fs plugin.** A plugin-log `Webview`/`LogDir`
forward would cost an IPC crossing per line - on Android a JSON `postMessage` - on the hot path,
and only native builds would have it. The IndexedDB record is written from the page with no bridge,
in batches. **Measured write cost** (`appLog.test.ts`, the amplification case): logging 3 MiB writes
exactly the logged characters minus one newline per batch, in `ceil(logged / 32 KiB)` `add`
calls and zero `put`s - an amplification of **1.0** for the log itself, against the MLS state that
is rewritten whole (15 MB on the heavy phone) at every checkpoint. Captured sessions put the
non-debug volume at ~6.5 KB for a cold boot and ~20 KB per active minute (Mi 9T captures,
2026-10-01 and 2026-10-13), so a batch lands roughly once a minute of active use and the ring holds
on the order of 1-2 hours of activity, more for an idle phone. The engine's own overhead (LevelDB
on Chromium, SQLite on WebKit) is NOT measured: no phone was used.

**Redaction - an allowlist where it carries weight, a scrubber around it.** In order: the input is
cut at 1000 characters back to the last space (several patterns rescan from every position of an
unbroken run, so an uncut 32 KB line took MINUTES - measured), control characters become ` | `,
then JWTs, `Bearer`/`Basic` values, URL query strings and fragments (`?[query]`), invitation
tokens (`/join/[token]`), e-mail addresses (`%40` included), the value of any field whose name
ENDS in a secret or prose word once split on camelCase, `_` and `-` (`pin`, `password`, `token`,
`cookie`, `seed`, `cek`, `email`, `phone`, `name`, `title`, `body`, `text`, `content`, ...; `code`
and `key` only after `invite`/`auth`/`private`/`api`/..., so `statusCode` and `conversationKey`
survive) -> `newPin: [redacted]`; a quoted value the payload renderer cut takes the rest of the
line with it, and an unquoted prose value runs to the next FIELD, across a comma. `refresh`
(the cookie and `X-Canari-Refresh`), `sub`, `tel`, `ip`, `lat`/`lng` are secret words; `search`,
`query`, `q`, `alias`, `label`, `filename`, `preview`, `note` are prose words. Two values a
sensitive name may keep: an exception's class (`{"name":"NotAllowedError"}`) and a bare `code` of
1-4 digits (a WebSocket close code). Then a secret word followed by a digit-bearing value with no
`:`/`=` (`pin 482913`, `Invalid PIN 482913`), phone numbers, IPv4 and full IPv6 addresses, a list
of 16+ small integers (a key as `JSON.stringify` writes a byte array; `renderLogPayload` itself now
writes any `ArrayBuffer` view as `[bytes:N]`), the existing 8-character id truncation, base64 runs
of 20+ characters mixing digits and letters (`[key:N]`; a path is judged segment by segment, an
upper-case `CONSTANT_NAME` is not base64), then **every quoted value - `"`, `'` (not an
apostrophe), backtick, curly quotes, guillemets - that does not have an identifier / enum / number
shape, or holds a Capitalised word** (`"[21 chars]"`), the stem of any token ending in a
member-upload extension (`.pdf`, `.jpg`, `.docx`, ... -> `[file].pdf`; the app's own `mls.bin`,
`*.wasm` keep their names), an unbalanced quote's tail, zero-width characters, pictographs and
flags, and **every word holding a non-ASCII letter, combining mark or digit** (`[text]` - French
prose; log lines are English ASCII by rule; the four status marks are kept). The result is capped
at 400 characters.

**Cost** (bun, desktop, 2026-10-13, five representative real lines): 5.2 us per line as first
written, 10.3 us after both reviews of #1819; a phone is slower by an unmeasured factor. The worst
case under the 1000-character cut is about 3-5 ms (an unbroken run of `00` or `x.`). The second
review measured the comma-crossing prose rule at 33 us per line when written as a lookahead inside
`FIELD_RE`'s repetition, so it runs as a separate pass on lines that HAVE a prose field, and the
file-name pass only on lines that contain an upload extension.

**How it was attacked** (second review of #1819): every `console.log/info/warn/error` and
`appendLog` call site of `frontend/src` (1022) and every local `log(...)` wrapper (504) was parsed
with the TypeScript compiler, each interpolation named like a name, a file, a body, an e-mail, a
PIN, a token or a URL was replaced by a hostile value, and the rendered line was redacted; plus 79
hand-written attacks. What still leaked after the fixes is the list below, plus Error messages
whose text a server or a library wrote.

**A CONTENT FIELD IS ITS LENGTH, WHATEVER ITS SHAPE (Mi 9T reading of `v1.2.7-alpha.1`, 2026-10-14).**
`text="ok"`, `text="coucou"` and `text="refuse1-a127"` reached the export: a one-word message has
the shape of an enum, so the quoted-value allowlist kept it. Two causes, both fixed in
`appLogRedact.ts`. (1) The `FIELD_RE` tail of the PRECEDING field (`contact="alice"`) swallowed the
next field's name (` text=`), so `text` was never judged as a field; a tail word now stops where
`word=` / `word:` begins. (2) A prose-keyed value is replaced by `[N chars]` (`"[N chars]"` when it
was quoted) instead of the shape test; the list gained `contact`, `comment`, `draft`, `snippet`,
`excerpt`. The shape allowlist now applies only to values under NON-content keys. The two `text=`
call sites are `useMessaging.svelte.ts` (`handleSendChat`) and `utils/chat/messaging.ts`
(`sendChatMessage`); a new site that interpolates content must use a key of that list.

**What it cannot catch, for the reviewer:** an UNQUOTED ASCII word that is a name
(`Joined channel #bureau`, `<First Last> left`, a path segment `/users/<name>`) - no pattern
separates `bureau` from `ready` - a quoted name written in lower case (`"bureau"`), a byte list
shorter than sixteen, `jean at emse.fr`, and a phone number written with parentheses. The
cotisation roster line logged the admin's search text and now logs its length (second review). The
Settings text says the log removes what Canari RECOGNISES and asks the member to read it before
sending - it no longer promises "no name". The call sites that interpolated names were
changed to log an id, a type or a size: channel join/leave/create, member invite, group rename and
creation, vault and reviewer documents, then (review of #1819, 2026-10-13) the system-message
lines that named the member who renamed, left, excluded or deleted, the discovery and placeholder
lines that quoted a group's name, the 1:1 merge line, and the four `[MEDIA]` lines that quoted the
file's name. A new call site logging a name is a review finding.

### Redacted at write AND at read

**A fix to the redactor protected only what was written after it (Mi 9T reading of
`v1.2.7-alpha.2`, 2026-10-14).** The ring keeps up to 2 MiB of lines, and the export of the
upgraded phone still carried `contact="alice" text="coucou"` and `text="ok"` that `v1.2.7-alpha.1`
had stored before #1839. So `readAppLog` - the ONLY reader of `CanariDBLog`; the export
(`appLogExport.ts`, Settings > About) is its only caller, and nothing else shows, shares or copies
the stored log - passes every line through the SAME `redactLogLine` again on the way out, the
`YYYY-MM-DD HH:MM:SS.mmm L ` stamp and level left as they are. One function, two call sites; no
second implementation. What it redacted at read is added to the header's count and said once
(`[APPLOG] N values redacted at read, in M lines an older build stored`) - which, the pass being
idempotent, only a line an older build stored can trigger. **The pass yields** to the main thread
(`yieldToMainThread`) every 250 lines, by COUNT, never by a clock: a full 2 MiB ring is ~5000
lines, ~125 ms on desktop and 1-3 s estimated on a phone in one synchronous pass (review of #1861).

**That requires `redactLogLine` to be IDEMPOTENT**: a line it returned comes back identical with
zero redactions, so a line this build stored costs the read nothing and is never re-marked
(`"[5 chars]"` must not become `"[9 chars]"`). Four things broke that and were fixed: a field whose
value is already `[redacted]` / `[N chars]` / `"[N chars]"` is kept uncounted - a CONTENT field
only when that marker is its WHOLE value, with no word after it, since a member can type
`[3 chars] my message` and the first pass must not keep it; a replacement that
equals its match (`?[query]`, an already closed `"[cut]`) is not counted; the 400-character cap
cuts at a space OUTSIDE any quote or bracket, so it ends between whole tokens, and a line already
carrying its `… (N chars)` suffix is redacted without it and gets it back unchanged - a cut inside
a marker (`name: [11 ch… (1140 chars)`) used to be read by the next pass as a new value, so EVERY
export re-counted this build's own capped lines and logged a false `[APPLOG]` claim. Only a suffix
the cap can have written counts as one (N from 401 to 9999, no leading zero), because its number is
put back VERBATIM: a member's `… (0612345678 chars)` kept a phone number the line-wide pass would
have redacted. A member who types a plausible one (`text: … (4829 chars)`) still keeps those four
digits - a residual accepted, not closed; and a NON-sensitive field
whose bare value starts another field (`handleSendChat: contact="[5 chars]"`) is resumed at that
field instead of giving `handleSendChat` the value `contact="[5` - a SENSITIVE name still swallows
such a value whole, or `text=a="ok" my message` would hand the message to the harmless inner
field. Both shapes were found by a differential fuzz against the previous redactor (review of
#1861). The `[SEND]` lines also JSON-quote the text: hand-written `text="${text}"` let a `"` the
member typed close the quote, and the words after it stayed as plain log words - at write AND at
read, since a stored line of that shape no longer says where the value ended. Pinned by
`appLogRedact.test.ts` (every hostile case and the content cases, passed twice) and
`appLog.test.ts` (an old-format record written straight into IndexedDB comes out redacted;
removing the read-side call fails it; a line this build stored, capped or not, never fires the
`[APPLOG]` line; a 751-line ring yields exactly three times). Each was mutation-checked.

**The stored records are NOT rewritten in place.** A rewrite would be a `put` over records the
writer's amplification test pins at zero, and it would buy nothing: the read-side pass already
covers every line, and it also covers whatever a FUTURE rule change finds in lines stored today.

### A line lost at a record seam is counted, not inferred (1.8.4)

**The question.** In the iPhone ring pulled on 2026-11-26 the line naming a sweep's cause was absent
while the pass's own line was present, with a record seam at that exact spot. The audit of
`appLog.ts` found no defect (a batch is one record, a failed write re-queues its lines in front of the
ones that arrived, the only silent drops are the memory bound and the capture re-entrancy guard, both
counted in the header) - but nothing PROVED it, and a pulled ring did not carry the counters.

**The proof, in the ring.** Every line gets a sequence number when it is captured (per session, from 1,
kept through a re-queue); every record stores its `session`, `firstSeq`, `lastSeq` and `droppedFront` (the
numbers the memory bound dropped from its front). `readAppLog` compares each record with the HIGHEST
number an earlier record of THE SAME session reached (two tabs interleave; an older build's record has no
numbers and is skipped) and `countSeamGaps` counts what is missing, minus what `droppedFront` explains:
`G` is the UNEXPLAINED loss only, and a memory-bound drop (counted in `D`) is not in it. A number stored
twice is counted as overlap. The export header says it: `# N lines - ... - D lines dropped - G lines
missing at a record seam - O lines stored twice`, or `record seams not measured` when the records were
not read (no storage, a discarded log, a failed read). A non-zero `G` is also ONE `[APPLOG]` warning per
gap, keyed durably by the record's key (`canari_applog_gaps_said`), so an export never repeats it. A
seam that loses lines with `D` at 0 is a defect of the writer, and the next iPhone pull now says which it was.

Tests (`appLog.test.ts`): the pure seam rule, the high-water mark (1-10, 5-7, 11-12 is no hole), the front-drop subtraction, a record removed from the middle reported once and not again, a re-queued failed write, a memory drop, ring eviction, two sessions interleaved, and `null` when not read. Closed 2026-12-11 (a many-trips soak test, mutation-proved).

### The push service's lines in the in-app log (2026-11-04)

**The log above is the WebView's console, and the Android push service is not in it.** The FCM
service (`CanariFirebaseMessagingService`, tag `CanariFCM`) usually runs with no WebView alive and
logs through `android.util.Log`, so every line that says why a salon banner went up blind
("Quelqu'un" / "Nouveau message dans #salon") lived in logcat only - a tester's exported log could not
classify their own notifications. The Android counterpart of the iOS extension's `[NSE_OUTCOME]`
lines (`nseOutcomes.ts`):

| Part | Decision |
| --- | --- |
| Source | The service imports `FcmLog as Log` (`NativePushLog.kt`): same signatures, and every `w`, `e` and `println` at WARN or above ALSO goes to `NativePushLog.record`. No call site was rewritten. Debug and info stay in logcat, as the in-app log keeps no debug. |
| Line | `NativePushLogLine`: the service's own instant in the in-app log's stamp shape, `W`/`E`, the tag, the message, an exception named by its CLASS (never its message or stack), on one line. |
| Storage | `commands/native_push_log.rs`, through JNI `nativeAppendPushLog`: `native_push_log.txt` in the app data directory, rotated to `native_push_log.1.txt` past **32 KiB** - the pair never exceeds 64 KiB (the recorded INFO lines have their own pair, below). Lines are cut at 400 characters. One in-process mutex orders every append against every take (the service and the WebView share one Android process), so no line is lost between a read and a removal. |
| Into the log | `take_native_push_log` (empty off Android) hands the lines over, oldest first, and removes them; `drainNativePushLog` (`nativePushLog.ts`) writes each as `[NATIVE_PUSH] <line>` through `appendLog`, plus one count line - at login, at every resume, and **at the top of `exportAppLog`, before `readAppLog`**, so an export carries what the service said since the last resume. That is the one hook in the export: what the file CONTAINS, never how it is shared. |
| Privacy | Through `appendLog`, so through the console wrapper and `redactLogLine` like every other line: the lines leave the device under the in-app log's rules (8-character id prefixes, no secrets, no prose values). The service never logs message text; the file itself is app-private and plain, like logcat. |
| Failure | A writer that cannot write says so ONCE to logcat (`NativePushLog`: `the push service's lines are NOT reaching the in-app log`), never through `FcmLog`, so it cannot recurse. A take that cannot read or remove a generation says so and leaves it for the next take. |

**One INFO line is recorded on purpose: how each visible message push ended (2026-11-20).** A
full-mode, high-priority push reached a Pixel, was cached (the reopen's `FCM_CACHE` pre-inject listed
it), and no notification was seen - and nothing in the export could say why, because every way a
message push ends without a visible banner was a logcat `Log.d`. Nor does `manager.notify` check the
app's switch or the channel's importance, so "posted" and "posted, then dropped by the OS" looked the
same. Now each of the ends below records exactly ONE line:

```
I CanariFCM: [PUSH_SHOW] outcome=<token> conv=<g:8 | ch:8 | ?> channel=<id | ?> os: <not read | enabled=<bool> paused=<bool> importance=<none|min|low|default|high> dnd=<all|priority|none|alarms> bucket=<active|working_set|frequent|rare|restricted> powerSave=<bool>[ -> the OS drops it]>[ why: <reason>]
```

| Where it ends | Outcome |
| --- | --- |
| `showMessageNotification`, whichever trigger reached it (MLS push, salon push, WebSocket frame, reaction) | `posted`, `posted-silent-call`, `redrawn` (a supersede: a blind banner's decrypted redraw), `suppressed-foreground`, `suppressed-shade-mark`. `already-in-shade` (the second trigger of one message refreshing its line) and `suppressed-already-alerted` (a later trigger of a message already announced) are decided too but stay in logcat: the log already carries that message's post, and a second line would spend the budget on nothing. `threw` - an ERROR - when an exception escaped the locked post section. It does NOT prove nothing was posted: the record writes after `postToShade` are inside the section, so a `threw` may follow a banner that already reached the shade. |
| `dispatchPush`'s foreground guard, for a visible `message`, `channel` or reaction push | `suppressed-foreground-guard`, `why: type=<type> reaction=<bool>` |
| `onWakePush`'s foreground guard, for a visible wake | `suppressed-foreground-wake` (a wake names no conversation: `conv=?`) |
| The decrypt yielded to the foreground engine, which holds the frame | `yielded` |
| The member's level withholds it (`NotificationLevelGate`) - the message IS cached | `withheld-level`, `why: cached=<bool> <the gate's reason>` |
| Refused for good while the real banner is already up | `refused-covered` |
| Already read on another device ([read-elsewhere](../services/social-service.md)): before the build, or at the post itself under `READ_ELSEWHERE`'s lock | `suppressed-read-elsewhere`, `why: early` or `why: at-post` |
| A campus trend for a post this device already displayed ([engagement](../engagement.md#a-campus-trend-for-a-post-this-device-already-displayed-shows-nothing-2026-11-24)): nothing shown, no post id in the line | `suppressed-seen-trend`, `why: seen-trend` |

**The read-elsewhere decisions record the same line (2026-11-21)**, so a banner that went - or
stayed - is explained as well as one that never came. Each is one outcome of `ReadElsewhereMarks`,
mapped one to one by `PushShowOutcome.of`. The three `*-none` outcomes found no banner to touch,
which is how every read by this device's OWN account ends (a silent push from self, its own
watermark over the WebSocket, a salon read): over a desktop afternoon they would rotate the useful
lines out, so they stay in logcat.

| Decision | Outcomes |
| --- | --- |
| A read on another device (`recordThenCancel`, `ReadOutcome`) | `read-no-banner`, `read-cancelled`, `read-held`, `read-pending-only`, `read-unread` |
| A dismissal with no mark (`withdraw`, `Withdrawal`) | `withdraw-none`, `withdraw-kept-pending-reply`, `withdraw-cancelled`, `withdraw-held` |
| A reply delivered by a drain, or answered inline (`replyDelivered` / `answerReply`, `Delivery`) | `delivery-none`, `delivery-cancelled`, `delivery-reposted`, `delivery-not-rebuilt`, `delivery-kept-until-read`, with `why: by=reply-delivered` or `why: by=answer-reply` |
| `holdsDirectReply` (Android 15+: the platform holds a banner answered inline) | its `true` answer IS the `read-held`, `withdraw-held` and `delivery-kept-until-read` outcomes; for a post it rides on the post's line as `why: heldByReply=true`. Its failure branch is already an ERROR. |

**The owner's case, read on a release build (#3912; Mi 9T, `1.7.3-alpha.1`, sitting r173a2,
2026-11-21): PASS.** A DM, the app in the FOREGROUND on another conversation: the WebSocket
`read_watermark` path alone removed the banner about 1.4 s after the read on the web, and no FCM push
arrived within about 2 minutes. A salon: the WebSocket `channel.read` removed it 12 ms before the FCM
`channel_read`, which then found nothing to cancel.

**Recorded once the lock is released.** These decisions, and the end of the post section of
`showMessageNotification`, are taken under `READ_ELSEWHERE.lock`; the OS reads behind a record are
binder calls, so the outcome is kept in a local and recorded in a `finally` after the lock - never
under it. **And the OS is read only for a recorded post** (`PushShowOutcome.readsOs`): the state
decides nothing for a decision that posts nothing, so those lines say `os: not read` and spend no
binder call - including the early ends of `showMessageNotification` that run under
`GENERIC_BANNERS_LOCK` or `REACTION_POST_LOCK`. A post's own record still runs under those two when
its caller holds them, beside the `notify` binder call they already span. A post's line reads the
channel it went out ON: a banner held after an inline answer keeps its own (`postChannel`), so a
mention posted onto a held banner is not judged by the mentions channel.

**What a missing line now proves.** An MLS message that is in `FCM_CACHE` with no `[PUSH_SHOW]` line
for its conversation means the process died between the cache write and the show decision, or an
exception escaped before the show decision was reached (its caller logs it): in `handleMlsFrame` the
two cache writes are followed only by `withheld-level`, `refused-covered` or the show decision, and
each records. An exception inside the locked post section is not silent: its `finally` records
`threw`. **Two kinds of push leave no line, on purpose**: a SILENT frame
(a commit, a receipt, a key frame - nothing was to be announced), and a conversation muted at
`none`, which the server sends silent. The ends in the table are the ones covered; a visible push
that stops anywhere else (a signed-out device, a frame with nothing to render) is not claimed here.

| Part | Decision |
| --- | --- |
| Outcomes | `PushShowOutcome.kt`, pure, pinned by `PushShowOutcomeTest` in `android-tests`. |
| Conversation | `ConversationRef.of` - the one scheme every service log line uses since #3912: `ch:` and 8 characters of a salon's own id (`channel_` stripped first, or every salon read `channel_`), `g:` and 8 of an MLS conversation. The incoming-message lines (`onMessageReceived`, `thread:`, `showNotification:`, `type=channel`, `channel_read`, `handleChannelMessage`, `postChannelNotification`) and the outbox's `sent` line go through it too, so a `[PUSH_SHOW]` line and the lines around it name a conversation alike. So do the WARN/ERROR lines that reach the in-app log with a conversation or salon id (the welcome, catch-up, seed-frame, blind-banner and salon-read lines); a salon named by its bare id goes through `ConversationRef.ofSalon`, which equals `of("channel_" + id)` for a well-formed id only - non-empty and not itself carrying the `channel_` prefix (an empty one reads `?` where `of` reads `ch:`, a prefixed one is stripped once where `of` keeps the second prefix). |
| OS state | Read at the decision (`recordShowOutcome`): `areNotificationsEnabled`, `areNotificationsPaused` (the app suspended), the importance of the channel it posts on - the CONVERSATION's own channel when its shortcut has one (`getNotificationChannel(channel, shortcutId)`, API 30+), since a member can silence one conversation alone - the DND interruption filter, `UsageStatsManager.appStandbyBucket` (a `rare` or `restricted` bucket defers high-priority FCM) and `PowerManager.isPowerSaveMode`. A field the platform would not answer is `?`, never guessed. |
| Level | **INFO by design, through `FcmLog.iRecorded`**, the one deliberate path past the W/E gate (`NativePushLog.recordInfo`): a plain `Log.i` still stays in logcat, and no WARN is spent on an end that accuses nothing. **WARN** - with ` -> the OS drops it` - exactly when the decision posted and the app's notifications are off, paused, or the channel is blocked (`NONE`). A `LOW` channel still shows it, quietly: the member's choice, reported in `importance=` and not accused. |
| Budget | **Its own pair of files**, `native_push_info.txt` / `native_push_info.1.txt`, with the same 32 KiB rotation (`Stream::Info` in `native_push_log.rs`, JNI `nativeAppendPushLog(..., info)`). Many ordinary INFO lines in the WARN/ERROR pair would rotate the warnings out whole; in their own pair they never can. A take merges the two streams by the service's stamp. Pinned by `info_lines_never_evict_a_warning`. |
| Wiring | `pushShowOutcome.test.ts` reads the code (comments stripped): every `return` of `showMessageNotification` (`?: return` and `-> return` counted) is preceded by its own `recordShowOutcome` or, inside the locked section, its own `ended = ...` that the `finally` records - and the counts match; each earlier end above records once before its return; `cancelConversationNotification`, `replyDelivered` and `answerReplyNotification` record their decision outside the lock. A builder that throws inside the locked section records `threw` (ERROR) - possibly after its post reached the shade, since the record writes that follow `postToShade` are inside the section; one that throws before it records nothing - its caller's WARN says so. |
| Content | An outcome token, an 8-character id prefix, a channel id, platform constants by name, and a system-worded reason; never message text, never a name. The line passes `redactLogLine` unchanged (pinned). `drainNativePushLog`'s count line counts `info=` beside `errors=` and `warnings=`. |

## The app owns which URLs its own WebView may load

**A URL `http::Uri` cannot parse used to abort the whole process, and nothing on either side of the
bridge could catch it.** Wry's Android client keeps the last URL the WebView STARTED loading
(`RustWebViewClient.onPageStarted` sets `currentUrl`) and hands it to every subsequent IPC message
as that request's URI - `Request::builder().uri(url).body(body).unwrap()`, wry-0.55.1
`android/binding.rs:397`. `http::Uri` accepts origin-form, authority-form and
`scheme://authority/path`, and nothing else, so a `scheme:/path` with no authority makes the builder
error and that `unwrap()` panic. It panics inside `Java_fr_emse_canari_Rust_ipc`, an `extern "C"`
frame, and a panic that cannot unwind is an abort: SIGABRT, the activity force-finished, the
sandboxed renderer dead with it. No JS error, no `svelte:boundary`, nothing any gate here compiles
for. Measured on A1 on 2026-09-14 (build `7fea1bb42`, LineageOS 23.2 / Android 11, arm64): the app
vanished every time, and **what the IPC carried was irrelevant - once such a URL has been started,
the NEXT IPC kills the app.**

**So the navigation is refused before the WebView starts it.** `mobile::navigation::webview_may_load`
is wired into the mobile window's `on_navigation` in `lib.rs`; returning `false` there makes
Android's `shouldOverrideUrlLoading` return `true`, `onPageStarted` never fires, and `currentUrl`
never becomes the value that kills the process. The predicate is the invariant itself - can
`http::Uri` still parse this - rather than a scheme allowlist, because an allowlist would be a
second hand-kept copy of a rule `http::Uri` already states. Everything the app legitimately loads
passes: `http://tauri.localhost/...` (Android's asset loader), `tauri://localhost/...` (iOS), any
`https://`, and `about:blank`, which is wry's own initial value. `blob:`, `data:` and `file:` are
refused, and each of those would have aborted the app for the same reason - nothing here navigates
to one, since a Tauri download goes through the native save dialog and an object URL behind an
`<img>` reaches `shouldInterceptRequest`, never `shouldOverrideUrlLoading`.

**Two things this does NOT claim.** It is not the upstream fix - a boundary that cannot unwind owes
a `Result`, and `wry` 0.56.1 (tauri-apps/wry#1772, in the 0.57.0 changelog: *"Don't panic in the IPC
handler when the webview's current document URL is not a valid `http::Uri`"*) provides one. The app
has built against it since tauri 2.12.1 / `wry 0.57.0` (2026-10-08, with `tao 0.37.1`, whose own
`handle_intent` carries the `getType()` null guard this repo used to vendor as `patches/tao`), so the
predicate is now defence in depth for the same input rather than the only thing standing in front of
the abort; it is kept because it also keeps `currentUrl` from ever holding a value the IPC would then
have to drop.
And it is not airtight: `tauri-runtime-wry` parses the string into a `url::Url` before calling the
handler and **allows the navigation outright when that parse fails** (`unwrap_or(true)`, its
lib.rs:4898). `url::Url` accepts far more than `http::Uri` does - every case in the module's tests
parses, the killer included - and Android always hands over an absolute `request.url.toString()`,
so the residue is narrow. It is still a residue, and it closes with the `wry` bump, not here.

**The JS side is intent, not the guarantee.** `shouldOpenExternalHref` returns true only for
`http/https/mailto/tel/webcal`, so an unknown scheme is neither opened outside nor refused: it falls
through to default navigation *inside* the WebView. Nothing renders such an href today - every href
from user content goes through `messageDisplay.ts`, which emits `https://` only - but that is a
property of the renderers, not of that function, which is exactly why the guarantee lives in Rust.

## What the app claims over `canari.emse.fr` (and the legacy `canari-emse.fr`)

Tapping an `https://canari.emse.fr/…` link (or one on the legacy `canari-emse.fr`, which `MOBILE_APP_LINK_HOSTS` still claims) on a phone with the app installed opens the **app**, not
the browser, for every path the app claims. The claim is one decision carried in three files that no
compiler compares:

| File | Platform | Says |
|---|---|---|
| `lib/mobile/appSiteAssociation.ts` → `MOBILE_UNIVERSAL_LINK_PATHS` | iOS | The served `apple-app-site-association`. **Canonical.** |
| `src-tauri/tauri.conf.json` → `plugins.deep-link.mobile` | Android | Source of the generated intent-filter |
| `gen/android/…/AndroidManifest.xml` | Android | What is actually compiled into the APK |

**A path restriction written for iOS has no effect on Android.** The two platforms express the claim
in different places, and `assetlinks.json` - Android's half of the verification - has no notion of a
path at all: on Android the filtering can only live in the intent-filter. That is not a detail of
this codebase, it is how the two systems differ, and it is why the lists must be generated rather
than maintained side by side. `androidAppLinkPaths()` does the translation (`/x/*` → `pathPrefix`,
anything else → exact `path`; Android has no negation, so what is not listed is simply not claimed)
and `appSiteAssociation.test.ts` fails when any of the three drifts.

**A host with no path attribute claims the entire host.** Android shipped exactly that, so the app
captured `/auth/callback?code=…&state=…` - the OIDC redirect belonging to whichever browser had
started the login. The browser never completed its round trip and returned to the login page, on
every retry; only phones with the app installed were affected, and only in browsers that honour App
Links, which is why it read as "some people, some browsers". Never widen this claim to a bare host,
and never add a path here without asking whether a *browser* is waiting for it.

**Verify the claim, do not assume it.** `adb shell pm get-app-links fr.emse.canari` reports the
verification state on a device, and Google's Digital Asset Links API answers for the served file:

```
https://digitalassetlinks.googleapis.com/v1/statements:list
  ?source.web.site=https://canari.emse.fr&relation=delegate_permission/common.handle_all_urls
```

Both association files are prerendered by SvelteKit (`routes/.well-known/`) and served by nginx from
`build/.well-known/`, so they follow the ordinary deploy - see [`seo.md`](seo.md) for that pipeline.

### Leaving an in-app browser for the app

**A Canari link sent in Messenger, Facebook or Instagram opens as a web page even with the app
installed** (user, 2026-09-28), and nothing above is at fault: the claim is served and verified on
both names. Those apps never hand a tapped link to the system - they load it in their own WebView -
so neither an App Link nor a Universal Link is ever consulted. No server setting reaches that.

**Since 2026-11-25 such a browser gets nothing of the app** (owner decision): every page request
from Messenger, Facebook, Instagram or Threads is answered with one blocking page that leaves for
the real browser, or for the app - [leaving-in-app-browsers](leaving-in-app-browsers.md) is the
mechanism, shared with every site of the ecosystem. What stays here is the two doors into the app,
which that page and the login page's "Ouvrir dans l'application" (`loginOpenInAppOffer`,
`lib/mobile/openInApp.ts`) use:

| System | Door | Without the app |
|---|---|---|
| Android, from the in-app browser | `intent://<host><path>?<query>#Intent;scheme=https;action=android.intent.action.VIEW;category=android.intent.category.BROWSABLE;end` - no package: Android's own resolution opens the app when its verified App Link claims the page | the default browser |
| Android, from the login page | the same with `package=fr.emse.canari;S.browser_fallback_url=<Play>` - resolved against the EXISTING https App Link filter, so nothing native changes | the Play listing, by the intent's own fallback |
| iOS | `fr.emse.canari://open?url=<page>` - the scheme is registered with no host filter (the plugin writes `CFBundleURLSchemes` only), so nothing native changes either. A TAPPED button only (`iosAppOpenHref`): the in-app browser's automatic exit goes to Safari | nothing happens; the login page carries the App Store link |

An app door is offered only for a page the app claims: a host of `MOBILE_APP_LINK_HOSTS` - not every
Canari name, since an intent naming the package matches only the filter and `dev.canari-emse.fr` is
in none - and a path of `MOBILE_UNIVERSAL_LINK_PATHS` (`isClaimedAppLinkPath`).

**Behind the login.** A visitor with no Canari session lands on `/login?returnTo=<path>`, which is
not claimed. The door is built for `returnTo`, resolved against the site's origin and held to the
same two tests, so a `returnTo` naming another host offers nothing.

**`fr.emse.canari://open` opens only what an App Link could.** Anyone can write that URL, so
`openClaimedAppLink` (`utils/appLinkNavigation.ts`, used by `hooks.client.ts` for both doors)
applies the claim test the system applies before delivering a link; `/auth/callback` in particular
is refused, for the reason the paragraph on bare hosts above gives.

The page's `#fragment` does not travel on Android - an intent URL uses the fragment for its own
parameters. **On iOS the `open` handler is in every store build since `v0.18.28`, and it works only
on a RUNNING app**: from `v1.2.0` to the fix of 2026-10-14 a tap that had to launch the app opened it
on the feed instead of the page ([below](#a-cold-start-on-the-scene-lifecycle-lost-its-link)).
Whether Messenger, Instagram, Facebook and Threads hand a tapped `fr.emse.canari://` or an
`intent:` to the system at all is the owner's reading ([leaving-in-app-browsers](leaving-in-app-browsers.md#4-the-phone-readings-closed-by-the-owner-2026-12-07)):
no bench phone carries a Meta app.

### How a deep link actually reaches the app - two paths, only one of them gated

Every deep link (`fr.emse.canari://chat/<groupId>`, the OIDC callback, a Stripe return, an App Link)
enters through `hooks.client.ts`, but **by one of two mechanisms depending on whether the app was
already running**, and they do not have the same failure modes:

| The app was… | Mechanism | Needs a capability grant |
|---|---|---|
| running (foreground or backgrounded) | `onOpenUrl` - an event channel the Rust side registers | **no** |
| closed | `getCurrent()` - a plugin **command** | **yes** (`deep-link:default`) |

`deep-link` was absent from `capabilities/default.json` entirely, so `getCurrent()` rejected with
`deep-link.get_current not allowed` on every launch and every cold-start deep link was lost:
tapping a message notification with the app closed opened Canari on the default route and left it
there (WP-DEEPLINK-1, fixed `916ed696`). **A plugin declared in `Cargo.toml` and configured in
`tauri.conf.json` is still granted nothing** - see
[`development.md`](../development.md#contracts-the-compiler-does-not-check), and
`tauriCapabilities.test.ts`, which now fails on the gap.

Two consequences worth carrying:

- **The warm path passing says nothing about the cold one.** Anyone checking a deep link has just
  used the app, so they check the ungated path. `check H` in
  [`device-verification.md`](../device-verification.md) must be run **twice** - backgrounded and from
  a killed process - and that is why NOTIF-7 does.
- **This is not platform-specific.** One capability file, one `hooks.client.ts`: iOS was equally
  affected and has never been checked on hardware.

**EVERY LINK WAITS FOR THE ROUTER, IN ONE PLACE** (`processAppLinks`, `$lib/mobile/appLinkRouter.ts`,
2026-11-25). A cold-start tap delivers its link before SvelteKit's first navigation has settled; a
`goto` then threw `Cannot read properties of null (reading 'pathname')` (the client's current URL is
still null) and a tap on the agenda or the moderation queue landed nowhere - the chat branch survived
only because it publishes a target and lets a mounted effect route it. The router now routes nothing
before `routerReady`, which the root layout resolves in its first `afterNavigate`: the same wait the
iOS tap drain makes, for every branch. Test: `appLinkRouter.test.ts`.

**OUR OWN SCHEME IS PARSED FROM THE STRING, NEVER BY THE ENGINE** (`parseOwnLink`,
`$lib/mobile/ownSchemeLink.ts`, 2026-12-12). Sign-in on the Android 15 emulator was refused although
the callback reached the app: the log read `Parsed URL protocol: fr.emse.canari: host:` (empty) and
the link went to the unknown-host branch. Measured through the devtools forward: the emulator
image's System WebView is Chromium 124, where `new URL('fr.emse.canari://callback/x?code=1')` gives
host `""` and pathname `//callback/x` (a non-special scheme's host is not parsed); the bench phone's
newer WebView parses an opaque host, so the same code worked there. The earlier `normalizeAppLink`
(three slashes to two) could not help, the string was already the two-slash form. Now every consumer
(the host tables in `appLinkRouter`, `appRouteForDeepLink`, `proposalQueueAssociationId`,
`chatTargetOfLink`, `bannerRouteKey`, `describeDeepLink`) reads one `{name, pathname, search}` split
from the string, for any run of slashes; only http(s) links go through `new URL`. Test:
`appLinkRouter.test.ts` stubs `URL` as that engine, and fails if the router reads the host from it.

The diagnosis is cheap when a cold start misbehaves, because each hop logs separately: the OS prints
`START ... act=android.intent.action.VIEW dat=fr.emse.canari://chat/...`, the WebView prints
`[hooks] Deep-link listener registered`, the handoff prints `[hooks] Processing URL`, and the product
prints `[notifNav] deep link received`. The first absent line names the broken hop.

#### A cold start on the scene lifecycle lost its link

**Since `v1.2.0` (tauri 2.12, tao 0.37, #1609) every link that LAUNCHED the iOS app was lost**: the
app opened on its default page. Measured on the iPhone 12 (iOS 27.0.1, TestFlight `1.2.3-alpha.5`,
2026-10-14), each opened with `ios.mjs url` once with the app running and once after
`ios.mjs terminate`:

| link | app running | app killed |
| --- | --- | --- |
| `fr.emse.canari://open?url=https://canari.emse.fr/notifications` | lands on `/notifications` | lands on the feed, behind the PIN |
| `fr.emse.canari://post/<all-zero uuid>` (positive control, `PASS` cold on 1.0.3 on 2026-10-05) | - | lands on the feed, behind the PIN |

The same JavaScript on the Mi 9T (`v1.2.7`, Android) opens `/posts/<id>` cold, read over CDP, so the
loss is below the WebView. The cause is in tao: 0.37 answers
`application:configurationForConnectingSceneSession:` for every app, so UIKit runs Canari on the
SCENE lifecycle although `Info.plist` declares no scene manifest (the syslog shows the
`UIWindowScene`). On that lifecycle a launching link is delivered ONCE, in the connection options of
`scene:willConnectToSession:options:` (`URLContexts`, and `userActivities` for a Universal Link), and
`TaoSceneDelegate` ignores them - so no `RunEvent::Opened`, and `getCurrent()` answers null. tao 0.35
answered that configuration only for a multi-scene plist, which kept the app on the classic
lifecycle, where `application:openURL:options:` carried the link. tao's `dev` branch still ignores
the options.

`canari_ios.mm` wraps `TaoSceneDelegate`'s `willConnect` (`CanariInstallSceneLaunchUrlHook`): tao's
own method runs first (it gives the scene its window; the event loop is already up, because with no
scene manifest tao runs `on_app_ready()` from `didFinishLaunching`), then the
options go to the two methods tao implements for a RUNNING app, `scene:openURLContexts:` and
`scene:continueUserActivity:`. It is installed on `UIApplicationDidFinishLaunchingNotification` with
`queue:nil`: tao registers the class inside `ffi::start_app()`, and the first scene connects right
after that notification - the APNs hook, which is queued, already runs only 1 ms before the scene's
first line in the syslog. `iosSceneLaunchUrl.test.ts` pins the shape, because nothing compiles the
file on a workstation. **It is native, so it ships only with a store build**, and its proof is
`[CanariDeepLink] scene connected with 1 launch url(s)` in the syslog of a cold launch, then the
target page behind the PIN.

#### A reload used to replay the launch link, and the guard's LIFETIME is the fix (WP-RELOAD-DL-1)

`getCurrent()` answers "the last deep link this PROCESS was handed", not "the app was just started by
one" - the Rust plugin holds it for the life of the process - so the four cold-start re-reads
(immediately, then 250/750/2000 ms) must be deduplicated. The guard was a module variable, which a
WebView reload wipes, so a reload replayed a launch url fifteen minutes old and yanked the user into
whatever it pointed at. `$lib/mobile/deepLinkClaims.ts` moved it to `sessionStorage`, whose lifetime
is the WebView's (on Android a recreated activity makes a NEW WebView inside the SAME process, so there the process-scoped claim below decides): **"module variable" is a LIFETIME, not a detail, and it must be chosen
against the event the state has to survive.**

**Verified on hardware 2026-08-11**, with the reproduction kept because it is what makes the pass
mean anything:

| step | result |
| --- | --- |
| cold start through `fr.emse.canari://post/<id>` (positive control) | route `/posts/<id>`, claim set - the link WAS consumed |
| park on `/posts`, full load, then `location.reload()` | still `/posts`, claim intact - **PASS** |
| delete the claim key, reload again (negative control) | back on `/posts/<id>` - **the defect, on demand** |

The negative control is the point: "the app stayed put" is also what a build with deep links entirely
dead would produce, and the third row proves the claim is the thing holding the line. The target is
an all-zero UUID matching no post - `/posts/<unknown>` stays on its route and renders "Publication
introuvable", so the assertion is about ROUTING and touches nobody's data.

#### A failed leave checkpoint refuses the background writers (2026-12-24)

A leave whose checkpoint FAILED (a seal or a write refused) still releases the foreground guard
(`runLeave`: holding it would strand delivery), over a live manager whose ratchet is ahead of `mls.bin`.
`concurrency.rs` keeps a process-global atomic mirror of that fact (`live_manager_ahead_of_file`): raised
where the failed write re-raises the manager's own flag, AND COPIED FROM THE MANAGER'S OWN FLAG AT THE
RELEASE ITSELF (`release_foreground_over`, called by `pause_mls_foreground`, the manager mutex only, set
BEFORE the guard drops). The second is what covers a checkpoint that failed BEFORE its export (the page's
`rows` refusal, a poisoned manager lock, `save_state`): none of them attempted a write, so none raised
the mirror, yet the manager is ahead - and iOS, which reads the same mirror, is covered by the same line
(review of the pull request, 2026-12-24). Lowered by a write that lands, by a resume reload that installs
the file and by the end of the session - an atomic, never a lock, because `mls_bin_write_lock` ranks after
the manager mutex. `background_write_mls_bin_compare_and_swap` refuses
under the write lock, typed `BackgroundWriteRefused::LiveAhead` (the Welcome writer answers its token
`foreground-active`), and the iOS route reads the same fact (`canari_ios_foreground_guard_holds`), so a
quick reply goes to the page. The resume's `live-ahead` persist is what frees it. Chosen over a flag in
`mls-core`: the shared crate keeps no process state.

#### One notification delegate, and a tap that waits for the page (2026-11-01)

**Measured on `v1.5.4-alpha.1` (iPhone 12, TestFlight build 100500401).** A tap on a push banner opened
the conversation with the app in the FOREGROUND, resumed the previous page from the BACKGROUND, and
cold-started onto the feed from a KILLED app. In both failures iOS logged `Received response ...
UNNotificationDefaultActionIdentifier` then `Reply (error: empty-response)`; the app never logged
`[CanariPush] notification tap`, and logged `[CanariDeepLink] scene connected with 0 launch url(s)`. iOS
also logged `Received response 7 for willPresentNotification` - 7 is badge|sound|alert, the answer of
`tauri-plugin-notification`'s handler.

**The cause, read from the code.** `UNUserNotificationCenter.delegate` is ONE weak slot and its last
writer owns it. `CanariPushSetup` writes it from `canari_ios_bootstrap()` in `main()`; then
`ffi::start_app()` builds the Tauri app, whose plugin setup calls `register_ios_plugin` ->
`init_plugin_notification()` -> `NotificationPlugin.init` -> `NotificationManager.init()`, which
writes `center.delegate = self` (`tauri-plugin-notification` 2.7.0, `ios/Sources/NotificationManager.swift`).
That runs before `UIApplicationMain`, so before any notification is delivered, on every launch. The
manager's `didReceive` forwards a response to its handler only when the trigger is NOT a
`UNPushNotificationTrigger`; for a remote push it calls `completionHandler()` and nothing else. So
`CanariNotificationDelegate` never ran on a phone - not its tap, not its reply and mark-as-read
actions. The foreground PASS was the page's own path: a message arriving over the socket is posted
by the page through the plugin (`useNotifications.svelte.ts`), and its tap comes back through the
plugin's `actionPerformed` to `onAction`.

**The fix: one delegate, taken back with public API.** `CanariPushSetup` still sets Canari's delegate
from `main()`. In the `UIApplicationDidFinishLaunching` observer, `CanariTakeNotificationDelegate`
reads `center.delegate`. Every plugin has registered by then, and iOS delivers a cold start's
response after that point. If the slot is not Canari's, the function keeps the holder (weakly) as
the FORWARD TARGET, says at INFO who held it, and sets Canari's delegate again.
`CanariCheckNotificationDelegate` accuses, at ERROR, a slot Canari does not hold at every
`didBecomeActive`, which is the moment before a background tap is delivered. That check catches a
writer later than the launch. It is an event, never a poll. (The first version replaced
`-[UNUserNotificationCenter setDelegate:]` instead; the review of #2843 dropped that replacement.
The SLOT is taken with public API, but the fix is not swizzle-free: one method of
`UNUserNotificationCenter` IS replaced, `addNotificationRequest:withCompletionHandler:`, below.)

**Who answers a notification is decided by its POSTER** (`CanariNotificationPosterOf`, read from the
request):

- **Remote push** (`UNPushNotificationTrigger`): Canari's.
- **The Share Extension's banner:** Canari's.
- **`canari_push.mm`'s own local notifications** (`canari-<n>` or a UUID): Canari's.
- **A decimal identifier the plugin posted IN THIS PROCESS:** the plugin's. The plugin always writes
  `"\(notification.id)"` as the identifier. Both callbacks hand it to the forward target, so the
  page's `onAction` path is unchanged.

**The plugin's memory, mirrored rather than guessed.** The plugin answers from what it saved in memory
when posting, and it force-unwraps that entry (`notificationsMap[request.identifier]!`, in both
`willPresent` and `didReceive`). A decimal-id notification from an EARLIER process (posted, app
killed, then tapped) would trap the app inside the plugin. That is what happened whenever the plugin
held the slot.

- So this process records the identifier of every request added through
  `-[UNUserNotificationCenter addNotificationRequest:withCompletionHandler:]`
  (`CanariRecordNotificationsPostedThisProcess`, installed in `main()` before any plugin exists).
- It is a pass-through: the request is unchanged and never refused. It is a method replacement
  (`class_replaceMethod`), the one this fix keeps, because no public API reports what the plugin
  posts. It is installed ONCE per process (`dispatch_once`): a second install would read the
  recorder itself as the "original" and recurse for ever (review A4).
- A decimal id outside that set is said in the log and answered by Canari. Its tap takes Canari's
  path, and a payload that names no link opens the app where it was. The page's own map of targets
  died with the earlier process.
- No clock is involved. The first version compared the delivery date with the process start; the
  review removed it.

**`willPresent`: only a remote push is an arrival (review of #2843, F1).** Canari's own local
notifications were also handed to `CanariHandleFcmData`. Their type-less `userInfo` fell to a "new
message" re-post, which came back to `willPresent`. While the app was inactive, that loop played a
sound on every pass, beside the extension's banner. Now each poster gets one answer:

- **A Canari local notification:** answered, never handled again (`CanariOwnLocalPresentation`).
  "In front" is `canari_ios_is_in_foreground()`, which means ACTIVE: it turns false at
  `willResignActive`. Three threads are always shown, because the page does not show their content:
  the two `CanariHandleFcmData` posts while foreground (`canari_social`, `canari_forms`, the
  `showsWhileForeground` posts that were invisible before) and the "reply not sent" notice
  (`canari_quick_reply`). A message notification answers None while ACTIVE only. While INACTIVE
  (Notification Center down, a system alert up) the page is not what the user sees, so it is shown,
  like a push (review A5); answered None there, a message a background frame decrypted was
  swallowed. The pending-sync notice never reaches this answer while ACTIVE: its poster refuses the
  `canari_messages` thread in front (round-3 correction of the A5 note, L4).
- **A remote push while ACTIVE:** handled (the page shows a message, `social`/`form_reminder` is
  re-posted locally and shown, and CallKit rings what the page cannot), and NOT presented itself.
- **A remote push while INACTIVE:** presented as the banner the extension drew, and NOT handled. This
  removes the in-process decrypt, the second post, and the CallKit ring beside the FCM banner.

**The tap waits in durable state.** A killed app's tap is delivered before the WebView exists, so the
delegate no longer `openURL`s its own scheme.

- `CanariQueueNotificationTap` writes `pending_notification_tap.json` (`{"deepLink","tappedAt"}`; a
  newer tap replaces an untaken one).
- It then dispatches `canari:notification-tap` to a live page, on the main queue (`CanariTellPage`).
- The page takes the file through `read_and_clear_pending_notification_tap` (the claim-by-rename
  handoff of `commands/handoff.rs`, so exactly once). It routes the link through the same
  `processUrls` as a deep link (`$lib/mobile/notificationTapDrain.ts`, wired in `hooks.client.ts`).
  That wiring sits outside the deep-link plugin's import chain, so a failed import cannot take the
  tap down.
- **NOTHING IS TAKEN BEFORE THE ROUTER IS READY** (`$lib/navigation/routerReady`, resolved by the
  root layout's FIRST `afterNavigate` since 2026-11-25 - its `onMount` runs inside the first
  navigation, before SvelteKit can take a `goto`; review F4). The take deletes the file, and a page link's `goto`
  (post, form, agenda, proposals) issued before the router exists does nothing. So a cold-start
  tap on one of them used to be read and lost. Waiting keeps ONE path for every link.
- No clock is involved. The file is written before the event, and the listener is registered before
  the first take. Tests: `notificationTapDrain.test.ts`.

**A tap is not an arrival.** The tap handler no longer hands the payload to `CanariHandleFcmData`.
From a backgrounded or killed app, `canari_ios_is_in_foreground()` is still false at that point, so
the handler would have decrypted the message in the app process and posted it a second time. It
follows that **a tap no longer calls `[FIRMessaging appDidReceiveMessage:]`: FCM records no
notification open** for iOS.

**A quick reply over a page that holds the MLS state goes to the page (review F7).** With a manager
loaded, the native encrypt is refused by the foreground guard. The entry the native side left in
`outbox_pending.ndjson` was then erased by the page's next `store_outbox_mirror`, so a reply typed in
Notification Center over an open app was lost. The fix:

- **Android takes the same road with the app in front (1.7.3).** Read on the Mi 9T during #3912
  (2026-11-20): a reply typed in a banner over the open app sat queued for about four minutes. The
  receiver queued it in `outbox_pending.ndjson`, the native encrypt was refused
  (`foreground active - background mls.bin write abandoned`), `OutboxRetryWorker` stood down for the
  page (`outbox handled by TS, retry deferred`), and the page never heard of an entry it had not
  written - the reply left only once the app was backgrounded, and its banner still said
  `non envoyé`. Now `CanariNotificationActionReceiver.handleReply` asks the route FIRST, before
  anything is built or queued (`QuickReplyRoute`, `push/`, pinned by `QuickReplyRouteTest`), on THE
  fact the refusal reads: the Rust foreground guard (`nativeForegroundGuardHolds`,
  `concurrency::foreground_is_active`). Held, the reply goes to the page; released, it stays native.
  It was first the activity's resume edge AND a loaded manager (review of #3927): two facts the
  refusal does not read, so the route and the refusal could disagree. The route taken is logged
  (`route PAGE` / `route NATIVE`). `handReplyToPage` writes the iOS line
  (`nativeHandQuickReplyToPage`: sealed, appended by Rust under `QUICK_REPLY_FILE_LOCK`, which every
  Rust reader of the file holds, so an append never lands in a claim between its read and its
  delete), RECORDS it (`HandedQuickReplyStore`, durable, keyed by the reply id) and draws it
  `envoi en cours` (`ReplyLine.SENDING`: the inline spinner ends), all under
  `HandedQuickReplyStore.LOCK`, THEN tells the live page (`MainActivity.tellPage("canari:quick-reply")`).
  **The banner follows the page, never ahead of it** (review of #3927: it was drawn answered at the
  hand-over, before anything held the reply). The page acknowledges every reply as on iOS
  (`acknowledge_quick_reply` -> Rust `tell_quick_reply_settled` -> Kotlin `quickReplySettledByPage`,
  `HandedQuickReplies.Settlement`): `sent` or `pending` (queued in the page's outbox, durably the
  page's) draws it answered (`answerReplyNotification`); `failed` draws `non envoyé, à renvoyer depuis
  l'application` (the page shows the row with its Retry); `returned` leaves it `envoi en cours`;
  `lost` - and a line the take drops because another account typed it, which reaches the same call -
  draws `non envoyé, réécrivez-le`, at WARN. A reply that could not be handed over (no cache key, a
  failed write) is LOST and drawn the same final line at ERROR - never the outbox's "retrying" line,
  since nothing retries a reply that was never queued. The two final lines carry no reply id
  (`ReplyLine.awaited` false): nothing will deliver them. A put-back reply is taken again on the
  activity's next front edge (`canari:foreground`), since an Android WebView never changes
  visibility. Lock order: `HandedQuickReplyStore.LOCK`, then the Rust file lock or
  `READ_ELSEWHERE.lock`; never under `OUTBOX_LOCK`, and Rust tells Kotlin only outside its file lock.
  Not done on Android: the read watermark of the answer (as on iOS's page path). Mark-as-read from a
  banner over the open app is handed to the page too since 2026-12-31
  ([below](#mark-as-read-over-the-open-app-goes-to-the-page-too-2026-12-31)). Tests: `QuickReplyRouteTest` (the route, the settlements, the sweep's
  selection), `androidQuickReplyHandoff.test.ts` (the route on the guard, the line written, recorded
  and drawn sending before the page is told, the settlement wiring), the Android cases of
  `quickReplyDrain.test.ts` (the sweep before any take), and `an_android_hand_over_*` and
  `the_sweep_reads_the_waiting_ids_without_claiming_them` in `quick_reply_tests`. Read on a phone (2026-11-22, `1.7.3-alpha.6`)
  and pinned by `quickReplyDrain.test.ts` for the page that dies holding a reply.
- **`CanariHandleQuickReplyAction` asks THE fact the refusal reads first, as Android does (2026-11-30):
  the foreground guard** (`canari_ios_foreground_guard_holds`, Rust `foreground_is_active`), and logs
  the route (`route PAGE` / `route NATIVE (foreground guard released)`). Held - the page in front,
  Notification Center pulled over it, or its leave still in flight - a native encrypt would be
  refused, and the running page sends the reply. Released, the page has handed the state over at its
  leave (the leaving deliveries, the outbox hand-off that parks every later MLS operation until the
  return, the checkpoint, then `pause_mls_foreground`), so the NATIVE drain is the sender:
  `CanariSendQuickReplyNatively`, from `mls.bin`, which that leave made current - when its
  checkpoint succeeded: a FAILED checkpoint still releases (`runLeave`'s `finally`), over a live
  manager ahead of the file - and the background writer then REFUSES (`LiveAhead`) and this route reads
  the guard as held, so the page sends the reply ([the refusal](#a-failed-leave-checkpoint-refuses-the-background-writers-2026-12-24)).
  "Delivered" is decided on THE REPLY'S OWN ID (`receivedAts[messageId]`, every entry the drain sent,
  a receive time of 0 included - else the durable record `outbox_sent.ndjson`, read under the mirror
  lock by `CanariOutboxSentReceivedAt`, since the reply's journal append is outside that lock and a
  push's or the retry's drain may send it first: its row, banner and read mark are still this
  branch's to write), never on "nothing remaining": with the guard released the mirror
  also holds the page's handed-off lines, so a reply delivered beside one left queued wrote no row,
  kept its banner and invited a second send (review of #4304, M1). An undelivered native reply stays
  a native line of the mirror (kept by the page's write, adopted at its return), and says so: the
  pending-sync notice and the outbox retry (`CanariMaybeNotifyPendingSync`); a delivered one beside
  entries still queued schedules their retry with no notice. The drain itself asks the guard before
  its encrypt, so the refusal it would meet in front is said as expected (`the foreground guard
  holds - the page sends its own queue`), never as `encryptQueuedMessages: ok=false`.
  **The guard is partly a DEADLINE.** It is the in-flight critical section OR a deadline the page's
  10 s heartbeat refreshes (`FOREGROUND_GRACE_MS`, 30 s). A leave releases it at once
  (`pause_mls_foreground`); a leave that never ran it - its hold rejected across the MLS port, or the page was frozen
  first - leaves it to lapse 30 s after the last heartbeat, and a reply in that span is routed to the
  page ([the port hold](mls-shared-worker.md)). **A reply that
  arrives DURING the leave, after the hand-off and before the release**, sees the guard held and goes
  to the page, whose MLS operations are parked by then: its send waits for the return, the page
  answers `pending`, and the line leaves with the next native drain once the release has run.
  **Why the fact changed.** The route was "a manager is loaded" (`canari_ios_page_holds_mls`,
  `live_manager_in_process`), which stays true for an app in the background. Read on the iPhone 12
  (`1.6.12-alpha.2`):
  the app on the home screen, a reply handed to the page, 25.9 s of background time, the expiry, the
  pending-sync notice, and the reply left only when the app was opened by hand. Whichever of the two
  causes the entry named held - WebKit suspends the page's content process with the app, whatever
  task the app holds; the page parks its sends at the hand-off - neither can be fixed on the page's
  side, and the native drain is what the hand-off exists to hand to. **Considered and refused:**
  encrypting through the page's live manager from the native shell (a second sender of a state the
  page's protocol has already handed to `mls.bin`), and keeping WebKit's content process awake (no
  public API; an evaluated promise holds it only by an implementation detail).
  **One case still goes to the page with the guard released:** NO push context at all
  (`push_context.json` absent, a session whose device key never reached it) while the page holds a
  manager - the native drain cannot send it, and the page, which needs no context (L2), sends it at
  its return (its take drops another account's line, said as lost). A context of ANOTHER account is
  not that case: another account is signed in, and the reply is refused and said "not sent" (review
  of #4304, S1).
  **Left, and named:** a reply routed to the page while the guard held whose app then leaves before
  the page settled it - the hand-off parks the send, the page answers `pending`, and the page's own
  mirror line leaves with the next native drain.
  **Read on the iPhone 12 on `1.8.4-alpha.9` (2026-12-01):** a reply from a card over the app on the
  Home screen went `route NATIVE`, `drainOutboxBackground: 1 sent, 0 remaining`, and reached the peer
  once without the app being opened ([readings](../device-verification.md)).
- When the guard holds, `CanariHandQuickReplyToPage` APPENDS the reply to
  `pending_quick_replies.ndjson` (one `O_APPEND` line) and dispatches `canari:quick-reply`.
- **The line is SEALED and names the ACCOUNT THE NOTIFICATION WAS ADDRESSED TO (reviews A2, M3).**
  Its plaintext is `{"replyId","accountId","groupId","text","notifiedAt","repliedAt"}`, sealed under
  the install's cache key with its own purpose (`native_cache::Purpose::QuickReply`, through
  `canari_native_seal_quick_reply_line`); with no key, nothing is written and the reply is LOST, said.
  `accountId` is the notification's own `recipientId`, stamped into its `userInfo` by both posters
  (`CanariShowLocalNotification` from the push context that decrypted it, the extension's
  `applyMessageContent` from its `ctx.userId`). It is never read from `push_context.json` at reply
  time, which named whoever was signed in THEN, and which is absent for a session whose device key
  was empty (`TauriMlsService`, L2): the page path needs no push context at all. A notification that
  names no recipient (posted before this build, or decrypted with no context) is refused, and the
  user is told the reply is not sent. The native path sends only when its push context IS that
  recipient; otherwise it refuses, and says so.
- A take hands over only the signed-in account's lines. Another account's are DROPPED, and the native
  side is told each is LOST at once (its notice shows), rather than when the background time ends. A
  put-back of them would have been re-taken by the next account for ever.
- **When a line goes (L3).** When it is taken; when another account takes the file; and when ITS
  account is DELETED: `delete_user_quick_replies` (a step of `wipeDeletedAccountLocalData`) removes
  that account's lines and re-appends every other one, still sealed - a line whose owner cannot be
  read is kept, since an unknown owner is never a licence to delete. The file is NOT in
  `ACCOUNT_PUSH_FILES`: deleting it whole dropped other accounts' replies. A sign-out leaves the
  lines, like the outbox: the reply is still that account's, and its next sign-in sends it.
- **A sign-out removes every delivered notification** (`endForSignOut`,
  `removeAllDeliveredNotifications`). This install holds one push registration at a time, so all of
  them were addressed to the account leaving. Left in the tray, they showed its messages to the next
  account, and offered a reply on them.
- The page (`$lib/mobile/quickReplyDrain.ts`, registered by `ChatBackgroundService` once signed in)
  takes the lines (`read_and_clear_pending_quick_replies`, with its account id) when the native side
  says one waits, when a session registers, and whenever the app comes back to the front
  (`visibilitychange` or `canari:foreground`, M2 - ONE drain per return, whichever says it first).
  With no session yet, only the native side's event, which proves a reply waits, says so in the log
  (it printed four times in 130 ms on one cold start, for replies that were not there). It sends each one through the composer's path (`useMessaging.sendTextTo`
  -> `sendChatMessage`).
- A line the page cannot queue (for example, its conversation is not loaded yet) is APPENDED BACK,
  sealed again (`return_pending_quick_replies`), and the page shows "your reply is waiting" once
  (M2). The next take sends it. A conversation STORED and not loaded yet is that case, and so is one
  with NO row here: a notification proves its conversation exists on the server, so a missing row is
  a Welcome this device has not installed yet (a first contact), never a gone conversation. Only a
  REMOVED conversation will never take the reply, so `sendTextTo` answers `gone` for it alone (read
  from the row in memory, else the stored row - never a refusal's wording) and the reply is
  acknowledged LOST, which shows the "reply not sent" notice. It used to be put back for ever
  (round 4).
- **A send that throws AFTER its message was written is owned, never put back (review A3).** The
  classification is made where the write is KNOWN (M1). `addMessageToChat` REPORTS the pair write:
  `onPairWritten` once the echo and its outbox entry are on disk, `MessagePairWriteError` when that
  one write failed (it used to be swallowed into a log line, and the send then told the outbox the
  row was durable when nothing was). `sendChatMessage` passes `alreadyDurable` only after
  `onPairWritten`; otherwise the outbox writes the row itself. The OUTBOX types its own failures at
  the throw: `OutboxEnqueueError` for a refusal before any write (no storage layer, the write
  failed), `MessageWrittenError` (`$lib/utils/chat/messageWrittenError.ts`) once the row is on disk.
  The drain answers a `MessageWrittenError` "pending". Putting it back sent it twice.
- **A PAGE HANDED A REPLY GETS THE TIME TO SETTLE IT (reviews A1, H1).** (Until 2026-11-30 this was
  "a suspended page gets the time to send the reply": the route then handed a backgrounded app's
  reply to its page, and the reading above refuted that the page sends it in that time. The route is
  now the guard, so the page receives a reply while it runs, or one the native side cannot send.)
  What the hold changes is the WAIT. `CanariHoldQuickReply` begins a background task and keeps the response's completion
  handler, BEFORE the line is written. The page acknowledges each reply with how its OUTBOX SETTLED
  it, never merely that it queued it: `OutboxController.awaitSettled` answers `sent`, `failed` (a
  failed row the page shows) or `pending` (still queued, and no running flush can move it before a
  retry). It is decided by events - the attempt's outcome, the end of the last running flush - and by
  the queue and the row as they stand when the caller asks; no clock. **It provably ends (round 4):**
  everything that can be running when a waiter registers answers the waiters in a `finally` of its
  own - a flush, a lane (which can outlive its flush when a sibling lane threw), the lane an exit
  claims (`drainForExit`) - and the last to end answers them `pending`; `dispose()` (a sign-out)
  answers every waiter left, and a waiter after it at once. A running flush or lane ends because an
  explicit deadline bounds every POST it awaits (the `write` class of `requestDeadline.ts`, a typed
  `RequestDeadlineError`; the key package round's `DeliveryDeadlineError`), not the transport. The JSDoc of `awaitSettled` carries the
  proof; `outbox.test.ts` holds a sign-out during a settle and a waiter behind an exit lane alone.
- The acknowledgement (`acknowledge_quick_reply(replyId, outcome)` -> the registered native listener,
  a `QuickReplyOutcome` code: 0 sent, 1 failed, 2 pending, 3 returned, 4 lost) releases the hold, and
  the user is told on ONE surface (`CanariTellQuickReplyOutcome`): sent, nothing; pending, what the
  native path does with an undelivered reply (`CanariMaybeNotifyPendingSync`: the pending-sync notice
  in the background, and the outbox retry task); put back, the pending-sync notice in the background;
  failed, the "reply not sent" notice in the background (the page shows the failed row in front);
  lost, the "reply not sent" notice ALWAYS, in front too, since nothing else would say it. The
  command ANSWERS whether the native side was told (`Result<bool>`, review of #3927: the answer used
  to be dropped): no listener registered (iOS), no Android record of the reply (its hand-over could
  not record it), or a JNI failure is `false`, and the page then shows the loss itself - a toast,
  `[QuickReply] WARN ... the page shows it` - as it does for a line naming no id or an
  acknowledgement that threw. A line the page cannot read is acknowledged lost at once, not left to
  the expiry.
- **The expiry always ends its own task (L1).** The task is begun, its id stored in the hold, and the
  hold published in ONE block on the main thread, where iOS runs the expiration handler - so the
  handler can never run before the id is stored. The id is taken out of the hold, and the task ended,
  ON THE MAIN THREAD ONLY (`CanariEndQuickReplyTaskOnMain`): a release off main queues a block that
  takes it there. So the expiry handler, which calls that function synchronously, either takes the
  id and ends the task before it returns, or finds it already ended by an earlier block on the same
  thread - an end is never left queued behind a handler that saw the id gone (round 4). Each task is
  ended exactly once. The expiry is iOS's own end
  of the background time, not a clock of ours: it logs an ERROR naming the reply and reads it as
  pending; the reply is in the page's queue or in its file. On `1.6.12-alpha.2` this expiry WAS the
  path for every reply typed over a backgrounded app; since the route reads the guard, those go
  native and the expiry is left to a page that stopped running mid-settle.
- **One loss is left, and it is named:** the take CLAIMS the file (a rename) before the page sends.
  A process that dies between that claim and the send's durable write (the echo plus outbox entry)
  loses the replies of that take. A take-then-acknowledge file, as the push cache has
  (`take_fcm_cache` / `ack_fcm_cache`), would close it.
- **On Android the same window is SAID, not closed - and decided by the PAGE, from what it holds.**
  The receiver's record outlives the process. A reply's id IS the message id its send writes
  (`sendTextTo(..., reply.replyId)`), so the page's disk answers for a reply whose acknowledgement
  never landed. `unclaimed_quick_replies` (Kotlin `unclaimedHandedQuickReplies`) lists the account's
  replies still recorded and absent from the file (ids read under the take's lock,
  `quick_reply_ids_waiting_in`) and draws nothing; the page settles each one from its store
  (`heldAs` -> `settlementHeld`): an outbox entry is `pending` (or `failed` once parked), a message
  row with no entry is `sent` ONLY when it carries what a delivery writes on it (this device's
  `authorship`, or the server's time, both written before the entry is deleted) and `failed`
  otherwise - an echo whose entry was never written (the TAB-5 orphan) never left, so it is shown
  with its Retry, never drawn answered (round-3 review) - and only NOTHING held is `lost` -
  drawn `non envoyé, réécrivez-le`, at ERROR. Review of #3927: deciding "lost" natively from the file
  alone drew "retype it" over a reply sent whose acknowledgement failed, or whose WebView reloaded
  between the write and the ack - and the member sent it twice. A reply whose state cannot be read is
  left, its record kept for the next ask.
- **When it is asked, with no clock:** at an account's first registration in a page life, before its
  first take; and at its SIGN-OUT (`settleNativeQuickRepliesAtSignOut`, from `handleSignedOut`, with
  the leaving account's store captured before the teardown lets go of it, and not awaited -
  `clearAuth` needs the teardown synchronous), so an account that left keeps no `envoi en cours`
  banner. Its losses are never toasted to the session in front by then: the banner line and a WARN
  say them. The settlements run one at a time, after every take in flight has ended, and skip the
  replies this page is still sending (`handling`): none of those can be called lost while their send
  runs. Replies still WAITING in the file at a sign-out stay there: the account's next session takes
  them, and another account's take drops them, said. A FROZEN process is not a loss: its banner stays
  `envoi en cours` until the page runs again and settles it.
- Tests: `quickReplyDrain.test.ts` (each outcome acknowledged once settled, the put-back told once,
  the lost line, the visibility drain, a loss the native side was not told of shown by the page, the
  unclaimed replies settled from what the page holds, a reply still being sent never weighed, the
  sign-out settlement), `outbox.settlementHeld.test.ts` (what the disk says of one message), `outbox.test.ts` (`awaitSettled`, and the enqueue's typed
  failures on the real controller), `messagingDurability.test.ts`,
  `useMessaging.pairWrite.svelte.test.ts` (the pair write reported, never swallowed),
  `accountLocalWipe.test.ts` (the deletion step), and `quick_reply_tests` in `commands/push.rs`
  (sealed on disk, another account's line dropped and told lost, a deleted account losing only its
  own lines, the outcome codes reaching the listener).
- **Mark-as-read from the banner over an open app was native, and is the page's since 2026-12-31**
  ([below](#mark-as-read-over-the-open-app-goes-to-the-page-too-2026-12-31)): its watermark went
  through the same outbox mirror, so the same refusal and erasure applied to it.
- **A notification response is completed ON THE MAIN THREAD (2026-11-15).** Read on the iPhone 12
  (TestFlight `1.6.12-alpha.2`): "Marquer comme lu" from a KILLED app did all its work - the
  conversation's notification cleared, the badge at 0, the watermark at the sender's instant drained -
  then the app aborted 1 ms later, `NSInternalInconsistencyException` "Call must be made on main
  thread" (`UIApplication.m`): the mark-read branch called `completionHandler()` on the global queue
  it worked on, and iOS asserts the main thread inside it. The quick reply had the same flaw on every
  path it completes off main (a refused or natively sent reply, a lost hand-over, the page's
  settlement arriving from Rust). Both branches now keep their work off main and hand out
  `CanariFinishOnMain(completionHandler, what)` instead of the raw handler: it runs at once on the
  main thread, else is queued onto the main queue - no timer, no call counting, each path calling it
  once by construction (the reply's hold is removed under a lock by whoever releases it first). Every
  other `completionHandler` in `didReceiveNotificationResponse` and `willPresentNotification` is
  called synchronously in the callback iOS delivers on main. `iosNotificationDelegate.test.ts` holds
  it on the source: no block that can run off main names the raw handler, every registered action has
  a branch finishing through the wrapper, and the wrapper hops with no timer. Two orderings were
  tightened in review: a held reply's completion is now taken and run ON MAIN in the same step that
  ends its background task (`CanariEndQuickReplyTaskOnMain`), so an expiry racing a settlement off
  main can no longer end the task with the response outstanding; and mark read completes only once
  the conversation's notification removal has run (`CanariCancelConversationNotification`'s `done`,
  joined with the watermark drain by a dispatch group), never before it. **Code fixed, not yet
  shipped: the reading is the same gesture on the FIRST pre-release carrying it - no crash, no
  "Canari Crashed" prompt at the next open, and the read mark observed on the peer.**

Source-shape tests: `iosNotificationDelegate.test.ts`.

**What this makes reachable for the first time, and so owes a reading:**

- the remote-push `willPresentNotification` (foreground arrival handling and its presentation answer);
- the reply and mark-as-read quick actions from the banner;
- the share banner's tap.

#### "Mark as read" over the open app goes to the page too (2026-12-31)

The twin of the quick reply. `CanariHandleMarkReadAction` (iOS) and `handleMarkRead` (Android, a
direct conversation only: a salon's read state is a server row) used to queue the watermark in the
native outbox and drain it natively; with the foreground guard held that encrypt is refused and the
page's next mirror rewrite erased the entry, so peers never learned the read. Now the SAME fact the
reply reads decides, before anything is queued (`canari_ios_foreground_guard_holds`, `QuickReplyRoute`;
the backlog brief of 2026-11-12 named `canari_ios_page_holds_mls`, superseded by the guard of
2026-11-30; with no push context at all while the page holds a manager the page is the only sender):

- **PAGE**: ONE sealed line is appended to `pending_quick_replies.ndjson` - the same file, seal
  (`Purpose::QuickReply`) and event (`canari:quick-reply`) as a reply - with `"kind":"read"`, the
  notification's `recipientId` as `accountId`, the `groupId`, and the watermark: `at` (the
  notification's `sentAt`, never a clock) and `serverAt` (Android only, else 0). **A line with no
  `kind` is a reply**, so the file stays readable by the build before. The local read mark is written
  first, as the native path writes it.
- **NATIVE**, guard released: today's path, unchanged.
- The page's take routes a `read` line to `QuickReplySender.sendRead` -> `sendReadMarkTo` ->
  `sendNativeReadWatermark`, which queues the frame the native builder would have built
  (`build_read_watermark_app_message(at, serverAt)`): the server-clock frame when `serverAt > 0`,
  else the older `{at}` frame on the author's clock. It is NOT `sendReadWatermark` (the backlog
  entry's word): that frame says `serverAt = at`, and a receiver REFUSES a server-clock mark above the
  server's own time for the frame, which an author-clock `sentAt` can be.
- **No hold, no acknowledgement, no notice.** A read mark is a monotone instant (merge `max`), so a
  lost one is only a later one; nothing waits on the page, and the take drops another account's line
  with a WARN and tells nobody (a reply's loss is told to its hold). A line of an unknown `kind` is
  dropped at ERROR (`lineKindOf`); one the queue could not take is put back; one for a removed
  conversation is dropped, said.
- Pinned by `quickReplyDrain.test.ts` (the `read` line, no `kind`, an unknown `kind`, put-back),
  `iosNotificationDelegate.test.ts` and `androidQuickReplyHandoff.test.ts` (the native seams, by
  source), `outbox.test.ts` (the two frames) and the Rust take tests (`push.rs`).
- **Owed**: [the iPhone reading](../backlog.d/reading-owed-ios-native-handoff-and-token-confirmation.md).

#### What each notification names as its tap target, and who routes it (2026-10-05)

**Reported by the user: on an iPhone a tap on a push opens the app and nothing else.** The tap handler
(`canari_push.mm`, `didReceiveNotificationResponse`) opens `userInfo["deepLink"]` and NOTHING ELSE - it
derives no target from `postId`, `formId` or `groupId`. Android's `showSimpleNotification` is handed a
link BUILT natively from `postId` / `formId`, so the two platforms agreed on chat and disagreed on every
social push. Built from the code:

| Push type | Payload names | Link on the wire | iOS tap | Android tap |
|---|---|---|---|---|
| MLS message (DM, group) | `groupId` | NSE writes `chat/<groupId>` | routes | routes |
| `channel` (salon) | `channelId` | NSE writes `chat/channel_<id>` | routes | routes |
| reaction (`social` + `reaction`) | `groupId` | server `chat/<groupId>` | routes | routes |
| comment, reply, mention, reaction on a post | `postId` | **was none; now server `post/<id>`** | **was dead** | routes |
| `association_post`, `followed_post` | `postId` | **now `post/<id>`** | **was dead** | routes |
| `form_reminder` | `formId` | **now `form/<id>`** | **was dead** | routes |
| `event_proposed` | `associationId`, `action` | **now `admin-agenda`** | **was dead** | landed on `posts`, ignored |
| `event_validated/rejected/updated/deleted/pending` | `associationId`, `action` | **now `calendar`** | **was dead** | landed on `posts`, ignored |

The NSE keeps the payload's own keys (it mutates a copy of `userInfo`), so a link the server writes
reaches the tap unchanged. **One implementation now writes the social links:** `socialDeepLink`
(`apps/social-service/src/push/push-target.ts`, applied in `PushService.notifyContent`), mirroring
`notificationHref` of the in-app bell; both platforms already prefer an explicit `deepLink`. The
frontend resolves the page hosts (`post`, `form`, `posts`, `calendar`, `admin-agenda`) in
`$lib/mobile/deepLinkRoutes.ts` - before this, `hooks.client.ts` had no `posts`, `calendar` or
`admin-agenda` host and logged "not our deep link, ignoring" for the event pushes on BOTH platforms.
A tap now logs `[CanariPush] notification tap type=... deepLink=...` on iOS, and an absent link
says `ABSENT`. Tests: `push-target.spec.ts` (the server contract), `deepLinkRoutes.test.ts` (the
route table, compared against `notificationHref`).

**A comment, a reply or a mention in a comment opens the post AT that comment (2026-10-17).** The
three pushes carry `commentId`, and `socialDeepLink` writes `post/<id>?comment=<commentId>` - a
query, so a build that predates it still opens the post. `appRouteForDeepLink` keeps that one
parameter (`POST_COMMENT_PARAM`), the post page hands it to `PostComments`, which scrolls the row
(`id="comment-<id>"`) into view once drawn and rings its bubble; a comment deleted since the push
leaves the post at its top and logs why. The in-app bell does the same since 2026-11-11: the row
has carried `commentId` since migration 132, and `notificationHref` writes the same
`?comment=` through `postHref`, the one spelling both surfaces share. Tests: `post-interactions.comment-notify.spec.ts`,
`push-target.spec.ts`, `deepLinkRoutes.test.ts`, `notificationTarget.test.ts`, `PostComments.focus.svelte.test.ts`.

**Not measured on the iPhone yet** - see the verification note appended below when it is.

**What was observed on the iPhone (2026-10-05, build 1.0.3 against the local stack).** A real push could
not be sent: Firebase refuses the bench build's sandbox token (`Invalid APNs credential`, the APNs key
owed in Firebase's development slot, see [cross-client-ios](../cross-client-ios.md)). The links were
therefore opened with the same URL a tap hands to `openURL`, from a killed app and a backgrounded one:
`post/<id>` opens the post (after the PIN on a cold start), `form/<id>` opens the form, and `calendar`
and `posts` were IGNORED on 1.0.3 - the hosts the event pushes land on, which the route table of this
change adds. Routing below the tap is proven; that the server now writes the link is proven by tests, and
a real push, tapped killed and backgrounded, is still owed until the APNs key is in.

#### A backgrounded tap reached BOTH paths, and the live one now writes the claim (2026-10-01)

**Measured on a Mi 9T:** each tap on a backgrounded app logged `[hooks] Processing URL` and
`[notifNav] deep link received` twice. The plugin delivers the new intent once to `onOpenUrl`, and
also stores it as `currentUrl` - which the `visibilitychange` re-read of `getCurrent()` then found
unclaimed, because only that path ever claimed. `onOpenUrl` now writes the same claim (ungated: a
second tap on the same notification is a new intent and must still land), so the re-read sees it
acted on.

The killed-start half was a different duplicate: `[notifNav] channel ... unknown - refreshing
communities` twice. The post-login community load was in flight, so the landing's own refresh came
back `refreshRan: false` at once, re-armed, and asked again on the next mutation of the map.
`landingRecovery` now WAITS while `isLoadingWorkspaces` (made reactive for this) is true; the
in-flight load settling re-runs the landing.

#### What every notification opens, and what was measured (2026-10-08)

**Asked by the user: does a tap land on the right page, and do I get notified of what I follow?**
Built from the code and the tests, with no phone (both questions at the end of this section). Every
emitter in `apps/social-service`, `apps/chat-delivery-service` and `apps/core-service` was listed; the
destination column is what the app opens, the coverage column is what a test or a hardware row pins.

| Notification | Channel | Destination field | App opens | Pinned by | Verdict |
|---|---|---|---|---|---|
| DM / group message | FCM + APNs (NSE) | `groupId` | `/chat`, conversation selected through `notifNav` (survives PIN, login, cold start) | NOTIF-7/7b `pending`; `notificationRouting` tests | routes; **no scroll to the message** (opens at the unread marker, by design) |
| Message reaction | FCM + APNs | `groupId` | same conversation | NOTIF-15 ([read 2026-12-11](../device-verification.md)) | routes |
| Salon (community) message | FCM + APNs (NSE writes `chat/channel_<id>`) | `channelId` | `/communities`, channel selected, community derived by the sidebar | **NOTIF-7c / 7d `pending`** | routes by code; phone layout never read |
| Mention, reply, comment on my post/comment | FCM + APNs | `postId` | `/posts/<id>` with comments open | `push-target.spec`, `deepLinkRoutes.test` | routes; **no comment anchor** (a long thread is not scrolled to the comment) |
| Reaction to a post | FCM + APNs | `postId` | `/posts/<id>` | same | routes |
| `association_post`, `followed_post`, `association_repost` | FCM + APNs | `postId` | `/posts/<id>` | same | routes |
| `repost_proposed`, `coorganise_proposed` | FCM + APNs | none (`postId` is the RECEIVING association) | **was the feed `/posts`**; now `proposals/<associationId>` -> slug lookup -> `/associations/<slug>/edit/collaborations` | `push-target.spec`, `deepLinkRoutes.test` | **fixed on the branch**, never run on a phone |
| `form_opening_soon`, `form_open` | FCM + APNs | `formId` | `/forms/<id>` | same | routes |
| `form_paid_over_capacity` (organiser alert, 2026-10-22) | FCM + APNs | `target: 'form-responses'` + `formId` (wins over the plain `form/<id>`) -> `form-responses/<formId>` | `/forms?responses=<formId>`, that form's responses accordion opened | `push-target.spec`, `deepLinkRoutes.test`, `deepLinkHostsDeclared.test`, `page.responsesLink.svelte.test` | SWITCHED OFF until the floor covers #1911 ([forms](modules/forms.md#the-organiser-is-told-when-a-payment-lands-over-capacity-d3-built-2026-10-22-switched-off)); never run on a phone. A build older than this host's declaration drops the tap's link on Android (the app opens where it was) |
| `booking_cancelled`, `booking_withdrawn`, `booking_added`, `booking_reminder` (WP-N, 2026-10-29) | FCM + APNs | `target: 'bookings'` (wins over `postId`, the booking) -> `bookings` | `/bookings` | `push-target.spec`, `deepLinkRoutes.test`, `deepLinkHostsDeclared.test` | SWITCHED OFF until the floor allows it ([bookings-chantier](../bookings-chantier.md#wp-n-as-built---the-bookings-notices-and-the-reminder-d53-2026-10-29)); never run on a phone. A build older than this host's declaration drops the tap's link on Android (the app opens where it was) |
| `event_proposed` | FCM + APNs | `associationId`, `action` | `/admin/agenda` | same | routes (iOS read on hardware 2026-10-05) |
| `event_validated/rejected/updated/deleted/pending` | FCM + APNs | same | `/calendar` | same | routes |
| `profile_correction_applied/refused` | none (`skipPush`) | `requestId` | in-app row only, `/profile` | `notificationTarget.test` | no push by design |
| `alumni_merge_done` (2026-12-26) | FCM + APNs, key `social_alumni_merge_done` (fixed sentences, no name) | merge id + `target: 'notifications'` | `/notifications` (the row opens `/profile`); push floor `1.12.4`, row floor `1.10.1` | `push-content.spec`, `notification-client-floor.spec`, controller spec | **Android read on the Mi 9T owed after the next alpha; iOS deferred** ([decision](../decisions/2026-12-11/the-merged-alumnus-is-told-by-an-in-app-notice-only.md)) |
| `live_cut`, `live_suspended`, `live_withdrawn` (WP-L8b, 2026-10-21) | FCM + APNs | `target: 'notifications'` (wins over `postId`, the live's or the member's id) | `/notifications`, where the inert row says it | `push-target.spec`, `deepLinkRoutes.test`, `deepLinkHostsDeclared.test` | never run on a phone; never muted by a category ([lives](../services/lives-moderation.md#the-strike-ladder)) |

A push whose target is `notifications`, tapped while `/notifications` is ALREADY the open page, is a `goto` to the same route: the page does not remount, so its `onMount` read never runs. The page re-reads on `afterNavigate` when the navigation lands on the route it left (`isReentryOfSameRoute`), once, and a fresh mount from another route is not a re-entry (fixed 2026-11-18; [entry, closed by the S5 readings](../device-verification.md)).
| Incoming call | FCM silent frame | `groupId`, `callId` | `/chat`, accept recorded | NOTIF rows | HELD: `CALLS_ENABLED = false` |
| Browser (web) notification | `new Notification` from a WebSocket frame, **no service worker, no web push** | `conversationId` | `chatDeepLinkRoute` | `useNotifications.webClick.test` | **was `/chat` for a salon, fixed on the branch**; a closed tab gets nothing |

**The three app states.** A tap is an `Intent` / `openURL` carrying `fr.emse.canari://<host>/<id>`.
Running or backgrounded, `onOpenUrl` delivers it; killed, `getCurrent()` does (granted by `deep-link:default`,
pinned by `tauriCapabilities.test.ts`). A chat or salon target is held in `notifNav` and landed by
`ChatBackgroundService` once the session is logged in and the conversation is known - the only path that
survives the PIN gate and a login. **A page target (`post`, `form`, `calendar`, `admin-agenda`) is a plain `goto`**:
logged out, the root layout turns the destination into `/login?returnTo=<path>`, so it survives a login; behind the
PIN gate the iPhone opened the post after the PIN on a cold start (2026-10-05), Android cold start was read on
2026-08-11. A STALE target is handled where it lands: a deleted or unreadable post renders "Publication introuvable"
(refusal and absence are not told apart on purpose); a channel the device does not know triggers one community
refresh then `abandon`; a form that is gone shows the forms page error state.

**What the 2026-10-08 section navigation does to taps: nothing breaks.** The only association link a push can carry is the
queue one, and `/associations/<slug>/edit/collaborations` is still a section key (`editSections.ts`, "old
notifications link to it"); the legacy `?section=` form is redirected by `edit/[[section]]/+page.ts`. `/admin/agenda`
exists. Nobody may reach a section they lack the right for: that is decided after the roster loads (`mayOpenEditSection`).

**Hosts the deep-link plugin must declare (measured 2026-10-08, Mi 9T).** The notification's `PendingIntent` is an explicit
`VIEW fr.emse.canari://<host>/...`, but `tauri-plugin-deep-link` forwards `onNewIntent` and `load` URLs ONLY when
`isDeepLink` matches a `plugins.deep-link.mobile` entry of `tauri.conf.json`. `posts`, `calendar`, `admin-agenda` and
`proposals` were not declared, so a calendar, agenda-validation or proposal tap opened the app and did NOTHING (the
JS `onOpenUrl` never fired). They are declared since, and `deepLinkHostsDeclared.test.ts` pins every host the server
builds. Read on hardware after the fix, backgrounded and killed: the calendar event, the admin agenda and the proposal
queue open.

**Following: what "Suivre" does and does not change.** Two tables, `association_follows` and `user_follows`
(`FollowsService`). Following feeds the `followed` tab of the feed and nothing else for an ASSOCIATION: its post is
announced by `PostAnnounceScheduler` to everyone who can SEE the post (`announceRecipientsSql`, the same predicate as
every read), `association_follows` is deliberately not consulted. A PERSON's post is announced to their followers
who also share a space with them (`followersOnly` plus `postVisibleToUserSql`); an anonymous personal post is
never announced. Measured on the local database, in a rolled-back transaction: with no follow row nobody is selected;
with two followers, the one sharing campus and formation is selected, the one with no space is not. A push is
`social_association_post` or `social_followed_post`, one notification per post per reader, no batching, no quiet hours.
The only switch is the account-wide `posts` category (it governs both kinds); there is no per-association or
per-person mute, and the per-channel levels only cover salons. A holder of a nominative read grant is not announced
(the recipient SQL passes no `readGrants`), although the post is in their feed.

## Where an update comes from

Canari ships from three places at once: Google Play (`fr.emse.canari`), the App Store
(`id6793060521`) and `app-universal-release.apk` on GitHub Releases. Only one of them is ever the
right answer for a given install, and **the app has to work it out at runtime**.

> **The Play build and the GitHub APK cannot install over each other.** The release workflow uploads
> an `.aab`, so the binary users get from Play is re-signed by **Google Play App Signing**, while the
> APK attached to the same GitHub release is signed with our upload key. Different signatures means
> Android refuses the install outright (`INSTALL_FAILED_UPDATE_INCOMPATIBLE`), and switching sides
> requires uninstalling first - which wipes `mls.bin`, the keystore entry and the whole local message
> history. So sending a sideloaded user to the Play Store is not a slightly wrong link, it is a dead
> end that ends in data loss if they follow it far enough. The update target is a **runtime fact**,
> never a build-time constant, and that is why the store URLs are plain constants in `appVersion.ts`
> with no env plumbing behind them: the thing that varies is the *install*, not the build.

`android.yml` must therefore keep attaching the APK to every GitHub release - it is the only
update path sideload users have.


#### A recreated activity replayed the consumed sign-in callback (2026-12-07)

**Seen** on the Mi 9T, `1.9.0-alpha.7`: changing the system text size recreates `MainActivity`
(`fontScale` and `density` are not in the manifest `configChanges`), and the new page showed "Echec de
la connexion" (`auth_callback_exchange_failed`). Cause, measured over CDP: the deep-link plugin keeps
`currentUrl` for the PROCESS, `hooks.client.ts` re-reads it (`getCurrent()`) at start, and the guard
in `deepLinkClaims.ts` lived in `sessionStorage`, which is EMPTY in the new WebView - so the morning's
callback URL was claimed again, `goto`'d, and its exchange failed on a spent state. Not the cause: the
activity intent (`MAIN`), WebView state restore, history (the callback page already uses `replace`).

**Fix, three parts, no timer.**

- **The claim has the lifetime of what it guards.** `MainActivity` holds one `LaunchUrlClaim` in its
  companion (process lifetime, pure Kotlin, JVM-tested) exposed as `window.canariDeepLink.claim(url)` (a Promise since 2026-12-27, on the message port);
  `deepLinkClaims.ts` asks it after its WebView-local check. A bridge that throws or rejects is logged with
  `console.error` and the local claim stands. The URL is never logged.
- **A spent callback is typed, not guessed.** `handleOidcCallback` throws
  `OidcSignInError('no-sign-in-pending')` when no state is saved (a different state stays the CSRF
  error). The page, on that failure WITH a saved identity (`currentUserId()`), leaves to
  `getOidcReturnTo` and draws nothing; with no identity it shows the new
  `auth_oidc_no_sign_in_pending` sentence. Classified at the throw, never on message text.
- **The bridge no longer asks a destroyed WebView.** The vendored wry (`patches/wry`) records
  `RustWebView.destroy()` in `isDestroyed`, and `Ipc` drops, with a `Log.w`, a message arriving after
  it, instead of calling `WebView.getUrl` (the `cr_AwContents` stack). Guard:
  `.github/scripts/tests/wry-ipc-destroyed-webview.test.mjs`.
- **The history report stops at the destroyed WebView's client (2026-12-11).** The Mi 9T still logged
  3-4 `cr_AwContents` stacks per recreation, from `RustWebViewClient.doUpdateVisitedHistory` ->
  `TauriActivity.onWebViewHistoryChanged` -> `AppPlugin.updateCallback` (`canGoBack` on the dead view).
  The client now returns early on `isDestroyed`, and both drops go through `RustWebView.logDroppedOnce`
  (one line per destroyed WebView, a compare-and-set, no timer). Same guard test.

**Why `fontScale|density` stay OUT of `configChanges`.** Declaring them would only hide the recreation
for these two settings; any other recreation (locale, process death with
restore) would replay the same way. And a declared change means the app must re-layout itself, which
Compose-less WebView text scaling already does through the system. The defect was the replay, so the
replay is fixed where it starts.

The guard is the vendored wry client's (#4756); the re-read on the Mi 9T is a procedure in the pull request that closed its backlog entry.

### The install-source probe

| Step | Where |
|---|---|
| Read the installing package at startup, write it to `installer_package.txt` | `CanariApplication.recordInstallerPackage` (Kotlin) |
| Read that file back on demand | `get_installer_package` in `src-tauri/src/commands/storage.rs` |
| Map it to `'play' \| 'sideload'` and pick a target | `probeAndroidInstallSource` / `buildUpdateTarget` in `appVersion.ts` |

Kotlin uses `packageManager.getInstallSourceInfo(packageName).installingPackageName` on API ≥ 30
(`Build.VERSION_CODES.R`) and the deprecated `getInstallerPackageName` below it - `minSdk` is under
30, so the version guard is required, not defensive. `com.android.vending` is Google Play; anything
else (or nothing at all, which is what `adb install` leaves) is a sideload. No `<queries>` manifest
entry is needed: reading the installer *name* is not subject to package-visibility filtering.

The file hop is the same cross-process pattern as `push_context.json` and `get_native_flags` -
Kotlin writes into `MlsContextLoader.tauriDataDir(context)`, Rust reads the same directory through
`app.path().app_data_dir()`. It is deliberately **not** a Tauri plugin: a new local plugin forces
`gen/android/tauri.settings.gradle` and `app/tauri.build.gradle.kts` to be regenerated, which risks
clobbering the hand-maintained `AndroidManifest.xml`, and this needs no ACL, no `build.rs` and no
capability entry. Nothing type-checks either end of that path, so
`src/lib/mobile/installerPackageContract.test.ts` pins the filename, the directory helper, the
command registration in `generate_handler!` and the `com.android.vending` literal - the same role
`fcmCacheFields.test.ts` plays for the FCM cache.

A failed or empty probe resolves to `'play'` **and logs a warning**: every build carrying this code
writes the file at startup, so a miss is a real fault rather than an expected state, and Play is the
correct default for every install made from now on. `buildUpdateTarget` is kept pure (platform +
install source in, `{ kind, url }` out) so the decision is unit-testable with no Tauri runtime;
`resolveUpdateTarget` is the thin async wrapper that runs the probe, and it skips the round trip
entirely off Android, where there is only ever one possible target.

### What actually prompts

Only `minClientVersion` does. There is no optional update prompt - the store handles ordinary
updates, and `/settings` shows the installed version passively. See
[admin](modules/admin.md#platform-configuration-adminplatform) for the rollout-timing trap that
comes with raising the minimum.

## A 500 from Apple is not a refusal, and the iOS arm has to be re-runnable

**Measured on `v0.16.1`, 2026-09-03.** The submission chain ran to its last request -
`PATCH /v1/reviewSubmissions/{id} {submitted: true}` - and Apple answered `500 An unexpected error
occurred on the server side`. The version, the attached build and the release notes were all in
place, **and the write had landed**: App Store Connect showed the version added for review minutes
later. The 500 was a lost response, not a refused effect. The run was red over a release that had
shipped.

`tools/app-store/submit.mjs` now classifies a refusal instead of treating every non-2xx alike, in
one exported function (`shouldRetry`, asserted by `submit.test.mjs`):

| | retried | why |
| --- | --- | --- |
| 429, 500, 502, 503, 504 | yes, on an idempotent method | Apple never reached a decision |
| no response at all | yes, on an idempotent method | the request did not arrive |
| 409, 401, 422, any other 4xx | **no** | Apple is answering; retrying hides what it said |
| anything on a **POST** | **no** | a 500 leaves it unknown whether the thing was created |

The POST rule is the one that matters. `POST /v1/reviewSubmissions` retried after a 500 would make a
SECOND review submission; those calls are protected differently, by asking what already exists
before creating anything.

`ios.yml`'s TestFlight upload now reads `ITMS-4238 / Redundant Binary Upload` as success. The build
number is derived from the version, so a re-run uploads the same `CFBundleVersion`; without this,
"Re-run failed jobs" - the recovery every comment in the release chain points at - died on the
upload, several steps before the request that had actually failed. Narrow on purpose: every other
altool failure, a validation rejection included, still fails the step.

## iOS specifics

### Notification Service Extension (NSE)

`canari_NSE/NotificationService.swift` is a separate target that runs when a push notification arrives while the app is killed:

- Decrypts MLS ciphertext via Rust FFI (`canari_native_decrypt_message`)
- Decrypts media thumbnails via Rust FFI (`canari_native_decrypt_media`)
- Builds visible notification content (title, body, attachment, category, badge) and, for a DM or group message, redraws it as a communication notification (see "Communication notifications" below)
- Writes decrypted messages to `fcm_message_cache.ndjson` in the App Group container, which the app drains into its own `app_data_dir` and pre-injects at boot (see "FCM message cache")
- Runs the same background MLS decrypt ladder as Android (direct decrypt → catch-up-first for local groups → Welcome-race retry for genuinely absent ones → nothing at all when the locality is `UNKNOWN`)
- Budget: ~30 seconds; 2 MB media cap

The NSE shares data with the main app via App Group `group.fr.emse.canari`:
- `push_context.json` - device ID, user ID, backend base URL, push token. No key material: the
  device key comes from the shared keychain item `mls_bg_key_<alias>` (see
  [auth](modules/auth.md) "Where the key lives")
- `mls.bin` - read-only copy of the persisted MLS state, rewritten at EVERY write of the state (below); the NSE never writes it
- `graine_seeds.json` - the salon seed mirror, SEALED at rest; only Rust opens it (see "The native caches are sealed at rest")
- `push_secret.txt` - read-only mirror of the PushSecret for backend fetch paths

(`channel_keys.json`, the epoch-key mirror Graine replaced, had no reader left; the first run of a 2026-10-22 build deletes it.)

The NSE does **not** write `mls.bin`, process Welcome pushes, or drain the outbox. Those remain app-process responsibilities.

### The extension's memory budget (2026-12-01)

**The limit is the kernel's, 65 MB of physical footprint on an iPhone 12** (`memorystatus: CanariNotifications
exceeded mem limit: ActiveHard 65 MB (fatal)`), and a kill gives the member the generic "<sender> / New
message" banner, no actions (so no quick reply) and no communication donation.

**Measured on the bench iPhone 12, `1.8.4-alpha.8` (build 100800408), two DMs to the killed app:** the
kernel killed the extension 35-39 ms after `didReceive`, both times, and the app's next drain wrote
`[NSE_OUTCOME] {"outcome":"killed","stage":"decrypt","stateKB":31593,"peakMB":33}` for each. `mls.bin`
was 32 351 336 bytes (read over `house_arrest`). The account was at its device limit, and every key
package round had persisted fifty private bundles, then had its fallback refused
(`DeviceLimitReachedError`) and never sent the pool: the app's census read **11 601 bundles (11 600
one-time) from 232 mint instants**, growing by about 850 in 25 minutes. At ~2.4 KB a bundle, that is
most of the 31 MB.

**Why 31 MB of state was fatal: the state was held four times at once.** Swift read the file into a
heap `Data` (the 33 MB the marker carries, entering `decrypt`), Rust copied it (`to_vec`), decrypted it
into a plaintext, and built the keystore from that plaintext while it was still alive. Not a
regression of `1.8.4`: the extension's decrypt path, the Rust push loader and the key package round are
unchanged since `1.8.3`; what changed is the account's state. The last decrypted run read on this
phone was `1.8.0-alpha.4` (2026-11-23, [device-verification](../device-verification.md)).

**The fix, at both ends:**

- **The extension maps `mls.bin` (`Data(..., options: .alwaysMapped)`) and reads it ONCE per run**,
  handed to the direct decrypt, the locality read and the commit catch-up (each re-read it before).
  Clean file-backed pages are not in the footprint; the app replaces the file by tmp + rename, so a
  mapping never sees it change.
- **The push paths load a read-only VIEW** (`MlsManager::load_for_push`, `background.rs`
  `load_manager_for_push`, shared with Android): the blob is borrowed, the plaintext is released as
  soon as it is parsed, and every `KeyPackage` entry is dropped AS IT IS READ
  (`byte_compat::skipping_storage_prefix`) - only a Welcome consumes a key package, and these paths
  process none. The view REFUSES to be written (`MlsError::PartialStateNotWritable`): its bytes would
  erase the pool this device published. `mls-core/tests/push_view_memory.rs` counts every allocation
  and fails if the view's heap peak exceeds 1.25x the sealed blob (measured 1.00x; the writable load,
  2.03x, is printed beside it and not asserted), and the view logs at debug how many key package
  entries it skipped - the CI gate this process has, since nothing in CI runs the extension.
- **The leak itself:** `BaseMlsService.publishMintedRound`, the one publish step of the web and the
  native round, forgets the pool when the FALLBACK's publication throws - the pool's request is only
  made after it, so no peer can hold one of them. A pool whose own request failed is kept: it may
  have landed. See [key-package-pool](../protocols/key-package-pool.md).

**What it does not do:** the 11 600 bundles already on the bench phone are not reclaimed (nothing can
prove they were never published); the 84-day prune takes them, or a sign-out. And an account at its
device limit still runs a refused round at every external join - wasted work, now without growth.

**Every stage says its footprint.** `didReceive` logs `footprintMB=<now> processPeakMB=<p>` and every
`trace.mark` logs `[CanariNSE] stage=<s> footprintMB=<now> peakMB=<run peak> processPeakMB=<p>`.
`peakMB` is the RUN's peak, the largest footprint sampled at its stages - the value `[NSE_OUTCOME]`
records. `processPeakMB` is the kernel's ledger (`ledger_phys_footprint_peak`): it also counts an
allocation that came and went between two samples, but it spans the PROCESS, which the system reuses
across pushes, so it is a separate field and never a run's record. A stage that starts costing memory
is seen in a reading before jetsam is the one to say it.

### Communication notifications (owner, 2026-11-21)

**The decision.** A chat message on the iPhone is a *communication notification*, as WhatsApp's are:
the banner shows the sender's face as its avatar and the group's name, and the member can let Canari
(or chosen people) through a Focus. Posts, social notifications, reactions and salons stay as they
were (salons: a community channel is not a conversation between people in Apple's sense - a
reversible choice, taken because the owner named "messages"; one line in `dispatch` changes it).

**The mechanism** (`canari_NSE/NotificationService.swift`, `applyMessageContent` ->
`applyCommunicationStyle`), in Apple's order ([Implementing communication
notifications](https://developer.apple.com/documentation/usernotifications/implementing-communication-notifications)):

1. The plain notification is built exactly as before - title, subtitle, body, thread, category,
   level, thumbnail or face attachment, badge. **It is complete before the step starts**, so an
   expiry (`serviceExtensionTimeWillExpire`) delivers it whatever the step is doing.
2. `messageIntent` builds an incoming `INSendMessageIntent`: the sender as an `INPerson` (handle and
   custom id = their user id, the display name the banner already shows - the conversation nickname
   when there is one -, the image = the face file the attachment used, else the initials disc as PNG
   bytes); `conversationIdentifier` = `c:<groupId>`, the share suggestions' id, so a conversation the
   share sheet offers from these donations reaches the Share Extension in the shape it reads; for a
   group, `speakableGroupName` = the title the banner uses (an unnamed group's members' first names,
   else "Conversation de groupe") and ONE recipient standing for "the others" (below); `content` nil. A proven mention of
   the member sets `INSendMessageIntentDonationMetadata.mentionsCurrentUser`.
3. `INInteraction(intent:)`, direction `.incoming`, group identifier
   `fr.emse.canari.message-notifications`, `donate`. **Only in the donation's completion** is the
   content redrawn: `adoptCommunicationContent` copies the plain content without the avatar
   attachment (the face moves to the banner's left; a media thumbnail stays), calls
   `updating(from: intent)`, and swaps the result in as the best attempt, under `deliveryLock` and
   only while the run is unanswered. Then `finish`.

**No clock, no new fetch.** The step's one end is the donation's completion; if it never comes,
the system's expiry is the bound, it delivers the plain notification, and the trace's stage reads
`donate` - so a donation that hangs is visible in `nse_outcomes`, not hidden behind a timeout. The
face is read from local files only: the run that fetched the avatar for the attachment (unchanged,
as before) hands that file over, and a run whose attachment slot a thumbnail took reads the 24h App
Group cache alone (`cachedAvatar`) - it never fetches.

**The degraded path, and it is a signal.** A refused donation or a refused `updating(from:)` delivers
the plain notification (exactly the pre-2026-11-21 banner) and logs `WARN communication style not
applied - ...` with the error's type, domain and code, never its text. A payload that names nobody to
draw (no conversation id, no sender id, no sender name) is not a failure: `communication style
skipped reason=...` at `notice`. The applied case logs `communication style applied isGroup=...`.
No line carries a name or a message (`nativeLogContent.test.ts`).

**A group's one recipient stands for the others.** Apple draws a group only when `recipients` names
someone besides the sender and the member, and the extension does not know the members - the push
names the sender and the conversation only, and adding the member list to it would hand Google and
Apple what content-free push removes ([content-free push](../protocols/content-free-push.md)). So
the one recipient is an `INPerson` whose handle is the conversation id and whose name is the group's,
with no face. Reversible; the iPhone row "groups show their name" is its proof.

**What the app declares.** `com.apple.developer.usernotifications.communication` in
`canari_iOS.entitlements` - on the APP target only, as Apple asks; the extension's entitlements are
unchanged - and `INSendMessageIntent` in `NSUserActivityTypes` (`canari_iOS/Info.plist`, already
there for the share suggestions). Intents is autolinked by the extension's `import Intents`.
**The App ID carries the capability - portal step DONE 2026-11-21.** The profiles are named,
manual and stored as secrets (`APPLE_PROVISIONING_PROFILE`, see "iOS project"), so CI's signing
cannot add one: the owner enabled "Communication Notifications" on `fr.emse.canari` in the Apple
Developer portal, and the regenerated "Canari" distribution profile (expires 2027-07-11) replaced the
secret on 2026-11-21; the bench development profile `app.mobileprovision` was regenerated too
(expires 2027-11-21). Both carry the communication and time-sensitive entitlements. A profile
regenerated later without the capability fails a release at codesign ("profile doesn't include the
... entitlement") - the pull request's unsigned compile cannot see it.

**Erased at sign-out, and none made after it (review of #3938).** The donations name senders and
carry faces, so they leave with the account: `eraseAccountShortcuts` asks
`clear_conversation_shortcuts` on iOS too (Android's command for its `chat_<group>` shortcuts),
which deletes the donation group (`ShareSuggestions.clearMessageNotifications`,
[sharing](sharing.md#share-suggestions-ios---lot-s5)). Deleting is not enough on its own: a push
can still arrive after the sign-out (the server ends the push rows with the session, from an outbox that can lag), and its payload alone would
donate the leaving account's sender again. So:

- **No donation without a signed-in account.** The proof is `push_context.json` WHOLE in the App
  Group - written at sign-in, stripped of `baseUrl` by the sign-out (`keep_device_context_only`).
  Without it the step skips with `reason=no-account-context` (also the answer before the first
  unlock, when the file cannot be read: no donation is the safe side).
- **Strip first, erase second.** `clearAuthUnderway` hands `endPushRegistration`'s promise (which
  strips the context and never rejects) to `eraseAccountShortcuts`, whose notifications' half runs
  only once it settled.
- **The erase is OWED ON DISK, not in that promise** (re-review of #3938). The promise settles only
  after the FCM token deletion and a fresh token fetch - seconds offline - and an app swiped away
  meanwhile never runs what is chained on it. So the sign-out writes
  `notification_shortcuts_erase_owed` (`owed <n>`) with its two push marks, BEFORE the strip
  (`end_push_registration_files`, `push_registration.rs`); the erase reads `n` before asking the
  native side and settles exactly that `n` once it answered (`done <n>`, the count only grows, so an
  erase begun for one sign-out never settles a later one's), and a failed erase stays owed.
  `honourOwedNotificationErase` completes one still owed **at launch** (the root layout) and
  **before a session's push context is stored** (`storeSessionPushContext`) - before the extension's
  proof of an account exists again. The wipe of a revoked device keeps the mark, as it keeps the
  other two. Same mark and same honouring on Android, for the `chat_<group>` shortcuts. A mark that
  cannot be READ is erased anyway (never settled) with an `error` that says so. And a sign-out's
  own erase carries its TICKET - the count `end_push_registration` wrote into the mark, answered in
  `PushRegistrationEnd.eraseTicket` - and finds nothing owed only once that mark was settled (by a
  honour run before the next session's context): it skips, since erasing now would take the next
  account's fresh donations. A sign-out whose mark could not be written has no ticket and always
  erases - nothing durable proves its erase was done. Both `push_context.json` files (the app's
  and the App Group copy) are written tmp + rename, so a reader never takes half a file for a
  signed-out one.
- **A donation the sign-out overtook withdraws itself.** Each interaction carries its own id; when
  its donation completes, the extension reads the context again (`signedInUserId`) and, if it no
  longer names the donor, deletes exactly that interaction. A donation that completed before the
  strip was taken by the group delete; one completing after it is seen here - every order is
  covered, none by a clock. **The run is answered inside the delete's completion**, on its success
  and its error alike (an error logs `ERROR` with its type): answered beside it, the extension could
  be reaped with the delete still in flight.
- **And its banner is blanked, the iOS form of a push dropped after a sign-out.** The plain banner
  would still name the account that left's sender; an extension cannot suppress an alert push
  without the filtering entitlement (`LevelDecision`), so `blankSignedOutContent` delivers it with
  no title, body, face or sound, `passive` - what `applyCallControlContent` does for a call signal.
  Blanked BEFORE the delete is asked, so an expiry meanwhile delivers the blank one. **The expiry
  blanks too**: a run that drew a message records whose account it names (`namesContentOf`), and
  `serviceExtensionTimeWillExpire` blanks it when `signedInUserId` no longer names that account.
- **The extension erases its own donations: the app cannot (2026-11-27).** On `1.8.2` (iPhone 12)
  the sign-out's group delete and `deleteAll` both answered success from the APP process, the app's
  five share suggestions left the sheet, and two senders the extension had donated stayed:
  `INInteraction.delete` reaches what the CALLING bundle donated, and the extension is another
  bundle (the entry (entry deleted 2026-12-12)).
  So the extension keeps a ledger in the App Group store:
  - `message_donations_owner` names the account whose senders its group holds, written BEFORE
    every donation (`recordDonationsOwner`). A run donates nothing (no communication style, a
    `debug` line) while an erase is in flight in the process, while the pre-ledger erase below is
    not done, while the ledger still names another account, or when the ledger cannot be written
    (that one says ERROR).
  - **Every run, before it dispatches anything** (`settleMessageDonations`, from `didReceive`),
    decides on ids and one file's existence (`donationLedgerStep`): the owner is no longer the
    account `push_context.json` names (a sign-out stripped it, or another account signed in) ->
    erase; no owner and no `message_donations_ledger_era` marker (an install from `1.8.2` or older,
    whose donations name nobody) -> erase once, then write the marker. The erase deletes exactly
    the extension's own group (never `deleteAll`: the allowlist); on success it removes the ledger
    only if it still names the account erased, or writes the marker.
  - **No run waits on another.** The in-flight flag only stops donations; a run that meets it
    proceeds at once. The flag is reset by the erase's completion on success and failure alike, and
    the erasing run's own continuation then runs on a global queue. A completion that never comes
    costs that one run, which the system's expiry delivers.
  - **A permanent erase failure** (the delete keeps failing) is one ERROR per push, from the settle:
    `the donations of an account no longer signed in were not erased ... kept owed`. The ledger and
    the marker stay as they were, so every run tries again, and no run donates meanwhile: the
    banners stay plain (no face, no communication style) until a delete succeeds. That is the end
    state, by design - privacy before the style (principle 1).
  - **An overtaken donation it cannot withdraw** (`INInteraction.delete(with: [id])` failed after a
    sign-out) names its account in the ledger again (`reassertDonationsOwner`), so the next run
    erases the group for it.
  - The share extension does NOT read the ledger: a leftover sender preselects nothing in the page,
    which preselects only a conversation the signed-in account holds
    ([sharing](sharing.md#share-suggestions-ios---lot-s5)). **What the ledger cannot do:** run
    without a push. The senders stay in the sheet until the extension's next run: a push the server
    sends before its deregistration lands, or the next account's first one, which erases before it
    donates. Verified by compiling only in CI; the reading is in the entry.
- **Account deletion goes the same way.** `SettingsDangerZone` ends in `clearAuth('account-deleted')`
  and another tab's deletion in `clearAuthLocally`, both `clearAuthUnderway`: the same strip and the
  same erase.

**A group's mention declares its recipient count.** `INSendMessageIntentDonationMetadata.recipientCount`
overrides the recipients array's count and is 0 unless set, which would draw a group's mention as a
direct message. A mention in a group declares 2 (`mentionedGroupRecipientCount`: the member and the
stand-in, the smallest group) and in a DM 1; the real count is not known here and is not sent.

**The stand-in may surface in Siri's suggestions.** The recipient that stands for a group's other
members is an `INPerson` named after the group, with `suggestionType: .none`, so iOS never proposes
it as a contact. Siri may still offer it among Canari's conversations - as it may the share
suggestions' groups - a known effect, said here so a reader of the phone does not take it for a
person.

**An unreadable face is said apart from a missing one.** The face file is read with a `do`/`catch`:
`source=initials-no-face` when none was held, `initials-face-unreadable` (and a `notice` with the
error's domain and code) when it was held and could not be read; the initials disc is drawn in both.

**Principle 1 - "Vos messages sont à vous"** ([principes](../../principes.md), the first and the one that wins).
What this adds, and where it goes:

- **No request leaves the phone that did not before.** The step makes no network call; the face is a
  file the extension already had.
- **The donation stays on the device.** `INInteraction.donate` writes to the system's on-device
  interaction store (what Siri suggestions, the share sheet and Focus read); Apple documents no
  upload of a donation, and nothing here asks for one. What Apple says beyond that - Siri
  suggestions synced between the member's own devices through iCloud, end-to-end encrypted - is
  Apple's statement, not measured here.
- **What the donation holds is what the banner already shows**: the sender's name and face, the
  group's name, and two opaque ids. **Never the message**: `content` is nil. The banner's body, which
  iOS already held before this change, is unchanged.
- **What changes for the member**: those names may now be suggested by the system (share sheet,
  Spotlight, Siri suggestions), as the iOS share suggestions' already are (register row C22, the
  privacy policy's iPhone row - both updated), and they are erased at sign-out.

**The share-suggestions setting does not stop these donations** - owner, 2026-11-21:
*"Non, comme sur Android"*. "Suggestions dans le partage" covers the share suggestions only, as on Android, where
the notifications' `chat_<group>` conversation shortcuts are published whatever the setting. Weighed
against principle 1 ([principes](../../principes.md)): the donations hold no message and never leave the phone, the member is TOLD -
register row C22 and the privacy policy's iPhone row say that message notifications hand iOS their
sender's name and face whatever that setting, and that only a sign-out erases them - and turning the
setting off still removes the share sheet's own suggestions.

**What is NOT covered.** A banner the APP draws while it is alive (`canari_push.mm`
`CanariShowMessageNotification`) stays plain; the extension draws the push banners.
**Compiled by CI only; owed on the iPhone 12** - Focus with Canari allowed lets a message through,
Focus without it holds it back, the avatar shows, groups (and their mentions) show their name, a signed-out phone donates nothing
(backlog).

**Reactions are communication notifications too (owner, 2026-12-22)** - the first sentence above
no longer holds for a reaction to a private message (salons still stay plain). A reaction banner
drew the plain app icon plus a purple "?" disc: `applyReactionContent` read `userInfo["title"]`, but
the push's title is `aps.alert.title` (never a key of the payload root), so an actor with no
conversation nickname was nameless, the face and initials went unnamed, and `attachInitials("")`
drew the `"?"` fallback letter. Now: the name is the alert title already on `content.title` (never
the generic `Canari`); `attachInitials` draws nothing for an empty name; and the reaction ends in the
same `applyCommunicationStyle` step as a message, the actor being the sender.

**Groups, before and after.** A group MESSAGE push declares `isGroup`, the device titles it from its
own `group_names.json` copy (else the members' first names, else "Conversation de groupe"), the
sender is the subtitle, and the donation carries `speakableGroupName` and the stand-in recipient. A
group REACTION used to declare no kind and be titled with the actor, as if a DM; `mls/notify-reaction`
now sends `isGroup` (`conversationIsGroup`: the one boolean column a message push already reads - a
KIND, never a name, nothing new for FCM or APNs; absent for a salon or an unreadable row) and the
extension gives it the group rendering above, the actor as speaker. Android reads the same field in
`handleReactionNotification`, and the WebSocket frame sends the same kind and held title
(`reactionConversationKind` in `nativeNotification.ts`, called by `notifyInboundReaction`), so the
frame and the push of ONE reaction draw one shape whichever arrives first; a salon is sent as NOT a
group and Kotlin keeps `channel_` ids plain too. The post is titled with the group
(`ConversationShape`) instead of the actor. The actor's name is resolved on the SERVER
(`reactionActorName`), never taken from the reacting client; unknown, the title is the app name and
the device names the actor (iOS: nickname, else the alert title). **The `?` fix covers both platforms**: iOS draws no
disc for a nameless actor; Android requires a large icon on that path, so it draws the app's own
mark (`canariMarkBitmap`), never an initials disc. The frontend no longer sends `actorName`.

**A reaction is now also donated as an incoming `INSendMessageIntent`**, exactly like a message: it
can break through a Focus for a person the member allowed, and it enters Siri's conversation history.

**What was verified, and how.** The server payload (`isGroup` group, DM, absent for a salon) and the
Swift and Kotlin sources by `iosCommunicationNotifications.test.ts` (source-reading, as for the
message path); nothing here compiled Swift or Kotlin and nothing ran on a phone, so the iPhone and
Android readings are owed (a reaction from a person with no photo and no nickname, direct and in a
group).

### The extension's copy of the state follows every write (2026-11-05)

**The defect** (owner: blocks `1.6.5`). On the iPhone 12, `1.6.5-alpha.1`: a DM created from the
foreground, the app killed with `ios.mjs terminate` (an OS death, not a user swipe), then two
messages pushed in that DM - both banners read `Nouveau message de <sender>`; a salon push in
between read its text. The syslog of that run (Objective-C lines are readable on a store build) gives
the mechanism: process `31805` mirrored to the App Group at `didBecomeActive` (12:03:52) and never
again - no `willResignActive` before `Target app was terminated` (12:11:42); the extension ran at
12:11:50; the next process, launched in the background at 12:12:26, mirrors only at its
`didBecomeActive` (12:15:11), so the second DM push (12:14:52) met the same copy. The copy predated
the DM, so the ladder can only have found no such group (`group-absent`, the generic line) - READ
FROM THE CODE, since every Swift `NSLog` of the extension arrived `<private>` and its `cause` could
not be read. The salon was untouched because its key group was older than the activation.

**The fix.** The copy was made at `didBecomeActive` and `willResignActive` only (`canari_ios.mm`,
`CanariMirrorPushStateToAppGroup`), because "there is no Rust write hook to mirror on". There is
one now: every write of the slot goes through `write_slot_mls_bin` (`concurrency.rs`) - the
foreground checkpoint, `save_mls_state`, the re-sealed legacy snapshot and the background engines'
compare-and-swap - which, under the same hold of `mls_bin_write_lock`, makes the App Group copy the
slot's (`refresh_extension_copy` -> `sync_extension_copy`, the same code an account switch uses).
**The compiler refuses any other writer** (2026-11-06): `write_mls_bin_atomically` is private to the
module `slot_file` in `concurrency.rs`, whose only other item is the follower-taking writer - it
replaced a source scan (`only_the_slot_writer_writes_mls_bin`) that did the same job one layer lower.
The copy is an APFS clone where the volume allows it (`std::fs::copy`), and its time is in the
`[MLS_ACCOUNT]` debug line. The activation mirror stays for the secret (the seed mirror lives in the App Group since 2026-11-17,
[channel-encryption section 27](../protocols/channel-encryption.md#27-the-iphone-held-two-seed-mirrors-and-the-one-without-the-extensions-seeds-won---fixed-2026-11-17)); its `mls.bin`
and `push_context.json` halves re-copy files that are already followed. The bench
commands' deliberate damage (`commands/bench.rs`) is not followed: a CORRUPT row measures the app.

**Owed:** the same reading on a build carrying this (`ios.mjs terminate` after a foreground DM), and
the extension's `outcome=` line, now readable, saying `decrypted`.

**`push_context.json` follows every edit too (2026-11-06).** The same defect waited in the context:
it was copied into the App Group only by the activation mirror, so an account switch in the
foreground followed by a foreground kill paired account B's state (which follows every write) with
A's context, and the extension drew a generic banner. Every edit of the file - `store_push_context`,
`store_device_identity`, `set_push_context_locale` and the sign-out strip - now goes through
`write_push_context_file` (`push.rs`), which writes it and makes the extension's copy follow
(`sync_push_context_copy`: tmp + rename, or the copy removed when the app holds none), under
`PUSH_CONTEXT_LOCK`, which every edit already held. The activation mirror no longer copies the file
itself: it calls `canari_ios_mirror_push_context_to_app_group`, which copies it under the same lock,
so a mirror can no longer read the file before an edit and write its copy after the edit's own.
`iosMlsMirror.test.ts` holds both halves. **Owed on the iPhone 12:** an account switch A -> B in the
foreground, `ios.mjs terminate`, a DM pushed to B - its banner drawn with its text.

**The extension's lines are readable.** `NotificationService.swift` logs through
`NseLog.log` (`Logger`, subsystem `fr.emse.canari`, category `nse`); every interpolation names its
privacy, `.public` for ids and id prefixes, counts, states, outcome reasons and error domains and
codes. `nativeLogContent.test.ts` refuses an interpolation with no privacy argument there, on top of
its content scan. **And every other Swift line since 2026-11-06**: the keystore patch
(`KeystoreLog`, category `keystore` - its failed background keychain write is the one that leaves
every push generic), the system-components patch's button (`PendiNav`), the custom-tabs plugin
(`CustomTabsLog`) and the gallery plugin (`GalleryLog`) log through a `Logger`, the two packages
whose floor was iOS 13 raised to 14 for it (the app's floor is 16). `nativeLogContent.test.ts`
refuses a Swift `NSLog` in ANY `.swift` file under `gen/apple`, `patches` and `plugins`, the set
derived from the tree, and its content scan reads the two plugins too.

**A frame ahead of the stored state is not called a failure (2026-11-06).** Since #3042 Rust answers
`mls-refused` with `kind: EpochAhead` for a frame whose cleartext epoch is ahead of the extension's
copy - the designed case after any commit, which the commit catch-up reads. The ladder's line was
still `direct decrypt failed ... locality=...`; it reads the kind now (`refusalKind`) and says
`frame ahead of the stored state ... - the commit catch-up reads it` at `info`, Android's `Log.d`
twin. Every other refusal keeps the failure line.

**A salon banner names its speaker (2026-11-01), the iOS half of Android's `ChannelBannerAuthor`.**
Both Apple composers (the NSE's `handleChannelMessage`, `canari_push.mm`'s `CanariHandleChannelMessage`)
used to set no author subtitle except on a mention of the reader, and to draw the SALON's letter
whenever the face was missing - the shape the owner read on Android `v1.6.0` ("G" for `#général`).
One rule per composer now (the NSE's `channelBannerAuthor`, `CanariSalonSpeaker`), with the same
three answers and reason codes as Android:

- **Named**: the open PROVED the author - the native answer's `authorProven`, `true` only under a
  v2 session (`background.rs` `open_graine_push`) - and `display_names.json` names them. The
  subtitle is their name (or "<name> vous a mentionné" on a mention), the image their face or their
  initials.
- **Unnamed**: a v1 session (`v1-session`: it opens for whoever the push names), a push naming
  nobody, or a proven author the file has no name for. The subtitle is "Quelqu'un", the image the
  "?" disc, **no photo**, and the mention line names nobody either.
- **Unproven**: a blind banner. No subtitle, the "?" disc.
- **One log line**, `[SALON_AUTHOR] author UNNAMED reason=...`, prefixed `WARN` only for a fault
  (`unreadable`, `no-names`, `no-sender-id`, `no-account`).
- **One read of `display_names.json` per banner, its reason said once.** The speaker, the mention
  line and the tokens share one book (the NSE's `DisplayNamesReader`; `CanariNameBook`, which the
  ObjC handler hands to `CanariShowMessageNotification` as `salonNames`). Whichever reads first says
  why the file names nobody: the speaker's line above, or - when the speaker rule did not read it (a
  v1 row, a push naming nobody) - `[SALON_AUTHOR] display_names.json names nobody reason=...` from the
  tokens, at the same levels. The NSE decides the speaker before rendering the tokens for that.

Only the JSON literal `true` proves (a CFBoolean: `isJSONTrue`, and the same test in `canari_push.mm`; a
JSON `1` does not). An older native library answers without `authorProven`, which reads as not proven: such a build
names nobody rather than the server's claim. **Compiled by the App Store workflow only, owed a
reading on the iPhone 12** ([backlog](../plan.md#readings-owed)).

#### What the extension did, in the app's log (2026-11-01)

**Reported by the owner from a real user on iOS 1.5.3: iPhone notifications show no content, and the
user's exported log held nothing about it** - the extension logged through `NSLog` only, which a
tethered Mac's Console.app sees and nothing else. Three changes, one pull request
(its backlog entry was withdrawn by the owner on 2026-11-03, unreviewed for too long):

- **The outcome log.** `NseOutcomeLog` (in `NotificationService.swift`) appends ONE line per
  notification to `nse_outcomes.ndjson` in the App Group: `outcome` (`decrypted`, `fallback`,
  `server-content`, `call-blank`, `seen-trend`, `expired`), the first `cause` found (`no-push-context`,
  `no-device-key`, `no-proto`, `proto-fetch-failed`, `state-absent`, `refused-for-good`,
  `locality-unknown;direct=<token>`, `catchup-failed;direct=<token>`, `group-absent;direct=<token>`,
  `no-seed`, `no-ciphertext`, `not-opened`, where `<token>` is Rust's refusal reason of the direct
  decrypt), the last `stage` reached, `ms`, `peakMB` (the physical footprint, which jetsam holds an
  extension to) and `stateKB` (the size of `mls.bin`). A `cause` is written for `fallback` and for
  `expired` (the stage it reached) only. Rotated to `nse_outcomes.1.ndjson` past 32 KiB, so the
  pair stays bounded. Both sides `flock` `nse_outcomes.lock` - **the extension never waits for
  it**: it sits on the path that hands the content back, so the extension takes it `LOCK_NB`, and
  when the app holds it the run's line is written atomically as `nse_done.<pid>.<n>.json`, and
  only THEN is its marker removed - so the app's listing sees the marker, the done record or both,
  never a marker carrying an outcome and never neither. The app consumes a done record like a line.
  A short append is cut back (`ftruncate`) to the size measured under the lock before it, so no
  torn line stays to glue itself to the next one. Every append that does not land returns its
  cause as a typed value (`Appended`: busy, lock or log not opened, not measured, short write cut
  back or not), and the done-record line names THAT cause - a busy lock is only one of them. Every
  `Trace` property is read and written under the run's lock, because the expiry reads it on another
  thread while the decrypt writes it.
- **`killed`, the outcome no run can write.** Each run keeps an in-flight marker
  `nse_inflight.<pid>.<n>.json`, stamped with the device's continuous uptime (`up`,
  `mach_continuous_time` ticks, sleep included, reset by a reboot), rewritten at every stage, removed
  with its line - under the run's lock, and never rewritten once the run has ended, so an expired run
  cannot come back as a marker. **The boot proof is one-sided** (2026-11-06): the app reads its own
  uptime AFTER reading every marker, and a marker whose `up` is GREATER was written before a reboot -
  an uptime never goes back within one boot. A marker of an earlier boot stamped below the reading is
  left to the pid proof. It replaced `kern.bootsessionuuid`, compared for equality, which the
  extension's sandbox refuses with `EPERM` (iPhone 12, `v1.6.5-alpha.2`, `[CanariNSE] outcome:
  kern.bootsessionuuid unreadable errno=1` at every cold launch): no marker ever carried it, so that
  proof never ran. `kern.boottime` stays refused - Darwin recomputes it when the clock is stepped, and
  it would call a live run killed. The uptime is a clock read, not a filtered sysctl (its bench reading is owed).
  **A run's identity is `(pid, at, n)`**: `at` is a millisecond and two runs of one process can
  start in the same one, so the sequence `n` its file names carry is written into its record too
  (and kept by the allowlist - a per-process counter from 1, no more personal than `pid`). A marker
  whose run's line was already taken (same identity) is removed uncounted, alive or not; otherwise
  the app turns the marker of a process PROVEN gone (stamped ahead of the app's uptime, or
  `kill(pid, 0)` answering `ESRCH`) into a `killed` line carrying the stage and footprint it
  reached - **but only when the app's own removal of that marker is what removed it**. A proof of
  death is not a proof the run never ended: between the listing and the proof the run can write its
  done record, remove its marker and exit. It removes its marker before handing the content back,
  so a marker already gone (or a done record of the same `<pid>.<n>` now present) means the run
  reached its end, and its line arrives as that done record - never also as `killed`. A marker gone
  before the app even read it is the same finished run, not an unreadable one. A live or
  unknowable process keeps its marker - no clock - and at most 64 are kept, the oldest beyond that
  removed with a warning. A file the run removed between the app's listing and its removal is
  "already moved", not an error; a done record the app fails to remove is withheld (logged ERROR)
  and handed over by the drain that does remove it, so one run is never two lines, and one it
  cannot READ (other than "not found") is kept, never removed - removing it would lose the outcome
  AND the twin that keeps its dead marker from being counted `killed`. A dead run's marker the run
  itself removed after the listing, with no done record beside it, is a run whose done-record write
  failed: not a kill, and logged as an outcome lost. **The known residual:** a finished run whose
  marker unlink fails TWICE - once in the extension, once at the app's drain `k` - is counted
  `killed` at drain `k+1`, since nothing names its line any more; both failures are logged at
  ERROR (the extension's in its `NSLog`, the app's in its own log), so such a `killed` is never
  silent.
- **The drain.** `take_nse_outcomes` (`commands/nse_outcomes.rs`) takes both files, the done
  records and the dead markers under the lock and re-serialises each line through a TYPED
  allowlist (numbers for `v`/`at`/`ms`/`peakMB`/`stateKB`/`pid`/`n`, enums for `outcome` and `stage`,
  and for `kind`/`cause` a code token `^[a-z0-9_-]+(;direct=[a-z0-9-]+)?$` with no digit and no
  UUID shape), so nothing but codes and numbers can reach a log; `nseOutcomes.ts` writes them as
  `[NSE_OUTCOME] {...}` plus a per-outcome summary line, at login and at every resume. No text,
  name or id is ever written.
- **A chat link is built from an id only.** Every `fr.emse.canari://chat/...` the app or the
  extension builds goes through `CanariChatLink` / `NotificationService.chatLink`, which refuse a
  value outside `^[A-Za-z0-9_-]{1,128}$` (logged by its length); a payload's own `deepLink` is
  opened on a tap only when its scheme is `fr.emse.canari`, and is logged by its shape only.

**The extension's deployment target was 18.2 since it was created (2026-07-21)**, while the app
installs from 16.0: iOS does not run an extension whose minimum is above its own version, and says
so nowhere, so every iPhone on 16.0-18.1 showed the server's generic banner. All targets are 16.0
now, and `csp.test.ts` refuses any other value. **And the tap no longer depends on the extension:**
the server's message and salon pushes carry no `deepLink` (the extension writes it), so a tap on a
banner the extension never rewrote opened the app on nothing. `CanariTapDeepLink`
(`canari_push.mm`) derives `chat/<groupId>` / `chat/channel_<id>` from the clear fields when the
payload has no link (`iosTapTarget.test.ts`).

**Which banner says what.** `Nouveau message` exactly (the server's `APNS_FALLBACK_BODY`) means the
extension never handed content back: not loaded, killed or crashed. `Nouveau message de <name>` or
`Vous avez reçu un message chiffré` means it ran and fell back (`fallbackText`) - and its line now
says why.

**It also never sees a silent frame, so it can never cancel anything.** The extension runs on
`mutable-content: 1` ALERT pushes only; a `content-available: 1` background push is MEANT for the app.
So `channel_read` (the frame that clears a salon's notification after it was read on another device)
is the app's to handle, and listing it in the extension's switch (as it was until 2026-08-16) is a
branch that cannot execute. The removal itself must key on `threadIdentifier`, since the identifier
differs between the two posters - see [social-service](../services/social-service.md) "Cross-device
read dismissal".

#### Silent frames reach the app through a method Canari ADDS (2026-10-17)

Until 2026-10-17 a silent frame reached **no Canari native code**, backgrounded or in the foreground
(`willPresentNotification` fires for alerts only). The hook only REPLACED an existing
`application:didReceiveRemoteNotification:fetchCompletionHandler:`; wry's delegate has none and
Firebase's proxy found no delegate at configure time, so every launch of the iPhone 12 bench logged
`remote notification hook NOT installed` and no `channel_read` dismissal ever ran on iOS.

Now (`canari_push.mm`):

- **`class_replaceMethod` ADDS the method**, chaining to any later wry implementation - the APNs
  token hook's technique. The application's delegate is then re-assigned once
  (`CanariReassignAppDelegate`), because UIKit records which optional methods a delegate implements
  when it is SET; Firebase's own proxy does the same after it swizzles. **And, like Firebase, it then
  keeps the delegate in a static strong reference**: `UIApplication.delegate` does not retain, and
  without that copy `v1.3.0-alpha.1`/`-alpha.2` aborted whenever the accessibility tree was read and
  never received the APNs token (P1 of 2026-10-19 in [backlog](../backlog.md): a dead responder in
  the chain is read from `pymobiledevice3 crash pull`; that it is the delegate is inferred, and a
  becoming-active log line settles it).
- **Only a silent frame is acted on** (`CanariIsSilentFrame`: `content-available: 1` and no
  `alert`); an alert stays the extension's (killed, background) and `willPresentNotification`'s
  (foreground), or it would be drawn twice.
- **What a woken process may do is an allowlist, each item a dismissal**
  (`CanariHandleBackgroundFrame`): `channel_read` clears the salon; an MLS `message` frame whose
  cleartext `senderId` is ME (my own read receipt or own-device copy) clears that conversation,
  decrypting nothing; `call_ring_end` ends a CallKit ring. Every other kind - a Welcome, a
  `welcome_request_pending`, a peer's receipt, a commit - is logged `NOT acted on`: the two Welcome
  kinds would be the first background MLS write an iPhone has ever run, and wait for the
  background-join row fix ([backlog](../backlog.md)). The `isWelcome` and `process_queue` branches
  of `CanariHandleFcmData`, which only a silent frame carries, are therefore reached by nothing on
  iOS; its `welcome_request_pending` branch was the same and was deleted on 2026-10-22 (it wrote the
  add before the server answered - [chat-delivery](../services/chat-delivery-mls-background-welcome.md#how-it-works-today)).
- **`mail_check` (2026-11-29), the one item that is not a dismissal**: the server's periodic wake for
  the new-mail watch (iOS path A). `CanariHandleMailCheckFrame` holds a background task and runs the
  ONE page check the `BGAppRefreshTask` runs too (`CanariRunMailCheck`, `canari_ios.mm`): pending until
  the page appears on a cold launch, completed once, dropped by the background task's expiration
  handler. It reads the school mailbox from the page and writes no MLS state
  ([mail-client-transport](../mail-client-transport.md#as-built---lot-4c-the-iphones-periodic-mail-check-ios-path-a)).
- **The completion handler is called once**, after the removal has been issued and any chained
  implementation has answered: early lets iOS suspend the process with the removal queued, never
  makes iOS throttle later wakes.

The `remote-notification` background mode was already declared, so whether iOS wakes the process is
not what changed - what runs when it does is. Pinned by `iosSilentFrames.test.ts` (Objective-C++
compiles only on the macOS runner). **Owed, on the iPhone 12 bench:** the launch line `remote
notification hook installed`, then a salon read on another device clearing the iPhone's banner with
`[CanariPush] type=channel_read - clearing notification` in the syslog, app backgrounded and app
foregrounded.

### CallKit (VoIP pushes)

When the app is killed, incoming calls use CallKit via direct APNs VoIP pushes:

1. Caller's client → `POST /api/calls/ring`
2. Backend sends APNs VoIP push (ES256 JWT, topic `<bundle>.voip`)
3. `PKPushRegistry` delivers → `CanariReportIncomingCall`
4. User answers → `pending_call_accept.json` written → accept deep link fired
5. App unlocks → TS store drains pending accept → `CallService` auto-accepts

VoIP push tokens are persisted to `voip_token.txt` and registered via `/api/mls/push/register` (`voipToken` field).

### Force-quit constraint

Once the user swipes the app away on iOS:
- **No** silent `content-available` data pushes are delivered
- **No** `BGTask` runs until manual relaunch
- Visible (`mutable-content`) alert pushes still arrive and wake the NSE
- Background state-sync only resumes on next app open
- The new-mail watch's periodic `mail_check` push (a silent one) stops too: a swiped-away iPhone gets
  no new-mail notice until it is opened again. The alert-based path B, filtered by the NSE, would have
  lifted it; Apple refused the entitlement and it is abandoned, so this is a closed known limit ([mail-client-transport](../mail-client-transport.md#path-b---the-notification-filter-abandoned-2026-12-31))

Android has no equivalent restriction.

### The native iOS tab bar

**In the iOS app the bottom bar is a native `UITabBar`, not HTML** (user, 2026-09-29: the Apple
Liquid Glass chantier). It comes from `tauri-plugin-system-components` and floats over the WebView:
a Liquid Glass pill on iOS 26 when the app is built with Xcode 26 or later, the classic translucent bar
before. Everything else - web, Android, an iPad at `md` width - keeps `BottomNav`.

| Concern | Where it lives |
|---|---|
| The dependency | `src-tauri/Cargo.toml`, `[target.'cfg(target_os = "ios")'.dependencies]`, **`=0.1.8` exact, PATCHED** from `patches/tauri-plugin-system-components` |
| Its registration | `src-tauri/src/lib.rs`, under `#[cfg(target_os = "ios")]` |
| Its permission | `capabilities/ios-system-components.json`, `platforms: ["iOS"]`, listed in both `tauri*.conf.json` |
| The JS API | `@sosweetham/tauri-plugin-system-components-api`, exact `0.1.8` |
| The bar | `components/navigation/NativeTabBar.svelte`, mounted by `routes/+layout.svelte` |
| The places, the glyphs and the dot | `MOBILE_NAV_PLACES` (`navigation/places.ts`), `PLACE_ICONS` (`navigation/placeIcons.ts`) and `placeBadge` (`navigation/placeBadge.svelte.ts`), all shared with `BottomNav` |
| The glyphs as bitmaps, and the yellow | `mobile/nativeTabIcons.ts` |
| The Xcode | `ios.yml` and `ci.yml` require `^27.0` on the `xcode-27` runner (the iOS 27 SDK App Store Connect requires from April 2027, ITMS-90725); a toolchain older than 26 builds the classic bar WITHOUT an error ([cicd](../cicd.md#the-ios-toolchain-is-pinned-xcode-27-since-171)) |

**The same bar, drawn natively.** The four places, the unread dot (an EMPTY `badgeValue`, UIKit's
dot, never a count), and the same visibility: not on the login page (not mounted there, so it
never flashes), hidden - not unmounted - while the keyboard is up or a conversation is open, and
hidden at `md` width like `md:hidden`. A tap `goto`s the place; the ROUTE drives the selection
back (`selectTab`). What the bar covers is the plugin's `getTabBarInsets`, written to
`--bottom-nav-reserve` - the one variable `.page-scroll-wrap`, `.mobile-nav-inset` and the
keyboard's scroll padding reserve (`app.css`), whose web value is the web bar's `3rem` + its 1px
border + the safe area. Below iOS 26 the bar is the CLASSIC full-width `UITabBar` and its measured
inset is its own height (83 on a notched iPhone), so an opaque classic bar sits flush on the content
like the glass pill; which phone gets which chrome is tabled in
[design-reference](design-reference.md) (the report of 2026-11-22, a `1.6.x` build).

**Two limits taken knowingly, and one the patch removed:**
- **Icons only, and VoiceOver names no tab** (user, 2026-09-29). The plugin's `title` is both the
  visible label and the accessible one, with no separate accessibility label; the web bar draws no
  text, and the user chose icons over labels knowing the tabs are announced without names. Names
  come back with a `title`, or with a patched plugin.
- **`selectTab` cannot clear a selection**, so on a page outside the four places (a profile, the
  calendar) the last one stays lit, where the web bar lights none.
- **The plugin's keyboard guard is REMOVED (user, 2026-09-30).** Upstream installs one at load,
  with no switch: after every keyboard dismissal it resized the WebView by 0.5 pt and back, 100 ms
  later, to make WebKit re-measure. Canari already resizes that frame itself on every keyboard frame
  change (`CanariApplyKeyboardLayout`, [above](#ios-shrinks-the-webview-and-that-is-the-same-decision-taken-twice)),
  so the guard was a second native owner of one frame. The `v0.18.32-alpha.1` build carried it;
  the patch deletes `KeyboardViewportGuard.swift` and its installation. What it repaired - a layout
  viewport left short after the keyboard leaves - is `CanariApplyKeyboardLayout`'s to hold, and is
  owed ONE look on an iPhone: dismiss the keyboard and the bottom bar must sit on the screen's edge.

**NO MODAL CAN COVER IT, SO IT HIDES UNDER EVERY ONE (2026-09-30).** The web bar sits in the page's
stacking order, so a modal's `z-index` paints over it; the native bar is drawn ABOVE the whole
WebView, and no web layer can reach it. On the bench iPhone it stayed on top of the post composer,
hiding "Publier" and the attachment row, and it stayed TAPPABLE over every dialog - a tab could
navigate away from under one. Every surface that covers the screen now declares it with
`use:coversScreen` (`$lib/actions/coversScreen.svelte.ts`) on its backdrop - `Modal`, `ModalOverlay`,
`SidePanel`'s scrim, `FullScreenViewer`, `MessageMobileActions`, `EventFormModal`, `PaymentModal`, the
expanded `CallOverlay`, the sidebar drawer, `FloatingSurface`'s sheet, the carte editor's full page -
and the layout adds `!screenCover.covered` to the bar's `visible`. **A new overlay that skips the
action brings the defect back**, and nothing but an iPhone would show it: put it on the backdrop, the
one layer mounted exactly as long as the surface is open.

**A failed setup hands the bottom back to the web bar, at error level** - an app with no navigation
is worse than the wrong bar, and the line accuses the build that was meant to have it.

**The web bar's glyphs - in the text colour, the selected one in yellow, and NOTHING tinted (user,
2026-09-30).** The first build drew SF Symbols in iOS's blue; the second tinted template glyphs with
the yellow as the bar's `tintColor`, which on iOS 26 tinted the bar's glass as well, and left the
resting glyphs in the system grey. Each tab now gets TWO bitmaps, already coloured, and the plugin
draws both as they are (`.alwaysOriginal`): `image` in the theme's text colour (`text-text-main`,
`#050505` light, `#e4e6eb` dark - "black" at rest, since black would vanish on the dark bar) and
`selectedImage` in the web bar's active colour (`text-amber-600 dark:text-amber-400`, `#e17100` /
`#ffb900`). No `tint` is passed at all. `lucideIconPng` mounts the same Lucide component `BottomNav`
draws, in the given colour, and rasterises it at 3x into the plugin's 26 pt box; `classColorHex`
reads a class list's colour off a probe element, through a 1 px canvas because the tokens may be
`oklch()`. Measured in WebKit: both states, both themes, the four glyphs.

**The plugin has no selected image, so that is the patch** - `TabItemArgs.selectedImage`, marked
`CANARI PATCH` in `ios/Sources`, beside the removed keyboard guard (above). **AND IN `src/models.rs`,
WHICH THE FIRST PATCH MISSED (found 2026-09-30, before any iPhone had looked):** Tauri runs a plugin's
RUST command first (`webview/mod.rs`: the native plugin is called only when Rust handles nothing), so
the arguments are deserialised into the Rust `TabItem` and serialised again for Swift - and a field
Rust lacks is dropped without an error. The `v0.18.32-alpha.2` build therefore drew the selected tab
in the resting colour. `systemComponentsPatch.test.ts` now reads both halves and fails on any field
Swift decodes that the Rust struct in front of it does not carry; on its first run it also found
upstream's `itemPositioning`, dropped the same way (unused here, carried now). A later patch adds a
command, `set_tab_bar_interactive` (2026-11-04): the bar takes no touch under the guided tour's
backdrop ([guided-help](guided-help.md)); its JS name is pinned by `nativePluginCommands.test.ts`,
its Swift/Rust argument pair by `systemComponentsPatch.test.ts`. **Show and hide are ordered the
same way** (2026-11-04): upstream's `show_tab_bar` / `hide_tab_bar` are ASYNC Rust commands, each on
its own runtime worker before the hop to the main queue, so a hide quickly followed by a show (the
keyboard closing as a conversation opens) could reach UIKit reversed and leave the bar in the state
the layout had left. Both now take `TabBarVisibilityOptions { seq }`, invoked by name through
`invokeSequenced` (`systemComponentsCommands.ts`) instead of the published JS API, which sends no
argument. ONE mechanism serves the three commands: the page stamps every call from one rising
counter, and Swift's `CommandSequence` - one instance per state (`interactiveOrder`,
`visibilityOrder`), both reset by a configuration - drops a call older than the last one it applied.
A sync Rust command is NOT the alternative: it runs on the main thread and would block it waiting
for Swift, which answers from `DispatchQueue.main.async` - a deadlock. The race was read off the
shape, never seen; owed on the iPhone is only that the bar still shows and hides with the layout (a
conversation opened and left with the keyboard up, the bar back on the list) - a dropped call logs
`[pendi-nav][native] showTabBar/hideTabBar seq=N dropped`. The crate is otherwise
byte-identical to 0.1.8 and carries its MIT text, which the published crate omits. A theme change
redraws both states and reconfigures the bar. **The redraw is keyed on the two COLOURS read off the
DOM, never on `themeStore.isDark`** (2026-10-01): the bar's `onMount` runs before the root layout's
`themeStore.init()`, so on a phone in dark mode the first glyphs were drawn dark while the store still
said light, were filed as light, and the switch to light found "light" already drawn - the resting
glyphs stayed `#e4e6eb` on the light bar until a relaunch. Since the plugin REBUILDS its items on
configuration - clearing every badge - the dot is sent again after each one.
**A badge is sent only for a tab the plugin holds** (2026-12-05): `places` leads the bar while a
reconfiguration is in flight (the Mail gate opens a few hundred ms after load, the glyphs are still
drawing), and `setBadge('mail')` reached a 4-tab bar, refused with `unknown tab id: mail` once per cold
start. The effect iterates the ids `configureTabBar` last answered (`configuredIds`), and that answer
re-runs it for the new tab.
**The places are read ONCE per configuration, and a rebuild is decided from what the bar HOLDS**
(2026-12-06, iPhone 12, `1.9.0-alpha.2`). `configure()` read `places` three times across its awaits -
for the glyphs, for the items, for each item's glyph - and the Mail gate opens 157-320 ms into a cold
start, when `/api/version` answers. Opening while the glyphs drew left `icons.mail` undefined: a
`TypeError`, and the web bar for the session (`the native tab bar could not be configured`, four
times in the in-app log between 2026-12-01 and 12-04). Opening between the mount's read and
`native` was swallowed by the rebuild effect, which took its FIRST value as the mount's own and
recorded the five ids as configured: four tabs for the session, no Mail badge (seen after a cold
start from a notification). Now `configureOnce` takes the list once and draws, offers and records
that one list; `configure` runs ONE pass at a time (a pass asked for meanwhile is owed and runs
after, so two answers can never land out of order) and loops while `places` differs from
`configuredIds`; and the rebuild effect compares `places` with `configuredIds`, never with a value
it saw first. The selection follows the same fact (`selectTab` only for a tab in `configuredIds`:
a cold start from a mail notification lands on `/mail` before the bar holds Mail), and so does a
theme change (redrawn when the DOM's colours differ from those the held glyphs were drawn in). **A
refused pass after one succeeded keeps the native bar** at error level, with its last good list, and
is not retried until the next change; only a refusal before any pass hands the bottom to the web
bar. **A pass that outlives a destroy configures nothing**, and the mount's setup removes a bar the
plugin already holds, since `onDestroy` removed none while the status was `pending`. The visible 4-then-5 rebuild of every cold start was the gate being `off` until the
live answer; it is closed by the persisted mail-mode hint ([mail-client](../mail-client.md#the-tab-offline-2026-12-06)).
Android has no native bar: `BottomNav` draws `places` in one synchronous `{#each}`, so there is no
second read to disagree with the first.

**Nothing here has run on an iPhone.** `NativeTabBar.svelte.test.ts` pins what Canari ASKS of the
plugin (mocked); `ios.yml`'s dispatch compiles the Swift; how the bar LOOKS, where the reserve
lands on a notched phone, and the bar's place after a keyboard dismissal without the guard are owed
on hardware.

### The conversation's native glass chrome

**WP-G2 (user, 2026-09-30): in the iOS app the conversation's header pieces and the composer's "+"
are real Liquid Glass.** WP-G1 draws them in CSS glass in both phone apps
([chat](modules/chat-thread-gestures.md));
on iOS each piece is DOUBLED by a native UIButton in the glass configuration - which refracts the
thread under it, where CSS can only blur it. Android keeps the CSS glass.

| Concern | Where it lives |
|---|---|
| The action that doubles a web piece | `mobile/nativeGlassPiece.svelte.ts` (`use:nativeGlassPiece`), `usesNativeGlassChrome` = the iOS app |
| The four pieces | `ChatHeader` (back, the centre pill, "..."), `ChatComposer` (the "+") - NOT the polls and pinned pills, which stay CSS glass ([why](modules/chat-thread-gestures.md)) |
| The pill's picture | `mobile/avatarBitmap.ts`, reading the `[data-glass-avatar]` node the web draws |
| What the plugin lacked | the patch: a button's `menu`, `hidden`, `accessibilityLabel`, `foreground`, `imageSide` |

**THE WEB LAYOUT STAYS THE ONLY OWNER OF WHERE THINGS ARE.** The web piece is not removed: it stays
laid out, `visibility: hidden`, and the native button is drawn at its rect (`anchor: 'absolute'`)
and follows it - a `ResizeObserver` on the piece, `resize` on the window and the visual viewport, and
a `MutationObserver` on `<html>`'s `style` and `class`.
So the header's height, the pill's width and the "+" riding the keyboard are the web's answers, at
every width, and nothing native decides a position. The backlog's first plan anchored the "+" to the
keyboard natively; that would have been a second owner of the composer's place.

**THE GROW IS THE SYSTEM'S.** A button with entries opens a native `UIMenu`
(`showsMenuAsPrimaryAction`), which iOS 26 grows out of its glass button - the gesture the CSS panel
imitates, so no `UIGlassContainerEffect` morph had to be written. Entries keep the web order
(`preferredMenuElementOrder = .fixed`), a toggle (search, members) carries its checkmark, and the
glyphs are the web's Lucide icons drawn as templates, so the menu colours them itself.

**A pick runs the web entry SYNCHRONOUSLY in the event handler**, which is what lets "Photos" open
a file input from a native tap: the plugin's events arrive through `evaluateJavaScript`, which
WebKit runs as a user gesture - which the user's recording of 2026-10-02 confirmed, by showing the
WRONG picker opening: "Photos" reached a file input, and WebKit's own Phototheque / Prendre une photo /
Choisir les fichiers sheet followed Canari's menu. The library and files entries are now NATIVE pickers
and the camera an input with `capture`, so iOS shows one menu
([chat](modules/chat-gif.md)).

**A TOUCH THAT DISMISSES A NATIVE MENU IS THE MENU'S, NEVER THE PAGE'S (2026-10-16).** The web
knows nothing of a `UIMenu`: the composer's surface never becomes `menu` on iOS, so no overlay entry
is pushed for the native "+". And the touch that dismissed the menu went on into the WebView. With
the "+" menu open, ONE edge swipe closed the menu (UIKit) and the conversation (the page's swipe,
which saw only the conversation open): iPhone 12, `v1.2.9-alpha.4`, 12 of 12. The in-app log proved
which Back path fired. There was one `gesture Back closes overlay N, 0 left open` per swipe, with N
going 1, 2, 3 over three open-conversation-open-menu rounds: ONE push per round, the
conversation's. There was no second path, and #1945's arm had nothing to arm against. So
`CanariButton` (the patch, `ButtonComponent.swift`) sets the WebView's `isUserInteractionEnabled`
to false in `willDisplayMenuFor`. **A WebView left held is a dead app**, so the hold is released by
`willEndFor`, by `apply()` clearing the menu, by the button leaving the window (or being released),
or by the app becoming active (`didBecomeActive`, after a call or the app switcher tore the menu
down). No timer is involved. The holders are a SET of buttons by identity, not one flag per button:
every button shares the one WebView, so one button's release cannot give touch back under another's
open menu, and a release by a non-holder changes nothing. The dismissing touch is hit-tested while the WebView is out of reach, so it never becomes
the page's, whatever order `willEnd` and the touch arrive in. A tap outside the menu no longer
reaches the web button under it either. **Owed on the iPhone (a build is needed, the Swift is only
compiled here):** with the "+" open in a DM and in a salon, one edge swipe closes only the menu and
logs NO `gesture Back` line; a second swipe leaves the conversation; a pick ("Photos", the camera)
still opens its target.

**THE "+" MENU DROPS THE KEYBOARD, AND THAT IS THE PLATFORM'S, NOT THE HOLD'S (accepted 2026-10-17).**
iPhone 12, `v1.2.9-alpha.5`, 8 of 8 ([device-verification](../device-verification.md)). The syslog
orders it. Right after the touch-up, UIKit logs `Override focusSystemState: (ENABLED)` for
`_UIVariableGestureContextMenuInteraction`: presenting the context menu turns on the scene's focus
system. The WebView's input session ends 0.6 to 2.7 ms later (`End asserting activeInput modality`,
`responder:(nil)`, `End input session`). The hold's `NSLog` comes 58 to 91 ms AFTER that, and
`willDisplayMenuFor` is the only thing that sets the hold. So changing how the hold blocks the touch
(an overlay, the gesture layer) would change nothing for the keyboard. It is accepted for three reasons:
- every "+" entry opens a full-screen surface, which would hide the keyboard anyway;
- the native `UIMenu` decision stands;
- the one fix at the cause rests on UIKit behaviour nobody has observed.

**Hidden under everything that covers the screen** (`screenCover`, the tab bar's rule - no web layer
can cover a native view), and while the web piece has no box (the phone header is `md:hidden`). The
pill's picture is the web avatar RASTERISED: the loaded photo, the channel glyph or the initials,
and the presence dot with a transparent gap around it. A photo the page may not read (the avatar
cache's `direct` answer: another origin, which would taint the canvas) is left out, and the pill
shows the name alone. **A failed creation leaves the CSS piece visible, at error level.**

**Verified here:** the action's contract (`nativeGlassPiece.svelte.test.ts`: placement, hiding,
menus, clicks, cover, removal, a failed creation), the rasteriser's choices, and the patch's two
halves agreeing field by field (`systemComponentsPatch.test.ts`); the Swift compiles in `ios.yml`.
**FOUR DEFECTS THE FIRST HARDWARE PASS FOUND (iPhone 12, iOS 27.0.1, 2026-10-01), AND THEIR CAUSES:**
- **The "+" 22 pt off its twin after every keyboard change.** 22 = 34 - 12: native writes
  `--safe-area-inset-bottom` when the keyboard ANIMATION ENDS (`CanariApplyKeyboardLayout`'s
  completion), after the window's `resize` was read, and the composer's floor is
  `max(0.75rem, var(--safe-area-inset-bottom))`. That write moves the "+" without resizing it or the
  window, so nothing remeasured. The root's `style`/`class` writes ARE that geometry change, and are
  now observed.
- **The WebView's own scroll view stranded ~56 pt off with the keyboard up** (the header left, the
  status strip showed the window's ground), invisible to the page and so to every native piece.
  `CanariClampDocumentScroll` puts the offset back inside its range on every change of the offset or
  the content size, never during the user's own drag.
- **The pill's title on two lines, its avatar without its disc, the dot clipped.** The configuration
  drew 17 pt and wrapped: the title now takes the web title's computed size (`[data-glass-title]`,
  the patch's `titleSize`), bold, one line, clipped and faded at its end (no ellipsis, 2026-12-11). `Avatar` puts the initials in a
  transparent `span` inside the disc, so the rasteriser now paints the first painted background up to
  the avatar node. And the bitmap is already round, so it is no longer sent `circular`: the plugin's
  second circular clip cut the presence dot, which sits past the inscribed circle.
- (the tab bar's theme, [above](#the-native-ios-tab-bar)).

**Owed on an iPhone:** the pieces over their CSS twins pixel for pixel, the "+" following the keyboard
without a lag the eye sees, the picker opening, and VoiceOver reading the four names.

#### The DM whose chrome stands one keyboard too high (2026-10-17)

**MEASURED 2026-11-04, FIXED BY THE DOCUMENT-ANCHORED RECT (below); the phone reading after the fix is owed.**
The history that follows is kept for its reasoning. This was found on the iPhone 12 with `v1.2.9-alpha.7`
([device-verification](../device-verification.md), 3b).
The conversation was a DM whose last message is a tall video. The keyboard rose
(`overlap=301 -> webview height 543`). The web composer was drawn at 487 pt, where it belongs.
The native "+" was at 186 pt, and the glass header was off the top of the screen. That is EVERY
native piece shifted up by exactly the overlap. Two control cases came out right:

- the salon, with the same 301 pt keyboard (`16-salon-kbd.png`);
- the same DM after the keyboard changed while open, to the emoji keyboard (301 -> 388,
  `11-dmkbd-menu-open.png`, syslog 13:50:58).

So only the rise from CLOSED goes wrong. The clamp (`CanariClampDocumentScroll`) never logged in
either process, so UIKit's offset was never outside its range.

**The pieces are placed at the page's `getBoundingClientRect()`**, so the page's coordinates and the
screen disagreed by 301. Three causes fit, and the source cannot choose between them:

1. **WebKit's own state is stale.** The page holds `scrollY` 301 while UIKit's offset is 0, which
   is the reveal of the focused field against the not-yet-shrunk frame, never handed back to the page.
2. **The DM's document kept a scroll range.** The offset then sits legally at
   `contentSize - bounds` = 844 - 543 = 301, where the clamp leaves it alone.
3. **The page laid the composer out at 186 itself.** Both scrolls are 0, and the
   `--app-viewport-height` / `--keyboard-layout-inset-bottom` arithmetic is wrong for this one shape.

**One syslog line now separates them.** After every settled keyboard change, `canari_ios.mm`
(`CanariReportSettledKeyboardGeometry`) logs `keyboard settled: native offset= content= bounds= |
page scrollY= scrollHeight= innerHeight= vvHeight= vvOffsetTop= vvPageTop= composerTop=`. The
store build's WebView cannot be inspected, so this line is the measurement. Reading it:

- `offset` 0 with `scrollY` 301 is cause 1;
- `content - bounds` = 301 with `offset` 301 is cause 2;
- `composerTop` 186 with both at 0 is cause 3.

No fix is written until the line has named one.

**The reading (iPhone 12, `1.6.4-alpha.2`, 2026-11-04, bench account, 3 rounds + 1 control).**
- DM "Canari Test Delta" (the thread ends in a tall card): 3 of 3 rounds reproduce. Native
  `keyboard overlap=301 -> webview height 543`; `keyboard settled: native offset=0.0 content=543.0
  bounds=543.0`; WDA's tree reads the web "Envoyer le message" at y=487 and the native "Ajouter" ("+")
  at y=186; the header is out of the tree.
- Control, DM "Canari Test Alpha" (short messages): same keyboard, `offset=0 content=543 bounds=543`,
  "+" at y=487, in place.
- **The `page` half of the line is `<private>` on a TestFlight build**, so `scrollY`, `vvOffsetTop` and
  `composerTop` cannot be read from the syslog. The cause is named by elimination instead.
- **Cause 2 is refuted** (`content - bounds` = 0, offset 0). **Cause 3 is refuted**: a composer laid
  out at 186 would be DRAWN at 186, and the web composer is drawn at 487. What is left is **cause 1**:
  the page's rect says 186 = 487 - 301 while the screen draws 487 with the native offset at 0, so the
  page believes its document is scrolled by 301 (the keyboard's reveal) while UIKit's offset is 0.
  (`rect + scrollY` = 487 is the drawn place; `scrollY` itself was not read, hence "by elimination".)

**The fix.** The piece's rect is anchored to the DOCUMENT, not to the layout viewport:
`screenRect` = `getBoundingClientRect() + (scrollX, scrollY)`. The app never scrolls its document (the
shell is `overflow-hidden` at the viewport height, so the document has no scroll range and UIKit's
offset is 0; `CanariClampDocumentScroll` guarantees that only for an offset leaving its range). The
rect is therefore right WHILE the offset is 0, and then what is drawn is the document position
whatever the page believes. `rect + scroll` is invariant under that stale scroll, so no document
scroll listener is needed; the visual viewport's `scroll` is listened to for the zoomed pan only.
When it compensates a nonzero scroll it logs once per transition (`Log.i`, "compensating a document
scroll: scrollX= scrollY="): the in-app reading that confirms the cause, since the native page line
is `<private>`. Pinch-zoomed (`visualViewport.scale > 1.01`; the viewport meta
does not forbid zoom) there is a real pan, and the visual viewport's transform
`(rect - offset) * scale` is used instead. **Owed:** the same three rounds on the build that carries
it (the "+" at 487 beside "Envoyer", the header in place), and a salon.

**Not new in 1.2.9, by reading.** Between `v1.2.8` and `v1.2.9-alpha.7`, none of these changed:

- the keyboard layout and the clamp in `canari_ios.mm` (that file changed only for Dynamic Type
  and the accessory bar);
- `nativeGlassPiece.svelte.ts`, `ChatHeader.svelte` and the composer's footer CSS;
- the composer's reveal. `keyboardViewport.svelte.ts` (#1952) returns early for
  `.chat-composer-footer`, and its new `transitionend` re-reveal is for
  `[data-keyboard-aware-overlay]` only.

The plugin patch changed only the menu hold (`ButtonComponent.swift`, #1953). The DM's last message
became the tall video on 2026-10-17, which is why no earlier reading met it.

### The iPhone follows Dynamic Type (decided by the user 2026-10-14)

WKWebView ignores the system text size for ordinary CSS (read 2026-10-13: the largest standard size
drew exactly as the default). A font declared `-apple-system-body` does resolve to the user's current
body size, so `publishIosTypeScale` (`lib/utils/textZoom.ts`) reads a hidden probe styled that way,
divides by 17px (the default "Large" body), clamps to `[1, 2]` and publishes `--type-scale`, which
the eight `--text-*` tokens of `app.css` AND their `--text-*--line-height` multiply by (a size growing inside a fixed line box overlaps its lines and clips the composer; `typeScaleRatio.test.ts` keeps the two in step). The probe is read at start-up only; a later change is carried from native (below). Spacing and boxes stay fixed, as on Android's WebView, and `.text-zoom-exempt` and `text-zoom-size-N` divide/multiply by `--type-scale` as well as `--text-zoom`, so avatar initials stay in their circle
([phone-comparison](../phone-comparison.md)).

- **Bound: 2.** Android's 200 % is the largest scale rows, composer, nav, bubbles and the agenda were
  read at, so the accessibility sizes (body up to 53px) stop there. Floor 1: `--text-2xs` is the floor
  of the scale, so "Smaller" keeps the default.
- Published BEFORE first paint by an inline script in `app.html` (Tauri + iPhone/iPad user agent
  only), so the page never draws at 1 and jumps; `followIosDynamicType(isIosApp)` stays the
  authority and is a no-op off iOS - an ungated probe would read Chromium's 16px and overwrite
  Android's measured `--text-zoom`. **Unproven until the iPhone reading: that `-apple-system-body`
  resolves live to Dynamic Type in WKWebView.** Nothing here can settle it.
- **`--text-zoom` stays 1 on iOS** (it means "the engine inflated every font"; only Android does). The reel overlay's `cqmin` size divides by `--text-zoom` alone, so it keeps matching the export canvas at any Dynamic Type size.
- **A LATER CHANGE COMES FROM NATIVE, NOT FROM THE PROBE (2026-10-15).** The first design re-read the
  probe on `visibilitychange`; on the iPhone 12 (`1.2.9-alpha.1`) a size changed in Settings while
  the app was backgrounded applied only after a cold start, 3 of 3. Whether the event never fired
  or the probe read WebKit's size before WebKit had learnt the new one was not separated - neither
  matters now: `CanariPublishDynamicType` (`canari_ios.mm`) reads
  `UIFont preferredFontForTextStyle:UIFontTextStyleBody` and dispatches `canari:dynamic-type`
  (`detail.bodyPx`) plus `window.__canariDynamicTypeBodyPx`, on
  `UIContentSizeCategoryDidChangeNotification` (extra coverage: dismissing Control Center already fires an activation), on every
  `didBecomeActive` (a change made while suspended) and after every page load.
  `followIosDynamicType` starts from that global when it is there, from the probe otherwise, and
  listens to the event. No timer.
- **Text with no `text-*` class follows too**: `body` is `calc(1rem * var(--type-scale, 1))`, 16px
  wherever the scale is 1. The rail's salon name inherited the engine's 16px and stayed put at 2x.
- **A markdown heading hyphenates** (`.post-markdown` h1-h6, `hyphens: auto` under `lang="fr"`)
  before `wrap-break-word` splits a word at the card's edge ("personnalisati/on" at 2x), with `-webkit-hyphens` for iOS below 17. Limit: a post carries no language, so an English heading is hyphenated by French rules.
- **Owed - one reading on the iPhone 12 bench** (nothing here can render WKWebView): Settings >
  Display & Brightness > Text Size, then Accessibility > Display & Text Size > Larger Text (also
  Larger Accessibility Sizes), and each main screen: chats list and a conversation (bubbles,
  composer), communities, feed, agenda, dashboard, a modal and the PIN sheet. Check the text grows,
  nothing clips or overflows, avatar initials stay inside their circle, and changing the size with
  the app in the background applies on return (FAILED on `1.2.9-alpha.1`, re-owed on the native
  publish above).

### iOS project

`canari.xcodeproj/project.pbxproj` is **hand-maintained** (not xcodegen). Key details:
- Three targets: `Canari` (app) + `CanariNotifications` (NSE) + `CanariShare` (the Share Extension, `canari_Share/`, [sharing](sharing.md#share-in-ios---the-path)); both extensions are embedded by the app's "Embed Foundation Extensions" phase, and `.github/scripts/ios-extensions.sh` FAILS both `ios.yml` builds unless `PlugIns/` holds exactly the two
- Custom URL scheme, `NS*UsageDescription` keys
- `FirebaseAppDelegateProxyEnabled` - must stay enabled
- Localized `InfoPlist.strings` (fr/en `PBXVariantGroup`)
- `aps-environment: production` for TestFlight/App Store
- Provisioning profiles: three named profiles matching `PROVISIONING_PROFILE_SPECIFIER` - `Canari`, `CanariNotifications`, `CanariShare` (secrets `APPLE_PROVISIONING_PROFILE`, `_NSE`, `_SHARE`) - team "Les Rootz" `4CLNB8SR6L`. The share extension's carries the App Group only
- **The app needs iOS 16** (owner decision 2026-10-22). The WebView carries a Content-Security-Policy
  with `'wasm-unsafe-eval'`, which WebKit before 16 does not know - it refuses WebAssembly, so the MLS
  engine would not load. Stated in four places that must agree: `IPHONEOS_DEPLOYMENT_TARGET` (the
  project and every target, extensions included - an extension above the phone's iOS is never run), `project.yml`,
  the `Podfile`, and `bundle.iOS.minimumSystemVersion` in `tauri.conf.json` - plus the Rust prebuild's
  `IPHONEOS_DEPLOYMENT_TARGET` in `ios.yml`. `csp.test.ts` asserts them
  ([cloudflare-edge](../infrastructure/cloudflare-edge.md#no-script-runs-unless-the-policy-names-it)).

### A build for the phone on the bench

**The iPhone joins the local test stack the way the Mi 9T does, and the route differs in exactly
one place: it has no `adb reverse`**, so it reaches the workstation by its address on the Wi-Fi
(`http://<LAN ip>:8081`) instead of `localhost`. Windows cannot compile Apple code, so a macOS runner
does it - `ios.yml` dispatched with `local_url`:

```sh
gh workflow run ios.yml --ref <branch> -f local_url=http://<LAN ip>:8081 \
  -f local_client_id="$(grep ^VITE_AUTHENTIK_CLIENT_ID= frontend/.env | cut -d= -f2-)"
```

What that mode does differently from a release, all gated on `env.LOCAL_URL`: it needs no
distribution certificate or profile, writes the seven `VITE_*` origins as that address, sets NO
`VITE_DEPLOY_ENVIRONMENT` (that variable IS the banner), adds `NSAllowsLocalNetworking` and
`NSLocalNetworkUsageDescription` to THIS build's `Info.plist` only, merges the `local-estate`
capability through `TAURI_CONFIG` (the build bypasses `tauri ios build`, so `--config` never
applies), and builds UNSIGNED. **It refuses `publish`**, and the artefact (`ios-local-device`)
lives three days. It is also the only build carrying the cross-client rig's bench observables (the
`bench-observables` Cargo feature and the `CANARI_BENCH` build condition), and every store archive is
asserted to carry none of them ([cross-client-ios](../cross-client-ios.md#the-bench-observables-what-they-are-and-why-a-store-build-cannot-carry-them)).

**THE OIDC CLIENT IS THE LOCAL STACK'S, NOT PRODUCTION'S (`local_client_id`, required).** The phone
authorizes against Authentik, but the code comes back to the workstation's core service, which
holds the secret of the `Canari Local` provider. A code issued to the production client is refused
(`Invalid code: invalid client or code has expired` in `docker logs miconnect-server-1`, `401` on
`/api/auth/oidc/callback`). The id is not a secret - it ships in every bundle - so it is an input,
read from the workstation `frontend/.env`, exactly as the Android rig does.

**THE LAN SCOPES ARE REGEXP GROUPS, AND `192.168.*` SILENTLY MATCHED NOTHING (2026-09-30).** A
`URLPattern` canonicalises the literal text of a hostname as a hostname, and `192.168.` reads as an
IPv4 address: `http://192.168.*:*` became hostname `192.0.0.168*` and `10.*` became `0.0.0.10*`.
The Tauri http plugin then refused every request to the workstation before opening a socket. The
WebView's own fetch kept working because it ignores that scope, which hid the defect: the sign-in
(cookie-bearing, so routed to the WebView by `fetchRouting.ts`) passed, and the PIN salt (no
cookie, so routed to the plugin) answered "server unreachable" with **nothing in nginx**. Text
inside a regexp group is not canonicalised; the patterns in `local-estate.json` are
`http://(192\.168\.[0-9]+\.[0-9]+):*`. Test a scope pattern offline with `new URLPattern(p).test(u)`
before a 15-minute build.

**A FRESH INSTALL ASKS TWO SYSTEM QUESTIONS, and only a normal launch shows the first.** "Local
network" (`NSLocalNetworkUsageDescription`) and notifications. Settings > Privacy > Local Network
counting 0 apps means nobody has asked yet. Install over an existing app keeps its data; **a build
that cannot open the previous local store answers "your saved messages could not be opened", and
its on-screen remedy (`PIN oublie ?`) resets the ACCOUNT's PIN** - the wrong tool to clear a phone.
Uninstall then reinstall clears the local data and leaves the server's PIN alone.

**Signing stays on the workstation, and that is the design**: the key of a certificate that installs
on a real phone is not handed to a CI secret store to save one command. The team's development
certificate, the phone's UDID and three development profiles (`fr.emse.canari`, `.notifications`,
`.share` - the last as `share.mobileprovision`) were created through the App Store Connect API, and
`rcodesign` signs each appex first, by its bundle id, and the app last.

**The iPhone counterpart of `adb` is `tools/ios-device/`**, and needs no Mac:

| Script | What it is |
| --- | --- |
| `sign-install.mjs <unsigned.ipa>` | signs (both appex, then app), stops the running app, installs |
| `install.py <signed.ipa>` | AFC push to `/PublicStaging`, then the installation proxy. `pymobiledevice3 apps install` hung 25 minutes on the 45 MB archive |
| `wda-daemon.py` | keeps the WebDriverAgent runner alive and forwards its port 8100 to `localhost` over usbmux; the runner lives exactly as long as the process that started it |
| `ios.mjs` | `launch`, `shot`, `tree`, `find`, `tap <text or x,y>`, `type` (`type -` reads stdin, for a secret), `swipe`, `button`, `size`, `long`, `gesture`, `webview`, `url` - plain W3C WebDriver, **coordinates in POINTS** (390x844 on an iPhone 12, a screenshot pixel is 3 of them). The campaign rig drives the WebView's input and the system screens through it ([cross-client-ios](../cross-client-ios.md)) |

Four traps of driving it, each of which cost a wrong conclusion: `tap <text>` taps the FIRST element
containing the text, which is often a paragraph rather than the button (find the `Button` by type);
the PIN dialog moves when an error line appears, so a fixed coordinate can tick the checkbox under
it; Authentik keeps a half-finished flow in its session, so a mistyped login comes back on the next
attempt until "Pas vous ?" clears it; and WDA's `keys` can insert a stray character, so **read the
field back before submitting** (the first login failed on `canari-test-alphah`, a user that does
not exist, which Authentik reports as "invalid password").

A STORE archive is not inspectable, by design; a BENCH build (`local_url`) is, through `tauri/devtools`,
and `pymobiledevice3 webinspector cdp` reaches it from Windows ([cross-client-ios](../cross-client-ios.md)).
Diagnose from `docker logs canari-local-nginx-1` (the plugin's user agent is
`tauri-plugin-http`, the WebView's is the iPhone's) and `idevicesyslog`.

## Android specifics

### The Android bridges: six objects became one origin-checked message port (2026-12-25)

`MainActivity` used to register `canariTheme`, `canariGestures`, `canariBack`, `canariAudio`,
`canariOrientation` and `canariCall` with `addJavascriptInterface`, so ANY frame the WebView loaded
could call them. The WebView loads only the embedded frontend, and each method does no more than the
app itself could, so it was hardening, not an open hole. The six now share ONE
`WebViewCompat.addWebMessageListener` named `canariBridge`, restricted to the app's own origin
(`mailBridgeOrigins`: `http://tauri.localhost`, and the dev server in a DEBUG build, never a wildcard),
and `onPageBridgeMessage` also drops any message not from the TOP frame
(`bridge/PageBridge.kt`, tested on a plain JVM by `PageBridgeTest`). The same origin rules gate the
shim: `assets/canari-bridges.js` is injected by `addDocumentStartJavaScript` for that origin only, so a
frame of any other origin has neither the objects nor the port.

**The page API is unchanged for fire-and-forget methods** (`canariTheme.set(...)`,
`canariGestures.setRightBand(...)`, `canariCall.start(json)`, ...): the shim defines each one and
posts `{b, m, a}`. Three things cannot be a call over a one-way message, and each was decided
(reversible, written here):

- `canariAudio.ringerMode()` stays synchronous (`toneOutput` needs it inside a tone): it returns a value the shell PUSHES,
  at the page's `hello` (the shim's first message) and at every `RINGER_MODE_CHANGED_ACTION`, each push followed by a
  `canari:ringer` event. Before the first push it is `RINGER_MODE_UNTOLD` (-2) and **an app tone asked in that window
  WAITS**: `playTone` registers a one-shot listener for `canari:ringer` and decides then (no timer, no error log; the
  call ring never waits). A push with no WebView to receive it is the one accusation (`Log.e`, `pushRingerMode`).
- `canariAudio.mediaVolume()` became `pullMediaVolume()`: it posts, and the shell answers with the
  `canari-device-volume` event the iOS pull already uses ([video-player](modules/video-player.md#the-sound-state)).
- `canariCall.isDndRegrantOwed()` returns a Promise settled by `window.__canariBridgeAnswer(id, value)`
  ([calls-screen-and-sounds](modules/calls-screen-and-sounds.md)).
  It reads SharedPreferences and a notification channel, so the shell runs it OFF the UI thread (`bridgeIo`) and answers from there.

**One contract** (`libs/contracts/android-page-bridges.json`: bridge, method, argument types, asks) is read by the shim's spec, by the Kotlin table `PageBridgeTable.kt` (a call is dispatched only when `matchesSignature` holds) and by the text of `MainActivity`'s dispatch (each `c.str(i)` / `c.int(i)` / `c.bool(i)` must match it), so they cannot drift. The shim installs in the TOP frame only (a same-origin iframe also receives a document-start script).

**A WebView without `WEB_MESSAGE_LISTENER` or `DOCUMENT_START_SCRIPT` gets NO bridge, and an error
line** (`page bridges: this WebView lacks a feature they need`); there is no fallback to
`addJavascriptInterface`, which would reopen the hole. The page says a missing port once
(`window.canariBridge is absent`). Messages now run on the UI thread, where they ran on a binder thread.
The native half is compiled only by CI's Android build; `androidBridgesTransport.test.ts` runs the real
shim against a recording port and reads `MainActivity` as text for the dispatch table.

**Four more moved onto the port (2026-12-26):** `canariIme.pageReady`, `canariPrivacyScreen.set(bool)` and `canariCamera.set(state)` are fire-and-forget (same page API, same shim). `canariDeviceLock.unlockedAndActive()` now returns a Promise (`deviceLock.ts` awaits it; its caller was already async): the shell reads `isInForeground` at the message, then the keyguard binder call on `bridgeIo`, and a failed read answers locked, logged.

**Answers carry a per-document nonce (2026-12-26).** Request ids restart at 1 in every document, so an answer in flight when the page reloaded could settle the new document's request 1. The shim draws a random nonce at start, sends it as `n` with every ask, and `__canariBridgeAnswer(id, nonce, value)` ignores (a warning) an answer whose nonce is not its own; the shell echoes the nonce from the request (`answerScript`). `canariDeviceLock` also re-reads `isInForeground` on the UI thread that delivers the answer and ANDs it with the keyguard result, so a pause during the binder read answers false.

**Without the port, a launch link is not claimed process-wide** (the deep-link claim is a bridge request too): the WebView-local claim still stands, but a recreated activity can replay the launch URL (the 2026-12-07 sign-in callback), and the page says so once at error level. The claim is CONSUMED only when the page acknowledges the answer (`canariDeepLink.acknowledge`), so an answer dropped on the way never loses the link; every shell answer is delivered or logged with its request id, a request still pending when the document hides is rejected with a TYPED error (`pageHidden: true`, read by `isPageHiddenError`, never by message; a bfcache hide is logged once), and `answerProcessExit` answers empty when its executor refuses. A hidden page is not a failed one: `deepLinkClaims.claim` answers false and releases its local claim so the NEXT document acts, and `appLog` neither reports nor accuses (a debug line). The previous-exit verdict follows the same peek and acknowledge rule: `canariProcessExit.take` does not consume it, the page calls `acknowledge` after it has reported, so a verdict answered into a dying document is still there for the next one.

**Privacy fails safe.** On a WebView without `WEB_MESSAGE_LISTENER` or `DOCUMENT_START_SCRIPT` (or when the shim asset cannot be read) the page can never ask for `FLAG_SECURE`, so `secureWithoutBridges` sets it for the WHOLE session, still logging the missing capability at error: a referent space is never open unprotected.

**Two more moved (2026-12-27): `canariDeepLink.claim(url)` and `canariProcessExit.take()`, both as Promise requests** (contract: `ask`). The page was made async where it read them: `deepLinkClaims.claim` returns a Promise (`hooks.client.ts` awaits it in the `getCurrent()` chain, which was already one; the live `onOpenUrl` path only RECORDS the claim and does not wait). The WebView-local half of the claim is still decided synchronously before the first await, and the port is one ordered queue, so a claim is posted, and settled by the shell on the UI thread, in the order the page made them (claim before acting holds). `takePreviousProcessVerdict` is async and is still ASKED at every boot before this session writes anything; `reportPreviousSessionEnd` waits for both the spill fold and the verdict (a rejected ask is a warning, then the session accuses as it did with no verdict). The exit read runs on `bridgeIo`; `answerScript(id, nonce, String)` quotes a text reply as a JSON literal.

**`canariWakes` moved too (2026-12-28), as two Promise requests** (`begin()` answers the session number, `proven(begun)` a boolean; contract: `ask`). `wakeSession.ts` is async and `PushNotificationService` AWAITS `beginWakeSession()` before it sends the registration, so the begin precedes the registration by construction (the page cannot send until the shell answered, and the answer is read from the session counter on the UI thread at the message). The hold-sequence read (SharedPreferences) and the keyguard read run on `bridgeIo`; `proven` reads the session, `isInForeground` and the verdict on the UI thread that delivers the answer. A begin the shell cannot answer replies `-1` (`WAKE_SESSION_NONE`): the page sends no proof and the wake stays held for its replay, said at error level; a request cut short by a hidden page rejects as page-hidden and is logged the same way. `PushNotificationService.wakeSession.test.ts` pins the order (begin answered, then registration sent; mutation: dropping the `await` fails it), the `-1` and rejected cases.

**`canariTurn` moved last (2026-12-29), BUILT AND NOT YET ACCEPTED.** The turn's size report and its new-document signal are now `canariBridge.postMessage` calls made by the scripts the shell runs (`turnSizeScript`, `turnNewDocumentScript`; contract bridge `canariTurn`, listed under `shellBridges` because the shim never defines it; the number type is a finite JSON number, `ArgType.NUMBER`). A WebView without the port does not hold a turn at all (an error line), since a hold nothing can release is worse than a stale frame. The old interface survives ONLY in a measurement build (`CANARI_TURN_LEGACY=1` at gradle time, `BuildConfig.TURN_LEGACY`), so both medians are read on one device; it is deleted with the backlog entry once the port is accepted. Acceptance reading: [screen-orientation](screen-orientation.md#a-turn-shows-no-stale-frame-2026-11-15).

### A one-time microphone or camera grant ends the process at the save dialog (2026-12-13)

A microphone or camera permission granted "only this time" is revoked by the system when the app
leaves the foreground, and Android ends the process with it (`am_kill ... one-time permission
revoked`). The save dialog (`ACTION_CREATE_DOCUMENT`, through `plugin-dialog`) is another activity, so
opening it counts as leaving: the grid viewer's Download died a minute after the dialog opened (Mi 9T,
2026-11-30).

**NARROWED (owner, 2026-12-16, [decision](../decisions/2026-12-16/every-download-asks-where-to-save.md)): the member is asked where to save, Android included, EXCEPT while the microphone is in use.** `writeThroughSaveDialog` asks `mediaCaptureInUse()` (`utils/audioSession.ts`: a call phase of calling or incall, or a held microphone - the app's own durable state, never a timer or a failure) and logs the branch with its reason. Capturing: the mechanism below, and the "saved into Downloads" notice carries an Open action (`open_download`, `GalleryPlugin.openDownload`: ACTION_VIEW on the MediaStore row with a read grant). Not capturing, and on iOS and desktop always: the picker. A picker that cannot open is an error, never a switch. A mail attachment tap that "did nothing" was this silent write with no toast (it bypassed `downloadDecryptedFile`). Known limit: a video-only camera stream holds no microphone and is not seen.

**Decision (owner, 2026-12-13, narrowed to the microphone-in-use case): no dialog on Android, the file goes to Downloads through MediaStore.**
The first build (detect the one-time grant and explain it) was withdrawn the same day: the flag word
is read with `PackageManager.getPermissionFlags`, a hidden system API that needs
`GRANT_RUNTIME_PERMISSIONS` / `REVOKE_RUNTIME_PERMISSIONS` / `GET_RUNTIME_PERMISSIONS`, so an ordinary
app could never read `FLAG_PERMISSION_ONE_TIME` and the guard would always have answered "unreadable".
Nothing of that detection remains.

**The only call site** is `writeThroughSaveDialog` in `utils/fileDownload.ts`, which every UI download
(`downloadDecryptedFile`, `saveObjectUrlAs`, `saveBlobAs`) goes through. On Android it first calls
`saveIntoDownloads`:

1. The bytes are staged (`stageBlob`, like a reel) and the gallery plugin's `save_staged_download`
   command (Rust, then `GalleryPlugin.saveDownload`) inserts a row in `MediaStore.Downloads`
   (`RELATIVE_PATH = Download`, `IS_PENDING = 1`), copies the staged file into it, then flips
   `IS_PENDING = 0`. No permission and no picker: nothing leaves the app, so the one-time grant is
   never revoked.
2. The file keeps the media's own name (`DownloadFile.safeName`: last path segment, reserved and control
   characters replaced, capped at 120 characters keeping the extension) and the type is decided by the
   extension first, the caller's hint second (`DownloadFile.mimeFor`); both are pure and pinned by
   `DownloadFileTest`. A name already taken is suffixed by MediaStore itself (`name (1).ext`); the
   page shows the name MediaStore kept (`common_download_saved_to_downloads`).
3. A failure deletes the half-written row and rejects (typed `GalleryError`, logged at entry, decision
   and error); the page discards the staged copy and surfaces the failure.
4. `minSdk` is 28 and `MediaStore.Downloads` starts at API 29: on Android 9 the command answers
   `{status: "unsupported"}` (a native fact, not a learned failure) and the page keeps the system save
   dialog. **There, and only there, a one-time grant can still end the process at the dialog**; this is
   accepted.

Desktop, iOS and the web are unchanged (the dialog or the browser download). The attach pickers
(`nativeAttachPicker.ts`, `plugin-dialog`'s `open`) leave the app the same way and are not touched
here. Read on the Mi 9T on 2026-12-13 (`1.10.2-alpha.3`): PASS
([reading](../device-verification.md)).

### The process exists before the first unlock, and nothing in it may assume otherwise (WP-DIRECTBOOT-1)

**Our process is created before the user's first unlock after a reboot, and we never asked for
that.** `tauri-plugin-notification` merges
`app.tauri.notification.LocalNotificationRestoreReceiver` into the manifest with
`android:directBootAware="true"` and an intent filter on `LOCKED_BOOT_COMPLETED`. One
direct-boot-aware component is enough to start the process, so `CanariApplication.onCreate` runs
whether or not anything of ours is direct-boot aware - and nothing of ours is. Check the **merged**
manifest, never the source one: this declaration is invisible in
`app/src/main/AndroidManifest.xml`.

In that window, credential-encrypted storage is not open, and **the failure mode is silence, not an
error**:

| Storage | What it does while locked | Why that is dangerous |
| --- | --- | --- |
| a file under `context.dataDir` | `exists()` answers **false**; a read fails with `errno 126 (Required key not available)` | every `if (!file.exists()) return` reads as "nothing to do" when it means "cannot tell" |
| `SharedPreferences` | loads **empty**, and the instance is cached for the life of the process | a later unlock repairs nothing - the fix is to never open it, not to re-read it |
| an AndroidKeyStore alias | may be **present and unreadable** | indistinguishable from missing, from `getKey` alone |

The defect this produced is the third row taken for the second. `PushSecretKeystore.getOrCreateKey`
treated an unreadable key as a corrupt one - the recovery it was written for is a TEE wipe - and so
it **deleted the alias and generated a new one**. That is a permanent loss caused by a temporary
condition: the ciphertext in `canari_push_prefs` was encrypted under the old key and is orphaned for
good, and the process then serves push with a credential the server rejects. The user-visible tip
was a missing avatar in a notification after a reboot; the same `verifyPushSecretAuth` guards the
encrypted-media proxy and `fetchProtoFromBackend`, the fallback that pulls a message's ciphertext
when the FCM payload does not carry it - so the same 403 costs a MESSAGE, not a picture.

The rules that follow, and they apply to anything added to this startup path:

- **Ask `DirectBoot.storageReadable()` before touching CE storage**, and treat `false` as "come back
  later", never as "the data is gone". `CanariApplication.onCreate` now defers every
  storage-backed initialiser and re-runs them on `ACTION_USER_UNLOCKED` (a runtime receiver - that
  action cannot be declared in a manifest).
- **A destructive repair must be gated on knowing the state is really broken.** `containsAlias`
  separates "absent" (a fresh install, generate) from "present but unreadable" (refuse, and say so).
- **Only notification CHANNELS can be created pre-unlock**, because they live in the system rather
  than in our storage.
- **A 401/403 on a push-authenticated fetch is an auth failure and must be logged as one.** It sat
  at debug level among the ordinary avatar misses, which is exactly why it went unseen.

#### Verified on hardware, 2026-08-11 - and the open question was DISSOLVED, not answered

A real reboot on A1, with the pid carried across both halves because a clean run on a process that
was never born locked measures nothing:

| What the WP claimed | What the fixed build did |
| --- | --- |
| the process is created pre-unlock | still true, and expected: `FirebaseApp: Device in Direct Boot Mode: postponing initialization`, pid 3562 |
| `onCreate` runs blind against locked storage | it now **detects** it: `CanariApp: onCreate: storage locked (pre-unlock process) - deferring init to ACTION_USER_UNLOCKED` |
| `recordInstallerPackage` fails with `errno 126` | 0 occurrences - the initialiser is deferred, so it never touches CE storage while locked |
| `getOrCreateKey` deletes an intact alias | 0 occurrences of the destructive branch; the Keystore is not read at all in that window |
| the process serves push degraded for its whole life | **same pid 3562** after `USER_UNLOCKED`: `MlsDeviceKeyStore: retrieve: success`, then a PushSecret-authenticated HTTP fetch that SUCCEEDS |
| some read yields a secret production rejects | 0 `push secret REJECTED` over the whole session |

The last row is the point, and it is worth stating precisely: the WP left open *which* read produced
the rejected secret, and shipped a distinct log line per branch to settle it. **No branch ever
produced one.** The question is dissolved rather than answered - the temporary-condition-as-permanent-loss
was the whole mechanism, and once the destructive recreate cannot run there is no orphaned ciphertext
to present.

**The positive proof needed a trick, because absence of a rejection is not evidence of success.** The
process had cached both avatars long before, so nothing PushSecret-authenticated was being exercised
and the run was correctly VOID. The build is DEBUGGABLE, so `adb shell run-as fr.emse.canari rm
files/avatar_*.jpg` emptied the cache under the born-locked process, and the next push produced
`fetchAvatar: avatar cached for ...` twice from pid 3562 - which is the log emitted **after** an HTTP
fetch succeeds and is written, distinct from `fetchAvatar: from cache for ...`. Two success logs one
word apart is a trap worth knowing before reading any of this: only one of them proves the network
path ran.

### The hardware Back press had no owner, and Chromium decided it (2026-09-21)

`WryActivity` registers an `OnBackPressedCallback` that asks the WebView `canGoBack()` and calls
`goBack()` - the behaviour this app wants, because every mobile overlay IS a history entry
(`historyOverlayStack`), so stepping the history is closing the overlay. **`TauriActivity` turns it
off**: `override val handleBackNavigation: Boolean = false`, generated, not ours to edit.

With it off, nothing in this process handles the press. `targetSdk 36` means the system routes Back
through the predictive-back dispatcher, and the only thing registered on it is the callback
Chromium's WebView installs for its own history - on its own schedule, which is not a contract this
app can hold anyone to.

**MEASURED ON A Mi 9T, Android 16, `history.length 3` with `{"canariOverlay":1}` on top read through
CDP at the moment of each press** (`tools/cross-client-harness/navstack.mjs`, written for this):

| process | BACK 1 | BACK 2 | BACK 3 |
| --- | --- | --- | --- |
| one | list | posts | app exits |
| another, and again at 3 s, 8 s and 20 s after the landing | **app exits** | - | - |

Same build, same screen, same history, opposite outcomes - so it was never a settling race, and the
first reading of it as one is what cost the diagnosis two passes. `MainActivity` overrides the flag
back to `true`, and the press is decided here. **Eight consecutive trials afterwards, notification
tap and manual journey alike, gave `/chat` -> list -> `/posts` -> exit, one step per press** - no
double consumption, which was the risk of adding a second handler beside Chromium's.

`frontend/src/lib/mobile/androidBackNavigation.test.ts` is the only gate: none of this is visible at
compile time, and `gen/android` is regenerated by `tauri android init` and by a major Tauri upgrade.
The web half of the same defect - a landing that drained its own overlay entry - is in
[chat](modules/chat-thread-scroll.md).

### A relaunched activity left its WebView alive, and the orphan kept its Web Locks (2026-10-14)

**Some configuration changes cannot be absorbed by `configChanges`.** Switching the navigation mode
(gestural <-> 3-button) swaps a system overlay (`cmd overlay list | grep navbar`), and a System WebView
update swaps the WebView's resources; both change the app's ASSET PATHS. The system logs
`Config changes=80000000`, which is `ActivityInfo.CONFIG_ASSETS_PATHS` - a `@hide` bit with no
manifest name, so no `configChanges` value can claim it, and claiming it would leave the activity on
stale resources anyway. Android relaunches the activity **in the same process** (`ActivityThread:
ApplicationInfo updating for fr.emse.canari`, then `finishDrawing of relaunch`).

What wry 0.57 does with that: `WryActivity.onDestroy` only reports to Rust, which on
`isChangingConfigurations` keeps its maps; the new activity's `android_setup` re-sends `CreateWebView`
and a NEW `RustWebView` loads the app from scratch. **Nobody calls `destroy()` on the old one.** It
stays a detached but live page, whose context is the dead activity.

**MEASURED ON THE Mi 9T, Android 16, `1.2.7-alpha.1`, 2026-10-14** (`cmd overlay enable-exclusive
--category com.android.internal.systemui.navbar.threebutton`, then back): one more `attached:false`
page in CDP per switch - four pages after three switches. The newest orphan answered
`Runtime.evaluate` (`visibilityState: "hidden"`) and a probe lock it had taken BEFORE the switch was
still in `navigator.locks.query().held` read from the new page. On the reading itself
([device-verification](../device-verification.md)) the orphan held the unsent-salon-text owner lock,
so three refused salon texts were never handed back:
`[SALON-UNSENT] 3 entr(y/ies) kept: a live sibling tab owns them`, six times.

**THE LOCK LOGIC IS RIGHT AND IS NOT CHANGED** (`salonUnsent.ts`): a held lock is the browser saying
the page lives, and by every fact the browser has it does - it can still run, over the same storage,
as a second copy of the app. Teaching the ledger to ignore a holder would be guessing which live page
"really" counts. The defect is the orphan, so `MainActivity.onDestroy` (after `super.onDestroy()`)
detaches the WebView it was handed in `onWebViewCreate` and calls `destroy()`; the browser then
releases its locks the way it does for a closed tab. Every destroy, not only a configuration one:
a WebView whose activity is gone has no screen to come back to either way.

Cost, named: between that destroy and the new `CreateWebView`, a Rust-side message aimed at the
activity's WebView reaches the destroyed one, and Chromium drops it with its `destroyed WebView`
warning - where it previously reached the orphan, which no one could see. Gated by
`frontend/src/lib/mobile/androidWebViewTeardown.test.ts` (which also fails the day wry destroys the
WebView itself, so the override is deleted rather than doubled). **Owed: one Mi 9T reading on the
next pre-release - switch the navigation mode twice, then CDP must list ONE page and a salon text
refused before the switch must come back to its composer.**

### `AppOps: attributionTag  not declared in manifest` is the system's audio service, not this app (2026-12-05)

The Mi 9T (Android 16) logs `E AppOps: attributionTag  not declared in manifest of fr.emse.canari`
about 20 times an hour of ordinary use and 208 times in 11 minutes of calls. **No Canari code
passes an attribution tag**: nothing in the app or its plugins calls `createAttributionContext`,
and the manifest declares no `<attribution>`. Read on the phone on 2026-12-05, `1.8.7`:

- **The tag is EMPTY, not missing.** The two spaces are the whole tag: the bytes of the line read
  `attributionTag`, two spaces, `not declared`. Android writes `null` for an absent tag, so the
  caller hands `""`, which no manifest can declare (an `<attribution>` needs a non-empty
  `android:tag`) and which the app could not opt out of anyway.
- **The writer is `system_server`** (uid 1000, its binder threads), and the line comes in PAIRS.
- **The pairs are the start and the finish of `CONTROL_AUDIO` and `CONTROL_AUDIO_PARTIAL`.** The
  pair at `22:42:15.128/.129` is, to the millisecond, the `Access` start of those two ops in
  `adb shell dumpsys appops --package fr.emse.canari`, with `duration=+10s33ms`; the next pair at
  `22:42:25.161/.162` is their finish. The system UI's own pairs (`03:34:24.724/.725`, then
  `03:34:27.403`) match its `CONTROL_AUDIO` access of `+2s679ms` the same way.
- **Every app that plays sound draws it.** In the same buffer the line names the system UI (54) and
  another installed app (several hundred), neither of which shares any code with Canari.

So each audio playback this phone's audio framework tracks (a ring, a notification sound, the call's
audio, a WebView media element) costs two pairs, which is why a call of a few minutes, with its rings
and its routing changes, logs hundreds. The cause is the platform's audio service starting its
audio-control ops with an empty tag, and the fix belongs there; there is nothing to declare and
nothing to stop passing in this app. **How to re-read it**: `adb logcat -v uid,threadtime | grep
attributionTag` beside `adb shell dumpsys appops --package fr.emse.canari | grep -A3 CONTROL_AUDIO` -
a pair whose instant is NOT an access of those two ops would be a new cause, and is worth a new
entry.

### Wry main pipe patch

**Every WebView call Rust makes on Android crosses wry's "main pipe"**: a channel the tao thread (and
the main thread) send into, drained on the main thread by a looper callback woken by one byte on a
pipe (`patches/wry/src/android/main_pipe.rs`). Two Play reports read on 2026-11-03 trace to it, and
wry upstream carried both in every release up to 0.57.1, so `frontend/src-tauri/patches/wry` is a
vendored fork (of 0.57.1, rebased by hand onto 0.58.2 for tauri 2.13 on 2026-12-05) with its `CANARI PATCH` hunks, pinned `wry = "=0.58.2"` (a transitive crate
needs the pin, or a newer registry release out-resolves the path patch) and watched by
`vendored-upstream-report.sh` like the websocket fork.

**ANR `f51255a5a831e715b4fc8d976e87be11`** (3 reports, `1.1.1` and `1.2.3`, Pixel 8a and Galaxy S24
FE, API 36). Main thread: `WryActivity.onDestroy` -> `Rust.onWebviewDestroy` -> `MainPipe::send` ->
`crossbeam_channel` array-flavour `send` -> `std::thread::park`. The tao thread is parked in the
same `send`, from `InnerWebView::eval`. Upstream's channel is `bounded(8)`, and its only consumer is
the main looper - so once eight messages wait, a main-thread send parks the one thread that could
ever empty the channel. Play files it under the FCM `RECEIVE` broadcast only because that is what
could not be delivered while the main thread was stuck; FCM is a bystander. Upstream also
unregistered the drain for good the first time ONE message's JNI call failed (`recv()?` then
`is_ok()`), which fills the channel with nobody draining it. **Fixed by construction**: the channel
is unbounded (an unbounded `send` never blocks), the pipe's write end is non-blocking (a full pipe
already holds an unread wake byte, which owes a drain that takes the new message too, so `EAGAIN`
loses nothing), and a failed message is logged `[WRY_MAIN_PIPE]` and the drain goes on. The looper
callback retries a read interrupted by a signal (upstream unregistered the drain on ANY short read,
EINTR included). The only cases left - end of file, or a read error, on a pipe whose write end is a
static - log at error and then ABORT deliberately (`panic!` in the looper callback is SIGABRT
through `abort_on_panic`), instead of unregistering: owner decision, 2026-11-03, so Play Vitals
reports a crash rather than leaving a silently frozen UI. A drain handles at most the `len()` it
read on entry, so it terminates while other threads keep sending; a message sent after that read has
its own wake byte, or found the pipe full of unread ones, and a later callback drains it. A Java
exception left pending is described and cleared after EVERY message, not only a failed one - several
arms swallow a JNI error and the `Jni` closures return nothing, and an exception they leave would
poison the next message.

**Crash `e3697bc4ad55d069ebb94d3d4a528c34`** (1 report, `1.2.4`, Nothing Phone (2a), API 36).
`abort_internal` <- `ndk::utils::abort_on_panic` <- the looper callback registered by
`onFirstActivityCreateWry`. `OnDestroy` (not a configuration change) removes the activity's proxy;
a message queued for that activity before the destroy then reached `get_webview`, which `unwrap`ped
the missing entry, and the looper callback turns any panic into SIGABRT. Upstream measured the same
abort after a back gesture and fixed it in 0.57.2 (tauri-apps/wry#1846) -
silently; the fork keeps its own version of it, for the log line below. `None` is what every caller already handles,
and the gone-activity case logs `[WRY_MAIN_PIPE] no WebView for activity N` ONCE per activity - the
evidence the device row reads. The same abort had a second road: every reply to a requester was
`unwrap`ped, and a requester waits with `recv_timeout`, so an answer arriving after it gave up
panicked in the same callback. Replies now go through `reply`, which logs the loss.

Reading a later report: Play may cluster the deliberate dead-wake-pipe abort with `e3697bc4`, both
being a SIGABRT from the looper callback, so read the frames below `cb_handler` - an
`onFirstActivityCreateWry` closure means a dead pipe (the owner-decided abort), `get_webview` or
`handle_message` means a real regression.

`.github/scripts/tests/wry-main-pipe-patch.test.mjs` fails a rebase that drops any hunk (in
`main_pipe.rs`, in `binding.rs`'s looper callback, and the file chooser's `PickedFiles` hunk in
`kotlin/RustWebChromeClient.kt`), proves each check against the upstream code it
replaces, and asserts the `=` pin names the fork's version and a lockfile entry with no registry `source`. The device
reading is owed:
[device-verification](../device-checks-native.md#wmp-wry-main-pipe-after-activity-destroy).

**One hunk is PERMANENT, so the fork is no longer deleted when upstream carries the main-pipe fixes.**
`src/android/kotlin/RustWebView.kt` (a Kotlin template, not Rust) overrides
`onCreateInputConnection` to hand the WebView's input connection to the app's `KeyboardMediaBridge`,
which is what lets the soft keyboard commit a GIF. That is an app hook upstream will never carry,
and it has to live in the TEMPLATE: wry's `build.rs` rewrites `gen/android/.../generated/` from it on
every Android build, which is how the hook, first written in the generated copy, was lost for four
months ([chat](modules/chat-thread-gestures.md)). Once an upstream release carries
every main-pipe hunk, the fork stays as a re-applied template patch: the next rebase takes the
upstream crate whole and re-applies this one hunk, which
`.github/scripts/tests/android-keyboard-media-hook.test.mjs` fails without.

### A modal closed by its owner's state left the overlay stack, and the tab swipe stood down (2026-10-09)

On a fresh Feed after publishing a post the swipe to the camera did nothing three times, and worked
after one round trip through another tab (Mi 9T, 2026-10-06). `isSwipeNavActive` is false while
`historyOverlayStackDepth() > 0`, and `Modal` (and `bindHistoryOverlay`) only left the stack when
DISMISSED through it: a publish sets `showCreateModal = false` itself (`routes/posts/+page.svelte`),
the modal cleared its own reference and the entry stayed, until the next `beforeNavigate` drain -
the "round trip". `releaseHistoryOverlay` (`historyOverlayStack.ts`) now takes the entry off the stack
when `open` turns false, **without `history.back()`** (the owner is usually about to navigate, and an
asynchronous traversal after the router's push is the bug the drain's comment names): the browser
entry becomes the ghost `onPopState` already skips. Tests: `Modal.dismissal.svelte.test.ts` and
`historyOverlayStack.test.ts`. The mechanism is proven in jsdom; **the reading owed** is the original
one on a phone ([device-verification](../device-checks-ui.md#check-v---camera-swipe-on-a-fresh-feed-after-publishing)).

### The right-edge back gesture is excluded over the message list, and only there (2026-10-14)

An OWN bubble ends 12 CSS px from the right edge, so its last 17.5 px sit in Android's right
back-gesture inset (`EdgeBackGestureHandler mEdgeWidthRight=74` physical px on the Mi 9T): a reply
swipe started there was taken by the system, which cancelled the touch (conversation closed, or only
the keyboard when open) - 11 of 11 ([design-reference](design-reference.md#the-reply-swipe-that-sometimes-did-nothing-two-classes-measured-mi-9t-2026-10-14)).
User decision 2026-10-14: declare exclusion rects.

- **Scope, by a bridge:** `ChatArea` calls `excludeRightEdgeOver(list)` (`lib/mobile/edgeGestureExclusion.ts`)
  while the message list is mounted; it reports the list's vertical span in physical px to the
  `canariGestures` JavaScript interface of `MainActivity` (`setRightBand` / `clearRightBand`, the
  twin of `canariTheme`), re-reported by a `ResizeObserver`, cleared on unmount. Everywhere else the
  system right-edge back swipe is untouched.
- **Native:** `MainActivity.applyEdgeExclusions` sets the right rect on the WebView
  (`ViewCompat.setSystemGestureExclusionRects`, API 29+, no-op below) on each report and on each
  WebView layout change, skipping an unchanged result. The arithmetic is `edgeExclusion(Edge.RIGHT, ..., CapAnchor.BOTTOM)`
  (`gesture/EdgeGestureExclusion.kt`, pure, tested by `EdgeGestureExclusionTest` in `android-tests`):
  width = the REAL `systemGestures` inset (74 px here) + 8 dp margin, not a constant; a 0 inset
  (3-button navigation) means no rect.
- **The cost:** Android honours 200 dp of exclusion per edge in total, so a taller list is cut to its
  BOTTOM 200 dp (where a conversation pinned to the newest messages is read). The system Back swipe
  from the right edge is unavailable on those 200 dp while a conversation is open; higher up it still
  closes the conversation, and a reply swipe on an own bubble there is still lost.
- **The span excludes the composer:** the list reserves the floating composer as `padding-bottom`
  (`--chat-composer-height`), which the page subtracts before reporting, so the 200 dp are spent on
  bubbles. Reports are coalesced to the last value over 100 ms (the keyboard animation resizes the
  list continuously); native logs and re-sets only on change.
- **Known gap:** an overlay drawn over a mounted list (side panel on a phone, modal, media viewer)
  keeps the band; the right-edge Back swipe is unavailable there too.
- **Unaffected:** the system Back button / 3-button Back, and the LEFT edge gesture (no rect there, except over the feed - next section);
  the history stepping of "The hardware Back press had no owner" is unchanged.
- **The 74 px comes from `dumpsys`** (`EdgeBackGestureHandler`), not from the code: the first thing to
  read on the Mi 9T is the log line `gesture exclusion: spans={RIGHT=...} -> [...]` (an empty
  list there means the inset read 0; `API < 29: not applied` means the OS has no exclusion API).
- **Owed:** a reading on the Mi 9T through the next pre-release (own bubble, x >= 406.5 CSS px,
  keyboard closed and open; then the right-edge back swipe on the list screen must still work).

### The left-edge back gesture is excluded over every tab root with a section to its left (2026-10-21, widened 2026-10-24)

**Widened 2026-10-24 (owner): the exclusion first covered the feed alone; it now covers every tab root whose swipe has a `prev` (`/posts`, `/communities`, `/chat`, `/dashboard`), so the section swipe wins the left edge on all of them. The scope paragraph below is the rule as now written; the rest of the section was measured on the feed and holds unchanged.** Same defect, same cost: Android takes a left-edge start as Back, and the page only ever sees a `touchcancel`.

A swipe from the feed to the camera (the tab swipe's `prev` from `/posts`) started in the left
74 physical px (30 CSS px, `EdgeBackGestureHandler mEdgeWidthLeft=74` on the Mi 9T) was taken by the
system as Back: the page saw only `touchstart > touchcancel`, 8 of 8 (class B of the 2026-10-21
camera-swipe matrix, `<harness-dir>/a1-bench/camera-swipe-r1021/`). Owner decision 2026-10-21:
exclude the left edge over the feed, with the mechanism of the right edge above. Re-confirmed by the
owner 2026-10-30 (the two backlog rows asking for that decision are closed; the mechanism was
already built, #2184, and only the Mi 9T reading below is owed).

- **One mechanism, two edges.** The `canariGestures` bridge gained `setLeftBand` / `clearLeftBand`;
  `MainActivity.applyEdgeExclusions` holds one span per edge and hands BOTH bands to
  `ViewCompat.setSystemGestureExclusionRects` in one list (the call replaces the view's list, so a
  single-edge call would erase the other). That list is composed by the pure `bandsFor`, and
  `EdgeGestureExclusionTest` asserts that a LEFT span leaves the RIGHT band intact and the reverse -
  `MainActivity` itself is compiled by no pull-request gate. The arithmetic is
  `edgeExclusion(edge, ..., anchor)` in `gesture/EdgeGestureExclusion.kt`, the right edge's function
  generalised, not a copy. Below API 29 nothing is applied and the log line says `API < 29: not
  applied`. The page side is `excludeEdgeOver` in `lib/mobile/edgeGestureExclusion.ts`,
  with `excludeRightEdgeOver` (ChatArea) and `excludeLeftEdgeOver` (root layout) as its two callers.
- **Scope:** `wantsTabLeftEdgeExclusion` (pure, tested) - the pathname is EXACTLY a place of the swipe's own list (`MOBILE_SWIPE_PLACES`), a place lies to its left (`swipeNavTargetHref(.., 'prev')`: the camera, first of the list, keeps Back), the swipe is armed on this layout, no phone conversation is open (`isMobileConvoOpen`: `swipeBack` owns that edge), the keyboard is down, and NOTHING COVERING THE SCREEN (`screenCover.covered`: the reel viewer, a full-screen media viewer, a modal, the composer's camera) - each of those is closed by Back, so a band left under it would make a left-edge Back do nothing. A nested route (`/posts/<id>`, a conversation), the camera and every other route keep the left-edge Back. **The cost of widening:** on a tab root the left-edge Back swipe (leave the app, or step history) is gone over the central 200 dp; the Back button and 3-button Back are untouched. The root layout's `$effect` reports `.page-scroll-wrap` (the page area, the bottom bar's `padding-bottom` removed) and its cleanup clears the band on every route change, keyboard rise or viewport change.
- **Width:** the REAL left `systemGestures` inset + 8 dp, as on the right - 74 + 22 = 96 px on the
  Mi 9T, which covers the measured 30 CSS px band and widens with the user's back-sensitivity
  setting. A 0 inset (3-button navigation) declares nothing. **A dead zone remains inside the
  band:** a start on a horizontally scrollable strip (the feed's chip rows) is refused by
  `shouldIgnoreSwipeTarget`, so there the touch reaches neither the camera swipe nor Back. The span is CSS px x
  `devicePixelRatio`; dp come from native `density`.
- **The budget:** Android honours 200 dp of exclusion PER EDGE (and Android 10 caps the vertical
  extent at 200 dp), and ignores the excess silently. Each edge has its own budget, so the two bands
  never compete. The feed is taller than 200 dp (550 px on the Mi 9T), so the band is cut to 200 dp
  around the MIDDLE of the feed (`CapAnchor.CENTER`), where a thumb starts that swipe and where the
  matrix started every cell (y = 1300 of 2340); the right edge keeps its BOTTOM anchor. Above and
  below the band a swipe from the left edge is still Back - the declared cost.
- **No leak:** native re-applies on every WebView layout change (rotation is a `configChanges`, not
  a recreation) and the page's `ResizeObserver` re-reports the span; the rects live on the view, so
  a pause and resume keeps them. A `location.reload()` keeps the activity and its native spans, so
  the root layout calls `clearEdgeExclusionsForNewDocument` once per document before any surface
  reports - this also closes the same leak for the right edge.
- **iOS: nothing to do.** There is no system back gesture on the left edge of a WKWebView app here
  (no back-forward swipe), the iOS Back is the app's own `swipeBack`, only in a conversation, so the
  feed's left edge already belongs to the page. The bridge is absent there and the call is a no-op.
- **Owed:** a Mi 9T reading on the next pre-release
  ([backlog](../plan.md#readings-owed)).

### One Back with the message sheet open closed the sheet AND the conversation, and ten more surfaces shared the cause (2026-10-13)

Mi 9T, 3 of 3, three-button and gesture Back alike: with the long-press sheet open, one Back closed
the sheet and the conversation under it. `history.state` read `{canariOverlay:1}` with the
conversation open and still 1 with the sheet open: `MessageMobileActions` held no history entry, so
the Back popped the conversation's. An audit of every surface that covers the screen found the same
omission in the sheet's emoji picker, `ModalOverlay` (so the poll composer, every `showConfirm`,
`GifPickerModal`, the biometric offer, the document manager's dialogs, the agenda's reject dialog),
`FloatingSurface`'s sheet (every `Picker` and `DateTimeField` on a phone - inside a `Modal`, Back
closed the MODAL and left the sheet standing), the PDF viewer, the payer e-mail prompt, the feed's
post menu, the ecosystem launcher, the uncontrolled `GlassMenuButton` (the conversation header's
"..." on Android), the community admin drawer and the agenda's event form. Each now registers.

**Two changes to the mechanism came with it.**

- **`settleArrival` closes every overlay pushed after the entry a traversal LANDED on**, read off
  the entry's id (`{canariOverlay: id, canariLoad}`; ids grow per page load, and an entry from an
  earlier load reads as the router entry). It used to pop the top on any landing, which was wrong
  as soon as a GHOST sat above a live overlay: a sheet closed by a tapped action ("Repondre")
  leaves its entry behind (`releaseHistoryOverlay`), and the next Back then closed the conversation
  while the history stayed one entry out of step, so the Back after it did nothing. A landing that
  closes nothing now walks one more entry, so one Back always closes what the person sees.
  **That includes a Back pressed ON a ghost with nothing open** (review, 2026-10-13): a picker sheet
  closed by its choice, a confirmation answered, a post menu's entry tapped - the Back landed on the
  page's own router entry and the page did not move (read in desktop Chrome at 390 px, real
  `history.back()`: the first Back after a `Picker` choice stayed on the page). The module now keeps
  the entry the pointer is on (`here`, with the page address); a Back that leaves a ghost of this
  load for the same address walks one more entry, to the previous page. A walk's own landing never
  counts, and the drain forgets `here`, since the router then pushes or replaces that entry. **Left
  as it is:** on the history's first entry the walk is a no-op, so on a root tab Android's next Back
  is the one that leaves the app.
- **`bindHistoryOverlay` follows `getOpen` in its own effect and releases its entry when its
  component is destroyed while open** - a surface mounted only while open (the PDF viewer, the
  prompt) is closed by being unmounted, which no `getOpen` reports, and a live entry left behind
  stands the tab swipe down.

**The gate is `lib/styles/historyOverlayCoverage.test.ts`**: a file that marks a node
`use:coversScreen`, renders `SidePanel` or `FullScreenViewer`, or portals a `role="menu"`/`"dialog"`
must register, or sit in its `EXEMPT` list with a reason and the files that register in its place
(each checked to still register). Exempt today: `EventFormModal` (its two hosts register),
`ComposerGifPanel` (the composer registers), `ConversationSidePanel` and the `SidePanel` wrapper
(`useConversations` and `Sidebar` register), `FullScreenViewer` (its two consumers register),
`CallOverlay` (calling is held off; at revival the expanded call registers with Back = minimise),
and the card editor (fine pointer only). Not caught by the markers: inline dropdowns and hover
tooltips, which are not screen-level. Known and left: the lightbox's info sheet has no entry of its
own, so Back closes the whole lightbox. Proven in unit tests and on desktop Chrome at 390 px with a
real `history.back()`; **the phone reading is owed**: the original one (long-press, Back, the
conversation stays) on a build carrying this.

### The bar icons follow the page's theme, handed over by the page (2026-10-01)

Light theme, status bar icons WHITE on a white page (only the green battery showed). `enableEdgeToEdge()`
picks light/dark icons ONCE, from the OS `uiMode` when it is called, and `uiMode` is in `configChanges`,
so a live OS switch never recreates the activity. Read on a Mi 9T (Android 16) with `dumpsys window |
grep mLastAppearance`: a cold start is right in both themes (`LIGHT_STATUS_BARS LIGHT_NAVIGATION_BARS`
in light); dark -> light with the app open leaves no light flag. An in-app preference that differs from
the OS was wrong from the first frame for the same reason.

`themeStore` posts the resolved theme on every apply to the `canariTheme` JavaScript interface
(`MainActivity.ThemeBridge`, the twin of iOS's message handler), which sets
`isAppearanceLightStatusBars` and `isAppearanceLightNavigationBars` on the UI thread. Gates are blind to
the pixels: `androidWindowLayout.test.ts` pins both ends, the reading is `mLastAppearance` plus a
screenshot after `adb shell cmd uimode night no|yes`.

### The window layout: the keyboard, and the orientation lock

Both live in `MainActivity.onCreate`, both are in `gen/android` which `tauri android init` regenerates
from a template, and neither is caught by a compile. `frontend/src/lib/mobile/androidWindowLayout.test.ts`
reads the Kotlin and the resources as text for exactly that reason - it is the only gate either has.

#### iOS shrinks the WebView, and that is the same decision taken twice

**WKWebView is never resized for the keyboard.** It keeps its full height and only the VISUAL viewport
shrinks. `keyboardViewport.svelte.ts` notices and pins the app shell to the visible height - correctly,
given what it can see - but the DOCUMENT is still full height, so a keyboard-tall empty band opens
below the shell, and WebKit, auto-scrolling to reveal the focused field, scrolls the page straight onto
it. One cause, two faces again: a composer pushed out of reach, and a large empty zone appearing on
scroll.

`CanariApplyKeyboardLayout` (`canari_ios.mm`, on `UIKeyboardWillChangeFrame`) shrinks the WebView's
frame by the keyboard's overlap with its superview. That moves the LAYOUT viewport itself, so
`window.innerHeight` and the shell height agree again and the band cannot exist. **No web change was
needed**: `computeSnapshot` already reported `layoutInsetBottom: 0` for a natively-resized window - that
branch had been written for a native resize iOS never performed. The margin was never the fix on either
platform.

It settles the safe area for free, which on Android needed a second mechanism: a WebView whose bottom
edge no longer reaches the home indicator is given `safeAreaInsets.bottom == 0` by UIKit, so
`env(safe-area-inset-bottom)` stops reserving a strip that is now behind the keyboard.

**The WebView's scroll view is held inside its range (2026-10-01).** WebKit moved it while the frame
was shrinking - ~56 pt with the keyboard up on the chat list, the header off the screen - and nothing
moved it back once the content shrank under it; the page saw nothing. `CanariClampDocumentScroll`
runs on every change of the scroll view's offset and content size (KVO) and at the end of the
keyboard animation, puts an offset outside `[-inset.top, contentSize - bounds]` back
on its edge (the range ignores a bottom inset since 2026-11-30, below), and leaves a drag, its deceleration and its bounce to UIKit.

**The frame is the keyboard's ONE inset, on both sides (2026-11-30).** On the iPhone 12
(`1.8.0-alpha.6`, 2026-11-24) the page twice read `keyboard open 602px` for a 301 pt keyboard, the
screen blank below a 195 px page and the native "+" stranded mid-screen until the keyboard hid
(the entry).
Two sources had taken the keyboard off: the shell's frame and WebKit's own scroll-view inset. #4058
detached WebKit's keyboard observers (`CanariDetachWebKitKeyboardInset`); three more pieces make the
frame the only source whatever survives:

- **Why the screen stayed blank.** The settled line read `native offset=301.0 content=543.0
  bounds=543.0`: the document scrolled one keyboard up, so the 543 pt view showed the empty space
  below a 195 px page. `CanariClampDocumentScroll` left that offset alone because its range added
  `adjustedContentInset.bottom`, and WebKit's inset had opened that range. **The range is now the
  content's alone** (`contentSize - bounds`). Nothing of the shell's insets the bottom (the page is
  edge to edge), so a bottom inset is never followed, and the put-back line names it (`inset
  bottom`). The settled report adds an ERROR of its own when a bottom inset survives a settle.
- **The page reads the frame alone** (`readShellFrame`, `keyboardViewport.svelte.ts`). In the iOS
  shell the layout viewport is the room the frame leaves. A visual viewport shorter than the layout is
  WebKit's inset: it is reported once per change (WARN `ERROR a second keyboard inset`), never
  followed. The hand-off (`imeTarget.ts`) is spent only by the layout viewport. A visual viewport that
  shrinks on its own is WebKit insetting against a frame not yet set, and spending the hand-off on
  it let the page read the keyboard from WebKit.
- **What no viewport reading can tell, the shell's settled frame can.** Had only the visual
  viewport carried the 301 (layout 496, visual 195), the double-report rule would have absorbed it and
  the page would have read 301. It read 602, so the LAYOUT viewport was short too. That looks exactly
  like a real keyboard from the viewports alone. So every settle tells the page the frame's height
  (`window.canariKeyboardSettled`, from `CanariKeyboardLayoutSettled`). Whatever stands between the
  frame and `innerHeight` (the 47 pt WebKit keeps out at the top) is constant at one width, so the
  layout must move exactly as far as the frame between two settles (`settledFrameMismatch`). A
  difference is a WARN `ERROR the layout viewport left the shell's frame`, once per value, with the
  frame, layout and visual heights, so the next occurrence names the viewport that carried it. The
  syslog's `page` half is `<private>` on a TestFlight build, and the in-app log is not.
- **No witness judges what it cannot.** An overtaken keyboard change never settles, so a height change
  after a rise (the predictive bar) or a frame mid-animation is never compared. A reference holds for
  one width, so a rotation is never compared either. The visual-viewport report is judged only when
  the two viewports agree on the width (a rotation reaches them in different steps) and a keyboard is
  in play (a target held, or the frame shrunk) (`strayInsetJudged`). The native settle ERROR is
  logged once per WebView while it lasts: the "detached too late" case keeps its inset for life.
- **A hand-off is never left unspent.** A focus and a blur fast enough to be one resize left the frame
  full height before the page read it short, so the target was never spent and the page stayed one
  keyboard short: the same blank screen. The shell now sends `canariImeTarget(0)` on EVERY fall, not
  only one with a rise pending. The page also drops a held hand-off on `canariKeyboardFall` and at a
  settle (an ERROR `outlived its frame`, since the frame was set and the page never saw it).
- **In the shell the visual viewport's pan is not read either**: `updateOffsetOnly` writes 0 there,
  as `readShellFrame` does.

Tests: `readShellFrame`, `strayInsetJudged` and `settledFrameMismatch` in `keyboardViewport.test.ts`.
`keyboardViewport.iosShell.test.ts` drives `initKeyboardViewport` in the iOS shell: a rise reports
nothing; a second inset is reported once per change; the 602 shape is accused once; a rotation and a
height change after a rise log nothing; a fall, a 0 and a settle each end a hand-off the page never
saw land. The clamp's range, the settle's once-per-WebView ERROR, the settle's word to the page, the
always-0 fall and the page's order (frame read before the hand-off is resolved) are checked as text
in `iosKeyboardRiseHandoff.test.ts`. Verified by compiling and by tests only. The reading is in the
entry.

**A rise from no keyboard is handed to the page first (2026-11-13).** Animating the frame on a rise
drew the page one keyboard overlap lower and slid it up behind the keyboard, the composer hidden for
~150 ms on the iPhone 12; the page now lays itself out for the keyboard (`window.canariImeTarget`, the
contract Android uses) and the frame is set without animation once a screen-update proof says it is
drawn. A fall is announced first with the keyboard's own duration and curve, the frame snaps, and the
page rides its composer and thread down with the keys; height changes while open still animate the
frame ([keyboard-and-send-motion](keyboard-and-send-motion.md#5-ios-measured-on-the-iphone-12-2026-11-13)).

The target is recomputed from the superview's bounds on every event, so there is no remembered frame
to restore and nothing that can drift; the only state is the sequence that lets a late answer to a
rise tell it was superseded. `UIKeyboardWillChangeFrame` alone covers
appearing, disappearing, height changes and interactive dismissal: on the way out the end frame is
off-screen, the intersection is empty, and the overlap is zero. One path, both directions.

#### `android:windowSoftInputMode="adjustResize"` IS INERT, and the manifest still carries it

An edge-to-edge window is not resized for the IME. From Android 15 the attribute is not an error and
not a warning; `dumpsys window` states the outcome plainly, printing `EDGE_TO_EDGE_ENFORCED` right
next to the `adjust=resize` that was asked for. **Below 15 it is just as inert for this window**, which
this page used to deny (it said the attribute "still works below 15" and the listener was a no-op
there). Measured by the lead on 2026-11-14 on an API 34 emulator (Android 14, `google_apis` x86_64,
Android System WebView 113.0.5672.136), the keyboard-ride debug build at `16dd910d7`, with
`enableEdgeToEdge`, an injected fixed input on `/login`, a per-frame CDP probe and logcat: with the
keyboard open the WebView does NOT resize - `innerHeight` and `visualViewport.height` both stay 915
CSS px, open and closed; the listener reads an 883 px IME inset; `onPrepare` announces the compat
animation as 285 ms with a `PathInterpolator`; the page takes the target (`keyboard over the window:
336.38`), reveals the focused field, and the field sits above the keys; on close the inset is 0 and
the page takes 0. So the overlay contract below holds on 14 exactly as on 15+. The attribute stays in
the manifest as a statement of intent that nothing reads.

ONE cause wore two faces, which is why they were one item: the composer sat under the keyboard, and
the page could be scrolled onto a white band. Nothing resized, so the WebView's own scroll-the-focused-
field-into-view ran the document past the end of its content onto the Activity background - visible
because `onWebViewCreate` makes the WebView transparent on purpose (that is the startup-flash fix).

`applyKeyboardInsets()` sets an `OnApplyWindowInsetsListener` on `android.R.id.content`. **Since
2026-11-14 (#3556) it pads nothing and withdraws nothing**: it announces each change of the IME inset to
the page (`window.canariImeTarget({ px, durationMs, curve })`) and passes the insets on untouched, and
the page lays itself out over the keyboard and rides it
([keyboard-and-send-motion](keyboard-and-send-motion.md#6-android-since-2026-11-14---the-keyboard-covers-the-webview-and-the-page-rides-it)).
Before that it padded the content by the IME inset (a resize that showed a cropped or stretched last
frame for 8 to 13 frames) and withdrew the navigation-bar inset while the keyboard was up, because the
web layer's `env(safe-area-inset-bottom)` strip is wrong the moment the bar is behind the keyboard -
an empty band the page could be scrolled by (verified 2026-08-17, v0.14.0, Android 15: the band gone).
That fact still holds; it is now said by the PAGE, which pins `--safe-area-inset-bottom` to 0 while the
keyboard covers the window (`keyboardSafeAreaBottomOverride`), in the announcement's own task. The
native withdrawal reached `env()` a frame or more after the announcement, and that frame was a 12 px
step under the keyboard ride (Mi 9T, review D2). The status bar is untouched: it is still on screen.

#### A floating panel follows the keyboard from the VISUAL viewport (2026-11-10)

(Measured while the app still padded the WebView - the overlay note closes this section.) The
padding had a cost the composer never shows: **the layout viewport learns about the
keyboard late.** The inset listener pads the content once the IME's inset is dispatched; the
WebView's visual viewport has already shrunk by then. Read on the Mi 9T (`1.6.9` dev pre-release,
Android 16, over the WebView's DevTools socket), focusing the reaction picker's search field:

| after the focus | event | `innerHeight` | `visualViewport.height` | picker bottom |
| --- | --- | --- | --- | --- |
| +357 ms | `visualViewport` resize | 945 | 588 | 937 (under the keyboard) |
| +480 ms | `window` resize | 945 | 588 | 937 |
| +1000 ms | `window` resize (the double report) | 588 | 230 | 580 |
| +1285 ms | `visualViewport` resize | 588 | 588 | 580 |

`bindFixedPopover` (`actions/fixedPopover.ts`) laid panels out against `window.innerHeight` and
re-ran on `window` `resize` only, so for that whole gap - two thirds of a second here, several
seconds on the owner's phone - the reaction picker sat where it had opened, half behind the
keyboard, then jumped. A phone browser never shrinks the layout viewport at all, so there the gap
never closed.

The panel is now laid out in what the keyboard leaves: `innerHeight` minus
`currentKeyboardInsetBottom()` (`stores/keyboardViewport.svelte.ts`), the band below the visual
viewport, measured AT THE CALL rather than read from the last snapshot so no listener order can mix
a fresh `innerHeight` with a stale inset. It is the same geometry as the snapshot's `insetBottom`
(`keyboardInsetBottom`, one function for both): the double report is absorbed (its band reads 0,
not 343) and a pinch-zoom is not a keyboard. The action also re-runs on `visualViewport` `resize`.
Every panel it places gains it: both emoji pickers, the reactor list, the menus, the autocomplete.
`fixedPopover.test.ts` drives the four events above and asserts the panel's `top` after each.

**Since #3556 the Android app's keyboard fires none of those events**: the WebView is never resized
and its visual viewport never shrinks, so the action also re-places on the keyboard store's own
`onKeyboardInsetChange`, on the next frame (the placement reads layout, and the store has just written
its variables) - review F4, `fixedPopover.test.ts` drives an overlay announcement. In the app the band
is the announced height (`keyboardInsetBottom` returns `overlayPx`). **Owed: one reading on a phone** -
the picker's search focused, the panel above the keyboard as it lands.

#### The bottom nav reserves nothing

`BottomNav` is `fixed inset-x-0 bottom-0 z-30 md:hidden`, so it is out of flow and occupies no space
in any layout: everything that scrolls beneath it has to reserve its height (`4rem` plus
`env(safe-area-inset-bottom)`) or lose whatever ends up underneath.

`routes/+layout.svelte`'s `.page-scroll-wrap` does exactly that, for every ordinary page. **The chat
shell does not go through it**: `.page-scroll-wrap:has(.app-layout)` in `app.css` sets
`padding-bottom: 0` and `overflow: hidden` so the shell can be exactly one viewport tall and own its
own scrolling. That is right about the scroll and, until 2026-08-26, silently wrong about the
reservation - the padding was the only thing reserving the bar's height, and it went with the scroll.

What that cost, measured on the Pixel 6a through CDP:

| | |
| --- | --- |
| viewport | `innerHeight: 914` |
| conversation list box | `top: 170`, `bottom: 914`, `clientHeight: 744` |
| its nine tiles | span `698` px |
| so | `scrollHeight === clientHeight === 744`, `canScroll: false` |
| `elementFromPoint` at the list's bottom edge | `NAV.fixed inset-x-0 bottom-0 z-30` |

The last tile sat at `800..878`, under a bar starting near `848`. The browser was RIGHT that there
was nothing to scroll - the content fitted - and the hidden row was therefore unreachable by any
gesture. A swipe changed the accessibility tree by not one pixel, which is what "scrolling is
impossible" means from the outside. With a longer list the scroll works and the final row is still
parked under the bar at maximum scroll; the short list only makes the same defect total.

The remedy is `.mobile-nav-inset` in `app.css`, carried by the chat shell's own bottom-reaching
scrollers (both of `Sidebar.svelte`'s). It mirrors the nav's mount conditions - `md`, plus the
`keyboard-open` and `mobile-convo-open` classes `+layout.svelte` puts on the document element -
because reserved space the bar does not occupy is a dead zone at the end of the list. Content still
scrolls *under* the translucent bar, as intended; it can now be brought out from under it.

The same gesture carried a second defect. The list's pull-to-refresh called a handler that slept
600 ms and returned, trusting the visibility watchdog to reconnect - a timeout standing in for work,
and a spinner that promised something no user could check. The list is push-fed over the WebSocket,
so it has nothing to fetch while the socket is up: `pullToRefresh` now takes an `enabled` gate asked
**once per gesture** (whether there is work is a property of the moment, not of the binding), and
`MainChatPage` declines the pull while connected. While disconnected the pull calls
`session.attemptReconnect` - the backoff ladder is armed but may be 30 s from its next rung, and the
gesture is the user asking for that rung now. `attemptReconnect` clears the armed timer rather than
orphaning it and no-ops for a follower tab or an in-flight attempt, so it is safe to call directly,
and it awaits the post-connect sync, so the spinner lasts exactly as long as the work.

Pinned by `pullToRefresh.test.ts` (7 tests), including the negative control that an upward drag is
still handed to the scroller untouched - the half of the original report this code was not
responsible for.

#### Portrait is locked by a resource qualifier, not by the manifest

`android:screenOrientation` takes ONE literal value, which cannot serve a phone and a tablet - so the
decision is `R.bool.canari_lock_portrait`, `true` in `res/values/` and `false` in `res/values-sw600dp/`.
`sw600dp` is the SHORTEST edge, measured once for the device, so the qualifier does not flip when the
device is turned - which is the property that makes it usable for this at all. `orientation|screenSize`
stay in the activity's `configChanges`: losing them would tear the WebView down on a tablet rotation,
reloading MLS state and interrupting an in-flight send for a movement of the wrist.

Negative control, run 2026-08-17: under a forced `user_rotation 1`, Settings reported `cur=2400x1080`
while Canari stayed `cur=1080x2400`.

**Since 2026-11-09 this is the STARTING orientation, not a lock**: the video and camera screens ask for
another one through `canariOrientation` while they are mounted, and the configuration changes are what
keeps the activity alive through the turn - [screen-orientation](screen-orientation.md).

#### VIBRATE is a manifest permission, and `navigator.vibrate` fails silently without it (2026-10-06)

`navigator.vibrate` (MessageBubble, ReelCapture, `useNotifications`) goes through Chromium's
VibrationManager, which needs `android.permission.VIBRATE`; without it the call returns normally and
logcat holds the only trace, `cr_VibrationManager: Failed to use vibrate API, requires VIBRATE
permission` (Mi 9T, build `5b56dcb74`). The permission is in the tracked `gen/android` manifest (the
source of truth, since `gen/android` is committed) and `androidCaptureManifest.test.ts` pins it. It is
a normal-level permission: no runtime prompt. **Play's Data safety / permissions declaration may
deserve a look** at the next submission; owed ONE on-device re-read that a long-press now buzzes.

#### Asking for the permission: the rationale is acknowledged, never timed

**Android's own permission dialog takes every touch until it is answered**, which is correct for a
native dialog and is exactly why nothing else may be asking at the same moment. Until 2026-09-15
`startPushService` showed the rationale as a 6 s toast and opened the OS dialog 1200 ms into it, so
for the remaining 4,8 s both were on screen and the app took no input at all. Measured on A1 on
2026-09-14, on the first launch after an install - **and it presented as a WebView that had stopped
repainting while still answering CDP**, so the DOM said one thing and the screen showed another. An
instrument reading the DOM would have reported a working app; a screenshot is what separated them.

No duration would have been right. The number is a guess about how fast someone reads, and the thing
it races is a dialog the same function opens. The two are now sequenced by the one event that PROVES
the first is finished: the rationale is a real confirmation (`showConfirm`), and `requestPermission`
is only reached once the user has dismissed it. **Declining is honoured** - Android grants an app
very few chances to ask, and spending one on someone who just said "later" loses it for good;
registration continues either way, because FCM still delivers the silent data messages that keep the
conversation list in sync with pop-ups blocked.

The fix rests on a defect in `showConfirm` that had to be closed with it: a second dialog used to
overwrite the pending record INCLUDING its resolver, so the first promise never settled and any
`await` on it waited for the rest of the process. The replaced dialog now answers `false`.

**Two "Plus tard" end it (owner, 2026-12-08).** The rationale used to show at EVERY start: a decline stored nothing and the ladder runs once per process. `services/promptDeclinePolicy.ts` now keeps a decline COUNT per account on the device (`ACCOUNT_KEY.promptDeclines`, erased with the account's local data); at 2 the card never auto-shows again, and "Activer" ends it at once, granted or denied. No clock, no re-ask. The way back is Settings > Notifications (`PushPermissionSetting`, shown only in the app while the OS has the permission off; after an OS refusal it opens the app's system settings, since iOS never re-prompts and Android stops after two denials). A rationale replaced by another dialog before it was seen (`'replaced'`) is not counted as a decline. The card is `ConfirmDialog` on `ModalOverlay`. **The gap under it was the plate's margin plus the home-indicator inset (decided 2026-12-08, the iOS and Material sheet pattern, reversible):** on a phone every default bottom sheet is now flush with the screen's bottom edge, full width, bottom corners square, and `max(1rem, safe-area-inset-bottom)` is INNER padding, so the content clears the indicator and no page shows beneath. The design reference is silent on sheet margins. From `sm` up the centred dialog is unchanged; `phoneFullScreen` is unchanged; panels that are not sheets (`BootGate`, the mail menus) opt out with `flushSheet={false}` (`ModalOverlay.phoneFullScreen.svelte.test.ts`).

### Push notification handling

`CanariFirebaseMessagingService.kt` - the single FCM handler:

- `onMessageReceived` - processes data pushes (MLS messages, calls, channel events)
- Decrypts messages via JNI (`nativeDecryptMessage`)
- Decrypts media thumbnails via JNI (`nativeDecryptMedia`)
- Shows notifications: MessagingStyle for messages, CallStyle for calls
- Quick actions: Reply (text input) and Mark as Read (broadcast to `CanariNotificationActionReceiver`)

**A content-free wake-up push (`type: wake`, 2026-11-02) is fetched, then dispatched as the full
push.** With `platform_config.push_mode = wake` and a registration that declared `wake: true`
(`PUSH_WAKE_DECLARED[platform]`: Android 2 since WP-W4, iOS 2 since WP-W5 ([as built](../protocols/content-free-push-wp-w5.md))), an MLS push
carries only `type`, `queuedMessageId`, `silent` and, for a mentions-only conversation,
`notifLevel`. Each native receiver fetches `GET /api/mls/push/wake` with the PushSecret and runs the
answer through its ONE existing path: Android `onWakePush` fetches OFF the MLS lane and
`WakeOrder` hands the lane every push, wake or full, in ARRIVAL order (a full push cannot overtake an earlier wake still fetching; every wake ticket is settled at most 20 s after it ARRIVED, so nothing waits longer than that behind it) -> `dispatchPush` (`WakeAnswer.classify`
decides frame / gone / failed), the iOS extension `handleWake` -> `dispatch` (the fetched map merged
into `userInfo`, stage `wake-fetch`, the run re-kinded to the fetched type, causes `wake-<stage>`
letter-only), the iOS app
`CanariHandleWakeBackgroundFrame` -> `CanariHandleBackgroundFrame` for a silent frame. A failed fetch
is a `[PUSH_WAKE]` ERROR and a notification that says the message could not be loaded - never the
generic text. On Android a fetch that never reached the server is also HELD and replayed once a
network is back ([below](#a-wake-up-push-the-network-refused-is-held-too-2026-12-03)). Design, failure table and the P1 interlock:
[push-payloads-carry-nothing](../backlog.d/push-payloads-content-free-push.md#p1---push-payloads-carry-nothing-for-google-and-apple-owner-recorded-2026-11-01-decided-and-built-2026-11-02-switch-off-raised-from-p2-on-2026-11-10-by-principle-1-of-the-charter).

MessagingStyle takes two `Person`s and **both** need an icon. The sender's comes from `fetchAvatar(senderId)`; ours comes from `fetchAvatar(loadUserId())` - Android attributes the inline reply to the self `Person` while the reply is in flight, so an iconless self is a blank face on the only message in that thread the user actually wrote. `MlsContextLoader.loadUserId` reads just the `userId` field of `push_context.json`, deliberately not `loadPushContext`, whose expensive half is a Keystore round trip this caller has no use for. iOS shows a single attachment image rather than a thread, so it has no self `Person` and nothing to fix there.

#### One builder, two triggers

**Android had TWO message-notification builders until 2026-09-18, and they shared nothing but the
channel they filed on.**

| | the plain one | the rich one |
| --- | --- | --- |
| built by | the WebView, `tauri-plugin-notification` | `CanariFirebaseMessagingService` |
| triggered by | a WebSocket frame | an FCM data push |
| shows | a line of text | the sender's face, the thread, `Repondre`, `Marquer comme lu` |
| the id | `stableNotifId(conversationId)`, a hash | `getStableNotifId(groupId)`, a stored counter |
| suppressed when | the reader can SEE the message land (`canSeeArrival`) | the app is in the foreground |
| a tap | opens the app onto nothing | opens the conversation |

The two suppression predicates are **disjoint** - a backgrounded app satisfies neither - and the two
id namespaces cannot collide, so nothing merged them. A message that arrived over the socket AND was
pushed therefore produced two notifications side by side, which is exactly what the server arranges
when a frame is not ACKed within 10 s (`scheduleDeferredPush`). The user reported it with a capture
of the pair on 2026-09-18.

**The WebSocket frame is now a second TRIGGER for the same builder, not a second builder.** Both
paths post under `getStableNotifId(groupId)`, and Android replaces by id whoever posted - so the
second arrival is an UPDATE of the first.

**The web and the desktop cannot have the doubling, and one test holds both halves of why.**
`useNotifications.singleBuilder.test.ts` fails unless `useNotifications.svelte.ts` is the ONE file
that raises a banner (a service worker handling `push` would be a second builder), and reads
`commands/push.rs` to assert that `get_fcm_token` and `get_voip_token` answer `None` off a phone (a
desktop branch there would be a second trigger).

**A salon's two triggers title it two ways, and whichever posts LAST wins (NOTIF-14, `0.18.20`,
2026-09-23).** Since 2026-09-22 both carry the same stored `channel_messages.createdAt`, so the
builder recognises one message and the doubled line is gone (`ChannelNotificationDedupTest`); a post
that SUPERSEDES a line (the redraw a late seed triggers) is exempt from the already-announced set. But the PUSH models a salon as a 1:1 conversation authored by the
PLACE (`<Communaute> - #<salon>` as sender, empty `groupName`, because its cleartext payload names no
human), while the SOCKET models a group conversation authored by the human sender. Eleven sends: the
push fired eleven times and the socket twice; when both fired, the push's re-post won with
`group=false`, dropped the conversation title, and Android titled the shade from a message author -
the human name the socket had written (one caught run also showed `messages=6` falling to `5`,
unexplained). The socket's conversation title is the salon's name since `notificationGroupName`
returns `name` before `contactName` for a channel - `contactName` is the conversation KEY
(`channel_<hex>`, read by `conversations.get` and four identity matches), not a label.

Agreement has two shapes and they cost different things: the socket titles a salon exactly as the
push does (needs the community name plumbed from `useChannelWorkspaces` to `notifyInbound`, and drops
the sender's name from the Android banner), or the push gains a sender name (cleartext to FCM, which
today sees an id). The salon socket post may also be redundant - the "a backgrounded app ACKs the
frame so no push is sent" reasoning is about DMs - but eleven samples on one device are not enough to
delete a path on. Either way the fix is NOT to undo the dedup: the two triggers must agree, and a re-post must not drop a conversation title the notification already has.

That needed a call in the direction this app had never made, **Rust into Kotlin**, and the obstacle
is documented where it bites: a thread attached from native code has no Java frames on its stack, so
`FindClass` falls back to the system class loader and finds only the boot classpath. The app's own
loader is taken in `JNI_OnLoad`, where the stack still carries `CanariApplication`, and kept as a
global reference; `find_app_class` is the one way through it.

```
notifyInbound (useMessaging)
  -> sendSystemNotification (useNotifications)   -- isAndroidTauriRuntime() ? native : plugin
    -> postNativeMessageNotification (nativeNotification.ts)
      -> invoke('notify_native_message')        -- commands/notifications.rs
        -> find_app_class + call_static_method
          -> CanariFirebaseMessagingService.notifyMessageFromWebSocket   -- queues on WS_NOTIF_LANE
            -> Context.showMessageNotification   -- the one builder, in the companion object
```

Three things the seam carries, each load-bearing:

- **`groupName` is EMPTY for a direct message**, which is the server's own contract in
  `push-payload.ts`. Both triggers then render identically without being told which they are. It is
  a LABEL and not a discriminator since 2026-09-21 - `isGroup` travels beside it and answers the
  kind; see *The kind of conversation is its own field* below.
- **`sentAt` is the SENDER's instant**, and it is what the builder de-duplicates on - the instant
  ALONE, never the instant and the text. `MessagingStyle` re-injects the messages already in the
  shade, so a second trigger for one message recognises it there and refreshes without adding a line
  or alerting again. A wall clock read in the builder would stamp the same message twice and could
  never match; so would the body, because **the two triggers render one message differently** (a push
  runs `renderMentions` over the plaintext, a frame runs `getPreviewText`, which labels a media
  message, a poll and a bare link instead of quoting them) - they agree for plain prose and part
  company for everything else. **The salon push carries the same instant since 2026-09-22**, and it is
  not a second clock: it is `channel_messages.createdAt`, the stored column the socket half already
  reads off `channel.message.created`, so the two numbers are equal by construction and the exact
  comparison is correct rather than lucky. Until then that payload had no timestamp field at all,
  both triggers reached the builder with `sentAt = 0`, and a salon message that arrived both ways
  showed its line twice - the notification single, its thread doubled. **A post that SUPERSEDES a
  line is exempt from the already-announced set**, which is the half that had to move with the
  field: the generic "nouveau message" banner announces the message, and the redraw that opens it
  with a late seed would otherwise be refused as a second announcement of something already told.
- **`suppressInForeground` is FALSE for the WebSocket trigger.** Its caller has already asked a
  strictly finer question (`canSeeArrival`: can this reader see THIS conversation), so re-asking
  "is the app in front" in the builder would silence a foregrounded app showing another conversation.

**The plain builder is not deleted - it is now web-only** (and desktop, which reaches
`tauri-plugin-notification` through the same composable). They have nothing else, and they need
nothing else: neither registers with a push service - every command in `commands/push.rs` is
`#[cfg(any(target_os = "android", target_os = "ios"))]` and the frontend ships no service worker -
so on both the socket frame is the only trigger there has ever been. (This paragraph named a
`desktop.rs` until 2026-09-22; the only file of that name in the tree is a vendored keystore plugin
patch, and no desktop notification code has ever lived in one.)

#### What the shade cannot remember

**"Is it still showing" is strictly weaker than "has the user been told", and the builder had only
the first.** The shade goes empty on a swipe, a tap (`setAutoCancel`) or a read. After any of them,
a redelivery is indistinguishable from a first arrival.

And a launch is exactly when a redelivery happens: a push the app was never awake to ACK is still
queued, and the startup drain hands it back over the socket. So a notification the user had read and
dismissed came back every time they opened the app (`G2`, 2026-09-18).

`showMessageNotification` therefore keeps a bounded record of what it has announced, in
`SharedPreferences` (`canari_alerted_messages`), and consults it whenever the shade has nothing:

- **A SET, NOT A WATERMARK.** `sentAt` is the SENDER's clock and nothing synchronises the senders in
  a group, so "the newest instant already announced" would swallow a genuinely new message from
  anybody whose clock runs behind - a correctness bug traded for a duplicate. The question is *have I
  announced THIS message*, and only membership answers it.
- **`commit()`, not `apply()`**, because the case it serves is the process dying between the
  notification and the next launch - exactly when an in-flight `apply()` is lost. The write (the
  whole set, ~56 KB at the cap) runs on the builder's own thread, outside the read-elsewhere lock.
- **Written AFTER the post**, so a builder that threw on the way leaves nothing suppressing the retry.
- **Only where an instant identifies the message.** A reaction from an old reactor reaches the
  builder with neither instant and identifies no message of its own; the record never guesses.
- **The sender's instant decides, the server's when either side lacks it** (`AlertedMessage.same`,
  key `2|<conversation>|<sender>|<sentAt>|<serverAt>`; the 2026-11-25 three-part keys still read).
  The server's instant is one millisecond wide: two rows of one conversation queued in the same
  millisecond, compared on it because one side is a blind line, are one message here - the trade
  the unknown-sender rule already makes.
- **Bounded to 512 keys** (128 until 2026-12-01), and an eviction logs `rememberAlerted: set full`.
  Not measured on a device - the bench runs a release build, whose private files `run-as` cannot
  read - but sized by arithmetic: ~110 bytes a key.
- **A catch-up banner asks for EVERY message it stands for** (2026-12-01). The flush draws the last
  of N; the page sends all N as `announced`, and `notify_native_message` hands them to the builder
  (`<at>:<serverAt>:<sender>;...`, `AlertedMessage.parseAnnounced`). The server's instant rides
  along so a message whose push could not be read - recorded by that instant alone - is found too.
  One of them nobody announced is enough to alert, and all of them are recorded - the rule iOS's
  `claim_message_announcement` applies. Before, only the last was asked, so a flush whose last
  message was announced raised nothing for the rest.

##### A message the push showed is not announced again at the boot

**The defect (owner, Pixel, Play `1.8.3`, 2026-12-01)**: opening Canari in the morning posted
again the message notices already received, messages only. **Measured from the owner's in-app log**
(tags, conversation refs and outcomes only): three `[PUSH_SHOW] outcome=posted` for two
conversations, 10 to 27 minutes before the launch; then, at the launch, the boot pull
(`[PENDING] boot pull issued`, `fetched 6 pending`), `Batch into ...: 2 added, 0 upgraded` and
`1 added` with `[NOTIF] ... asking` / `Raised ... by the native builder` for the same two
conversations; only THEN `[FCM_CACHE] 3 message(s)`, each `already a full envelope, preview
dropped`, `Injection done 0/3`; and no `[PUSH_SHOW]` line for the re-raise (the in-app log records
`posted` and `redrawn` only, so the builder ended `ALREADY_IN_SHADE` or
`SUPPRESSED_ALREADY_ALERTED`). The pushes WERE decrypted; the generic line is not involved.

Three defects compounded, each fixed where it lives:

1. **The order of the login (the cause the log shows).** `sessionAuth.ts` consumed the FCM cache
   AFTER the boot drain, which the restore's seeding issues (#3073 put the drain first so the outbox
   reconcile and the restore verdict read the conversations as the queue left them). The drain
   therefore met the pushed messages as unknown ids, stored their bodies and ANNOUNCED them as new
   arrivals - the second ask of the builder for each message the push had drawn - and the cache's
   previews were dropped behind it. **The cache is now written to the store BEFORE the restore**:
   the drain finds a stored row, settles it as an upgrade (`batchAddMessages` -> `settleStoredBodies`)
   and announces nothing. The store writes are compare-and-set (`previewMayReplace`), so a preview
   never replaces a body whatever the order; the memory merge stays after the drain, for a row past
   the restored window, and finds the upgraded rows and leaves them. Pinned by
   `startupOrder.test.ts`. The resume path (`flushFcmCache`) already injected before its drain.
2. **A record that outlived its banner.** `ReadElsewhereMarks.bannerOf` answers from what THIS
   process last posted (the shade lags a `notify`), and a swipe forgets it through the delete
   intent. A TAP does not: `setAutoCancel` removes the banner and the system sends the delete intent
   on a swipe only (`NotificationManagerService` cancels a clicked notification with `sendDelete`
   false). With the record still there, the next post of the same message read "still in the
   shade", skipped the announced set, and re-posted the id - and `notify` on an id the shade no
   longer shows is a NEW post, which alerts whatever `setOnlyAlertOnce` says. The banner's tap intent
   now names it (`groupId`, `bannerNotifId`), and `MainActivity` hands every tap to
   `forgetTappedBanner` -> `ReadElsewhereMarks.tapped`, which drops the record and does not ask the
   shade either (it may lag the auto-cancel). `ReadElsewhereMarksTest`.
3. **An update that teaches nothing re-dated the line.** A second trigger for a line still in the
   shade was handed to `notify` as an update, which re-dates the notification and lifts it to the
   top. It now posts only when the line learned an instant or a sender, or the banner stands for a
   message nobody announced; otherwise `already in the shade, nothing new to draw -> not re-posted`.

**A line the push could not decrypt is recorded too.** The generic "nouveau message" line carries no
`sentAt` (it is inside the ciphertext), so it used to record NO key, and the drain's post of that
message found nothing. Both sides know the queued row's `createdAt` without decrypting (the push's
`serverAt`, the drain's `queuedCreatedAt`), so the line is recorded by it: a later post of the
message posts nothing once the line is gone, and replaces it silently at its place while it is up
(`SupersededLines.standInFor`, `RepostAlert`) - unless the real line is a MENTION and the generic one
sat on the plain channel, which Do Not Disturb may have silenced: that replacement alerts on the
mentions channel. A salon's blind line (no sender) is replaced the same way, by the row's
`createdAt`. This half was read from the code; the owner's log does not involve it.

**What was measured, and what was not.** Mi 9T, `1.8.4-alpha.8`, the bench account's DM: two DMs
pushed with the app in the background, then the app brought back - one line each, the drain logged
`0 added, 2 upgraded`. That was a WARM resume, whose path already injected first; the owner's case is
a page started anew (whether its native process survived is not in the log), and the reading owed
is one:
the entry.
Tests: `AlertedMessageTest`, `SupersededLinesTest`, `ReadElsewhereMarksTest` (JVM),
`announced_wire_tests` (Rust), `dismissedNotificationReplay.test.ts`, `startupOrder.test.ts`,
`nativeNotification.test.ts`.

**The web half of the same defect is elsewhere and is not this mechanism.** There, the replay is a
peer's ARCHIVE being merged into an empty store, which `batchAddMessages` counted as arrivals; the
caller now says which it is (`MessageBatchOrigin`, required). Two mechanisms because the two paths
know different things - only the native side ever saw the push.

#### A mention names its author from the phone's own copy (WP-MENTION-NAME, 2026-10-18)

The decision names the AUTHOR: "Alice vous a mentionné", "Quelqu'un" when the phone has never named
them. The name never rides the push and is never fetched on the push path (user decision,
2026-10-18): the server would have to send it, and Google or Apple would carry it.

- **Where the author was missing: the salon banner only.** Its title is `<Communaute> - #<salon>`
  and its push carries `senderId` alone, so a mention of the reader named nobody. On a mention of
  this reader (`mentioned=true`), the author line was a line above the body on Android
  (`mentionAuthorLine`, removed 2026-11-01: the salon line now names its speaker itself, below) and
  is the subtitle on iOS (the NSE's `mentionAuthorLine`,
  `CanariMentionAuthorLine`), from the existing `notif_social_mention_title` /
  `notif.social.mention.title` sentence - no new string. An MLS (DM or group) banner is unchanged:
  its push has always carried `senderName`, which is the title or the subtitle. **Only on a banner
  that shows the decrypted text** (2026-10-22): a blind salon banner draws no author line, no face
  and no mention route, because nothing proved the server's `senderId`
  ([channel-encryption 21.5](../protocols/channel-encryption.md#215-the-native-readers-wp-g2-4b)).
- **The salon banner names its SPEAKER (2026-11-01).** The owner read a `v1.6.0` Android salon
  banner with the message, no author name, no photo, and a "G" disc - the first letter of
  `#général`. Cause: `postChannelNotification` handed the composed title in as `senderName` with an
  empty `groupName`, so the only Person drawn was the salon, and the initials fallback was
  `generateInitialsBitmap(channelName)` by design. No photo means `fetchAvatar(senderId)` returned
  null (a remembered 404 or a failed fetch). One pure rule, Android `push/ChannelBannerAuthor`
  (tested in `android-tests`), now answers:
  - **Named** - the open PROVED the author and the phone holds their name: their name, face and
    initials. Proven means a **v2** session: the native open checks the minter and the signature and
    says so in its answer (`authorProven`, `background.rs` `open_graine_push`).
  - **Unnamed** - opened, but the author cannot be named: a **v1** session (`v1-session` - it opens
    for whoever the push names, so `senderId` is only the server's claim), or a proven author the
    phone has no name for. "Quelqu'un" with a "?" disc and **no photo**, which beside "Quelqu'un"
    would name them by the back door.
  - **Unproven** - a blind banner: "Quelqu'un" with a "?" disc.
  - **One shape, always**: the salon is the conversation title and every line has a speaker, each
    with its own Person key (`user:<id>`, `unnamed:<id>`, `salon-unproven`), so a notification
    mixing named, unnamed and blind lines never renames or merges the lines already in it. **No
    conversation shortcut** for a salon ([sharing](sharing.md)).
  - **A mention of the reader** posts on `canari_mentions` with no "<name> mentioned you" prefix: the
    speaker is above the line and the body says "@vous".
  - **One line, `[SALON_AUTHOR] author UNNAMED reason=...`**, at WARN for a fault (`unreadable`,
    `no-sender-id`, `no-account`, `no-names` - a file that exists for this account and names
    nobody) and DEBUG for an ordinary state (`v1-session`, `not-in-name-book`, `no-name-file`,
    `other-account`) - `ChannelBannerAuthor.accuses`, the one list.
  - **The name file's reason is said ONCE per banner**, by whichever reader reads it first: the
    speaker rule's line above carries it; when the rule did not read the file (a v1 row, a push
    naming nobody), the mention tokens read it and say
    `[SALON_AUTHOR] display_names.json names nobody reason=...` at the same levels.
  - **One answer per message, whichever trigger arrives first.** A backgrounded phone with a live
    socket gets BOTH triggers for one salon message (the server pushes every salon message), and
    the first one's line is the one the shade keeps (`alreadyPosted`). So the WebSocket trigger
    (`notifyMessageFromWebSocket`) applies the same rule, `ChannelBannerAuthor.of`, to the same
    inputs: the WebView's own open says whether it proved the author (`openChannelMessageProving`:
    a v2 session), that fact rides `notify_native_message` as `authorProven`, and the name comes
    from the same `display_names.json`. A v2 author is named by both triggers, a v1 author by
    neither (review of #2881, which caught a first version naming nobody on the socket path while
    the push named the author).
  - **Never a borrowed face.** The second trigger adds no line, so its large icon describes nothing
    shown: a shortcut-less post (a salon) takes the face of the last line SOMEBODY ELSE wrote,
    never the icon the second call brought, and never the reader's own inline reply (attributed to
    the style's user, `selfPerson`).
  - **The name is on disk before the socket trigger reads it.** `notifyInbound` resolves the sender
    (which notes the name for `display_names.json`), then awaits `flushNameMirror`, then posts: a
    proven author resolved in that very task is named, not "Quelqu'un".
  - **The title is the last trigger's wording.** The push titles a salon `<Communaute> - #<salon>`
    (`buildChannelPushTitle`, from its payload's workspace name); the WebView's salon row carries no
    community name, so the socket trigger titles it with the salon alone (`notificationGroupName`).
    The line, its speaker and its face are one answer; the title may change wording on the second
    trigger.
  The name never rides the push.
- **The mentioned person, inside the text, comes from the same file**: a body carries
  `@[<64 hex>]`, rendered by every native composer (Android `renderMentions`, the NSE's
  `renderMentions`, `CanariRenderMentions`). This device's own id is "you", anybody else is named
  from `display_names.json`, and an id the phone has never named stays "someone". Kept because it
  costs nothing beyond the author: one lazy "name book" per banner feeds both, so one file read at
  most.

- **Writer**: the WebView. `displayName.ts` notes every name it RESOLVES (a seeded name, or a
  fetched profile that carries one - never the unknown-user label) in `nameMirror.ts`, which hands
  it to `store_display_names` (`commands/display_names.rs`) **when a name is learned**: one write at the
  end of the task that learned it (a microtask, so a profile batch is one IPC), one write in flight
  at a time. No timer. Hiding the app flushes too, as an extra chance only - **not a guarantee**:
  WKWebView may suspend the page before an IPC started at `hidden` completes. What is guaranteed:
  a name is handed over in the task that learned it, so a name learned before the app left the
  front is on disk unless the page was suspended in that same instant (that banner says "someone";
  the next change or hide writes it). A failed write is kept and retried the same way. **Owed on
  hardware**: the iPhone reading of a mention by somebody first shown just before backgrounding.
- **A deleted account is dropped.** When the server answers that an id does not exist
  (`isAbsentUserError`, the typed deleted-account answer included), `noteDeletedAccount` sends it in
  `removed`; Rust drops it from the stored names, so a banner says "someone" (the web says "deleted
  account"). The phone only learns it when its app next asks for that id; a name stored before
  that stays until then.
- **The file**: `{"userId": <owner>, "names": {<id>: <name>}, "firstNames": {<id>: <first name>}}`,
  `firstNames` only beside a kept name, and dropped when a write changes that name without carrying
  a first name (2026-11-27: what a dead app's push titles an UNNAMED group
  by, [chat](modules/chat-new-conversations.md); the
  mention readers ignore it), merged per owner, capped at 2000
  names (this write's names kept first, then the stored ones in key order - NOT "the most recent":
  inside one oversized batch, key order decides which stay), written by temp file + rename. On iOS the command also
  writes the App Group copy the extension reads, at the call rather than at the next lifecycle
  mirror.
- **Readers** use it only when its owner is the account in `push_context.json`; the account
  deletion (`delete_user_push_files`) removes it only when its owner is the deleted account, in
  the data directory and the App Group - and a failure there is logged and returned AFTER the
  other push files are removed, never before them. The factory wipe takes the data-directory copy with every other
  top-level file, and removes the App Group copy through `wipe_group_names` (`storage.rs`, any
  owner; no App Group container is logged at ERROR and returned after the rest). It reaches ONLY
  that file in the group: `push_context.json` and the extension's caches are not the wipe's today
  ([backlog](../backlog.md)).
- **A sign-out leaves it, like every other push file**: sign-out unregisters the device on the
  server and removes no local push file (`push_context.json` and the outbox stay too). The owner
  check keeps it from any banner of another account, the next account's first write replaces it,
  and the same account signing back in reuses it.
- **Pinned** by `nameMirror.test.ts` (write on change, one in flight, the deletion, the hide as an
  extra flush, the owner, the one file name across four toolchains), the Rust tests in
  `display_names.rs` and `push.rs` (a deleted id dropped; an unreadable names copy does not stop
  the rest of the deletion), `displayName.spec.ts`, `nativeStrings.test.ts` (the author line on the salon path of all three composers,
  the MLS path left alone, the sentence in every table) and `initialsFallback.test.ts`; nothing
  here runs Kotlin, Swift or ObjC. **Owed**: on the Mi 9T, whether the COLLAPSED shade shows only the first line of a mention (the author line is line 1 of the MessagingStyle message and may hide the text); one look on each phone - a salon mention by somebody
  the app has shown, then by somebody it never has ([backlog](../backlog.md)).

#### The language a notification speaks

**Not the phone's.** The Français/English toggle in Canari's settings and the device language are
two different settings, and only one of them is the user telling THIS app what to speak. The choice
is mirrored into `push_context.json` by the WebView while the app is open - a background process
cannot ask the WebView, which is precisely why it is written down - and every native surface reads
it from there:

| Platform | Table | Resolver |
| --- | --- | --- |
| Android | `res/values/strings.xml` (French, default) + `res/values-en/strings.xml` | `appLocaleContext(context)` in `AppLocale.kt` |
| iOS app | `canari_iOS/{fr,en}.lproj/Localizable.strings` | `CanariLocalized()` in `canari_push.mm` |
| iOS NSE | `canari_NSE/{fr,en}.lproj/Localizable.strings` | `NotificationService.localized()` |
| Rust push scanner (both platforms) | `mobile/push_text.rs` (`PushText`, fr + en) | `PushLanguage::from_tag(locale)`, the tag each native caller passes down |

The Rust row covers what the scanner composes from a DECRYPTED message - a system event, a reaction,
a photo or a voice message, a poll, a call (WP-PUSH-I18N, 2026-10-18;
[chat](modules/chat-envelope-and-events.md)), and a
CanaReel sent in a conversation, which also comes back as `mediaKind: "reel"` with its key withheld so
no thumbnail is ever attempted (WP-RC-7, 2026-10-19;
[reels-in-chat](modules/reels-in-chat.md#push-text)).

The appex has its OWN copy because an app extension is a separate bundle and `Bundle.main` there is
the appex - that duplication is the platform's, not a choice, and it is what Android does not have
to do with `res/values`.

`appLocaleContext` returns a `Context` whose resources resolve in the app's language, so the rule on
Android is mechanical: **the receiver decides the language, not the call.** `res.getString(...)`
where `res` came from `appLocaleContext`; a bare `getString(...)` is the Service, which is the OS
locale, and is wrong for exactly the users whose two settings disagree - invisibly, for everyone
else. It reads `push_context.json` once per call, so it is resolved once per notification and passed
down. `R.string.app_name` is exempt: the brand is the same word in every language and lives only in
the default resources.

**Since 2026-08-19 the SERVER writes no sentence at all.** `social-service` used to compose the
body for a comment, a reply, a mention, a reaction and the two form reminders - the first four in
French for everyone, the last two in English for everyone, in the same service. It is the one layer
that cannot know the reader's language: no header carries it and no column stores it, so this was
never a translation that had been forgotten. A push now carries a `contentKey` from a closed set
plus the two pieces nothing translates - who acted, and one fragment whose meaning is fixed per key
(the text somebody typed, or the emoji) - and each native surface writes the sentence from the
tables above. The message-reaction push always did this; it is now the rule rather than the one
exception. A `locale` column server-side would have been the wrong repair: it makes the server
authoritative about a preference that lives in the app.

The keys are `PushContentKey` in
[`apps/social-service/src/push/push-content.ts`](../../../apps/social-service/src/push/push-content.ts);
the composers are `composeServerNotification` (Kotlin), `applyServerContent` (NSE) and
`CanariComposeServerNotification` (`canari_push.mm`). Clients built before that date read `title`
and `body`, which are still sent in their old wording until 2027-02-19 - dropping them does not
degrade an old client, it BLANKS it
([legacy-compatibility](../legacy-compatibility.md)).

**The typed fragment is PLAIN TEXT, measured as a reader sees it (2026-09-28).** A post's
notification quoted its Markdown as written - `## Soirée **ce soir**` on the lock screen and in the
app's list - and a mention travelled as `@[` + 64 hex characters, which the app resolves when it
draws its list but a phone's push handler, having no name directory, showed as it arrived. So
`previewOf` runs `markdownToPreviewText` first - each construct removed by its SHAPE (a heading
marker at a line start, emphasis around a word), never by deleting `#*_-` wholesale, which would
turn `Saint-Étienne` into `Saint Étienne` - and budgets a mention as a name (`MENTION_WIDTH`, 12)
rather than its 67-character token, never splitting one. The stored row keeps its tokens for the
app; the PUSH gets names from `PostNotificationsService.renderMentionsForPush`, and a member the
server cannot name is dropped from the line rather than shown as an id. Rows written before the fix
keep their Markdown: nothing rewrites them.

**Nothing in either build connects those two sides**, which is the hazard while the shim lives: a
key with no resource silently falls back to the server's wording and looks deliberate.
`nativeStrings.test.ts` reads the union type out of the service's source and holds it against all
six tables and all three composers - and was mutation-checked by deleting one string.

**A notification channel's name and description are written ONCE, at creation.** Android keeps the
strings the channel was given, and re-creating an existing channel changes nothing - so a user who
switches language afterwards keeps the wording of the day they installed. Deleting and re-creating
the channel would fix the wording and discard the sound and importance THEY chose, which is the
larger harm. `ensureChannels(context, manager)` therefore takes a `Context` and does its best at
creation time; there is no repair after it.

**The notification plugin's own "Default" channel is deleted at every resume (2026-10-09).**
`tauri-plugin-notification` 2.4.0 creates a channel `default` when it loads, named and described
with the hardcoded literal "Default" (`TauriNotificationManager.kt:96`), so a French app's settings
listed six French channels and one called "Default" (measured 2026-09-23). Nothing posts to it - every
`sendNotification` goes through `androidNotificationOptions`, asserted by `notificationChannels.test.ts`
- so `CanariApplication.removePluginDefaultChannel`, called from `MainActivity.onResume`, deletes it:
not from `Application.onCreate`, which runs BEFORE the plugin's load creates the channel. This was
written and checked by the test; **READ on the Mi 9T on `v1.2.2` (2026-10-10, `dumpsys notification`): `default`
is `mDeleted=true` under `fr.emse.canari`, the six Canari channels remain, the APK carrying it compiled in CI.**

**iOS's quick-action titles are the one native string that CAN follow a language change**, and they
do. `setNotificationCategories` REPLACES the whole category set, where an Android channel is written
once and never again, so `CanariRefreshNotificationCategories` re-registers Reply / Send / Mark as
read whenever the mirrored locale has moved - and returns immediately when it has not.

**Its trigger is a proof, not a poll.** It is called from `UIApplicationWillResignActive`
(`canari_ios.mm`), because a quick-action title is only ever READ on a notification the user can
see, and seeing one requires the app not to be frontmost. That transition therefore cannot be
skipped between the settings toggle that changes the language and the first banner that shows the
titles. No timer, no observer on the JSON file, and the locale guard makes every other call free.

Both halves are pinned by `frontend/src/lib/mobile/nativeStrings.test.ts`, because nothing else can
see across a `.kt` and an `.xml`: every `R.string.x` is declared, `values/` and `values-en/` carry
the same keys (bar the brand), the format arguments match, no key is dead, no accented literal
survives in Kotlin, and every `getString` goes through the app locale. The iOS half of that file
holds the four `.lproj` files to the same shape - a key present in one language and not the other
ships the KEY ITSELF as the notification body, since both resolvers pass `value: key`.

**And a third block holds both platforms to something neither of the first two can see: NO NATIVE
SOURCE MAY CARRY A LITERAL A TABLE ALREADY TRANSLATES.** Holding resource files against each other
is blind to a sentence that never entered a table, which is how six French literals survived in the
Swift and ObjC sources for two days after the tables were written. Three properties make that check
need no wordlist and no exemption list:

- **The corpus is the FRENCH side of every table only.** Every identifier these sources carry is
  English by rule, so the push `"channel"` type and the `"reply"` action id fold straight onto an
  English translation - four false positives, measured, before the corpus was narrowed. French is
  the one language in which a literal cannot be an identifier.
- **Comparison is folded**: lowercase, diacritics stripped, Swift `\u{...}` decoded. The defect was
  spelled `Repondre` for `Répondre` and `Appel vid\u{00e9}o entrant` for `Appel vidéo entrant`, so
  exact equality would have found neither.
- **Decoration is stripped at both ends**, because the two call literals were an emoji the table
  does not carry followed by a sentence it does.

What it still cannot see, and the test says so in its own header: a French literal whose wording
exists in no table at all. On Android the accent heuristic catches most of those; on iOS nothing
does.

**Read on production, 2026-11-14:** all 475 `[PUSH_REGISTER]` lines of the 15.5 hours after the
`v1.6.11` deploy carry `locale=fr` (376) or `locale=en` (99), none `unstated`, on both platforms.
The visible half (the sentence a failed NSE shows) cannot be provoked on demand.

#### The face on a notification, and what happens when there is none

Every notification that names a person tries to show that person. **When it cannot, a coloured disc
with their first letter is drawn instead** - Android has done this since the beginning, and both iOS
paths used to show nothing at all, so the same failed avatar request produced a letter on one phone
and a blank square on the other.

There are three implementations and there cannot be fewer - `generateInitialsBitmap` (Kotlin),
`CanariInitialsImagePath` (ObjC, the app) and `initialsImageUrl` (Swift, the appex, which shares no
code with the app). What must be identical is the colour (`#6366f1`) and the 0.4 letter ratio; what
legitimately differs is the size - 96 px on Android, where it is a small icon beside the text, and
192 px on iOS, where an attachment is rendered at banner size. `initialsFallback.test.ts` holds the
three together, including the size difference as a deliberate one.

**The avatar branch decodes through the image HEADER first, and the reason is that its resolution is
not ours.** The bytes come from MiGallery, through core-service, through `/api/mls/push/avatar`, and
no hop in that chain carries a size parameter - so what arrives is whatever its owner uploaded.
`fetchAvatar` used to hand those bytes straight to `BitmapFactory`, and `circleCrop` then allocated a
SECOND `ARGB_8888` bitmap at the source's own shortest edge, so a 3000x3000 photo cost about 36 MB
twice over, in the FCM service process, for an icon the framework draws at
`notification_large_icon_width`. Running out of memory there does not soften the icon: it loses the
notification. `decodeSampled` reads the header with `inJustDecodeBounds` (no pixels allocated), picks
the largest `inSampleSize` still at or above that platform dimension - powers of two only, which is
all the decoder honours - and `circleCrop` takes the remaining factor of under two by scaling its
draw. Both call sites route through it, which is why neither carries a copy. **The initials disc
keeps its own 96 px**: that number is a three-platform contract, pinned by `initialsFallback.test.ts`
against the two Apple copies, and it is not the avatar branch's business.

**A SOCIAL push names its picture with an ID, and the two ids are not interchangeable.** Until
2026-09-17 the social branch had no image at all on either platform - `showSimpleNotification` built
a small icon and a line of text, the iOS extension wrote the sentence and attached nothing - so a
post from an association arrived grey while a message from one of its officers arrived with a face
on it. The payload now carries at most one of two fields, and **never a URL**: a field naming a
LOCATION would let whoever composes a push point a background service (the FCM service, the NSE -
both running before any app code) at any host, with the device's own network identity. An id can
only be concatenated into a route the device already knows:

| field | route | authentication |
| --- | --- | --- |
| `iconUserId` | `/api/mls/push/avatar/<id>` | `PushSecret` |
| `iconMediaId` | `/api/media/public/<id>` | none - what a signed-out `<img>` fetches |

Which one to call therefore has to SURVIVE THE WIRE rather than be guessed at from the shape of a
string, which is why `fetchPublicMediaIcon` / `fetchPublicMedia` are separate functions rather than a
flag on the avatar fetch. `publicMediaIconId` (server) validates the id it is handed, and the natives
sanitise again, because that is the half that holds if a payload is ever composed somewhere else.

**AND IT IS HANDED THE ID COLUMN, BECAUSE THE FIRST VERSION PARSED THE URL BESIDE IT.** `associations`
stores `logoMediaId`, written only by the upload path from what the media-service answered, and
`logoUrl`, a display string the same path builds as `/api/media/public/<id>?v=<updatedAt>`. The icon
read the URL, against a pattern anchored right after the id - so the cache-buster every re-uploaded
logo carries made it match nothing, and the push fell back to the publishing MEMBER's face. **40 of
the 91 associations on production, measured 2026-09-21** (`GROUP BY` on the column shape: 50 bare
paths, 40 with `?v=`, 1 null); a reader on 0.18.17 is who noticed, and no gate here could have.

Widening the pattern would have been the wrong repair, and `push-content.spec.ts` says why: the
anchor is deliberate and `?redirect=https://...` is what it refuses. The fact was never in the URL -
**carry the discriminator from where it is already KNOWN**, which is the column next to it. The two
are not one fact: the URL is what the in-app notification row renders, the id is what a push may
concatenate, and the announcer now passes both. The remaining fallback logs at `warn` and separates
its causes - `absent` is a logo nobody uploaded (one production row), `present but refused` is a
broken column. **A push naming no picture draws
none**, which is the form reminder's case: it has no actor, and an initials disc would put a letter
where nobody's name is. The HTTP-to-bitmap block is shared with the avatar path (`cachedRemoteIcon`
in Kotlin, `cachedRemoteFile` in Swift); on Swift the request is a CLOSURE so that a cache hit does
not pay for the Keychain read the avatar URL needs, which is the ordering the original was careful
about. The Android social branch runs under `runWithWakeLock` for the same reason the reaction branch
does - it now performs network I/O, and `onMessageReceived` must return.

Two decisions inside it are easy to get wrong:

- **the disc is the LAST resort, below the media thumbnail.** iOS renders only the first attachment,
  so a letter replacing the picture a message is about would be a regression wearing a fallback's
  name. Order is media, then avatar, then initials.
- **a salon draws the SALON's letter, not the speaker's.** The title there is
  `<Communaute> - #<salon>`, so anything deriving the letter from the title would draw the community
  - or a bare `#` when the community could not be named. Both platforms pass the salon name
  explicitly, and on iOS that is why the name is a PARAMETER of the shared notification function:
  only the call site knows what the letter should stand for.

**REACTIONS TO ONE POST ARE ONE NOTIFICATION WITH THE FACES OF WHO REACTED (user, 2026-10-08).** A
Pixel 6a showed six separate `Nouvelle reaction - X a reagi Marteau a votre publication`, each alone
and none with a face. Three defects, three fixes:

- **No face**: `addReaction` built its push with no `icon`, while the other path (`createNotification`)
  did. It now names `{ kind: 'user', userId }`, so `iconUserId` rides like any social push.
- **`Marteau` instead of the emoji**: `Post.reactions` stores the picker's French LABEL and both
  callers handed it to `reactionContent`, whose `arg` is the emoji. `reactionTypeToEmoji`
  (`push-content.ts`) converts once on the server; a spec reads the frontend's `REACTIONS` and
  fails if the two lists drift, and an unknown type logs at `warn` and is drawn as the heart the app
  draws.
- **Six notifications**: since 2026-11-14 the SERVER decides it, for reactions and comments alike
  ([one live notification per post](../engagement.md#the-owners-decision-of-2026-11-14---what-concerns-you-directly-is-never-dropped-one-live-notification-per-post)): every push about the
  reader's own post carries `collapseId = post_activity_<postId>`, `quiet` while the post's bell rows
  stay unread, and `contentCount` (the other people of the same kind). Android keys the notification
  on `collapsedNotifKey(collapseId)` and posts a quiet one with `setSilent(true)`; the title reads
  "A et N autres ont commenté" / "N réactions". The client ledger of 2026-10-08
  (`PostReactionGroup.kt`, SharedPreferences `canari_post_reactions`, the face collage) is DELETED:
  it grouped on the shade, a second source of truth, and the bell's read state is now the only one.
  A device that ran the old build keeps an orphan `canari_post_reactions` preferences file, never
  read again.

**iOS** gets the same identity: chat-delivery sends the push with the `apns-collapse-id` header and
the `thread-id` both set to the `collapseId`, so a later push REPLACES the delivered one; a quiet one
carries `interruption-level: passive` and no sound. The NSE writes the count line and keeps a quiet
one passive; with the app alive, `canari_push.mm` posts its local twin under the same identifier
(`CanariPostLocalNotification`) and files a passive one in the list only. **Inferred, not yet read on
an iPhone**: that a local request whose identifier equals the collapse id replaces the remote one.

**"NO PICTURE" IS REMEMBERED ON ANDROID, AND NOTHING ELSE THAT IS NOT A PICTURE IS (2026-10-01).**
`cachedRemoteIcon` used to write its file only on a `200`, so a person with no photo - every bench
account, and many real ones - cost a request on EVERY notification, in the FCM process, before the
post ([durable-rules](../durable-rules.md): a cache that only remembers successes amplifies every
failure). A `404` now writes an empty `avatar_<id>.absent` beside `avatar_<id>.jpg`: core-service
answers `404` for "this user has no photo" and for an estate with no provider, and the push proxy
forwards it unchanged, so it is the one status that is an answer about the picture. **A `502`, a
`503`, a `401/403` or a transport failure writes nothing** - the bad Wi-Fi of 2026-10-01 drew the
initials once and the faces on the next notification, which is right. Image first, marker second,
both on `AVATAR_CACHE_MAX_AGE_MS`: a `200` deletes the marker and a `404` deletes the image, and a
newly added photo reaches the shade no later than a CHANGED photo already did. The `avatar_` prefix
keeps the marker inside the device wipe (`storage.rs`). **iOS (`cachedRemoteFile` in the NSE) is
unchanged** - it still asks on every miss, and stays so until it can be read on the iPhone bench
build. Pinned by `messageNotificationShape.test.ts`.

**A face the app has drawn is in the notification's cache before any push needs it (Android,
2026-10-01).** `userAvatarCache.ts` hands the bytes of every avatar it LOADS (the same bytes once per
process, below) to `store_avatar_mirror` (`commands/notifications.rs`), which writes
`files/avatar_<id>.jpg` - the very file `cachedRemoteIcon` reads first - and deletes the
`.absent` marker beside it. One cache, one reader: a contact seen in the app no longer depends on the
network for the notification's face. The id comes from `Avatar.svelte`, which holds it, never from
the URL. The file name is spelt twice, Kotlin and Rust, and `avatarMirror.test.ts` holds the two
together. **The clock**: the mirror's mtime is the moment of the write, so the native 24 h now
measures "since the app last drew this face" - a contact seen daily never ages out, and a changed
photo can be up to two days stale in the shade (the browser's 24 h `max-age` until 2026-10-08, now only the native one).
No ETag is carried: a cross-origin `fetch` cannot read it without an `Access-Control-Expose-Headers`
nobody sends, and the reader would need the network to compare it. **The bytes go as ONE base64
string (`{ userId, dataB64 }`), never a raw invoke body**: the first version read
`tauri::ipc::Request` and the Mi 9T refused every call with "the body is not raw bytes" - the
Android IPC turns a typed array into JSON. Until 2026-10-13 they went as a number array (`data`, the
shape `save_mls_state` takes), ~3.6 JSON characters and one JS number per byte, built and
serialised on the main thread: 50 faces of 7.5 KB (the production median, read from the edge log:
p10 5.0 KB, p90 12.4 KB, max 16 KB) held it 360-440 ms on the Mi 9T, against 130-150 ms as base64.

**A face is written once per process, not once per load (2026-10-13).** "Once per load" was every
salon open: the avatar answers `no-cache` + ETag, each mount revalidates (a `304` the WebView's HTTP
cache turns back into the same bytes), and the blob pool forgets a face with its last mount - so a
store Pixel 6a re-mirrored 7/50/11/24 faces for four salons, identically on every repeat.
`avatarMirror.ts` keeps the SHA-256 of what it last wrote per user, for the life of the process,
and writes only bytes it has not written; a failed write is forgotten so the next draw retries, and
the factory wipe forgets them all right after `clear_app_data` deletes the files (`deviceReset.ts`),
or the next account signed in on that process would never be mirrored a face. What
that gives up: the first write per process refreshes the mtime, so a process alive over 24 h lets
the shade fall back to the network for a face it keeps drawing - the cost before any mirror. A body that does not open like a JPEG/PNG/GIF/WebP is
refused, so a proxy's `200` HTML page never becomes a face. iOS is not mirrored: the extension reads
an app-group container this command does not write.

Read on the Mi 9T (2026-10-01): with the command handed a 3561-byte JPEG for the peer, the app's
process killed and `adb reverse tcp:8081` REMOVED (the API unreachable, the FCM link up), the next
push logged `fetchAvatar: from cache for c71e1a5b` and `hasAvatar=true` with no request, and the
shade drew the mirrored face. A 3-byte non-image was refused (`3 bytes that are not an image`).
**What that run could not show is the Avatar component producing the bytes itself**: the bench
accounts have no photo (the local estate has no provider, so every avatar answers `404`). The
WebView's cross-origin read of that answer DID succeed (`status 404`, not a thrown fetch), so a
`200` reaches the blob branch that mirrors - which `userAvatarCache.test.ts` pins.

**A conversation names every author, a direct message included (user, 2026-10-01).** A DM was posted
in Android's one-to-one `MessagingStyle` shape, which from API 28 is decided by `isGroupConversation`
alone: the other person's name is the title and appears above none of their lines, while our own
reply carried "Moi". The user read that as lopsided. The two MESSAGE triggers (the push and the
WebSocket frame) now pass `namesEachSender = true`, so a DM takes the group shape with **no title**,
and our own lines say **"Vous" / "You"** (`notif_sender_self`; the NSE composes no thread and has no
such string). **Both titles were read on the Mi 9T (Android 16) and the untitled one kept**: titled
with the person, the collapsed line read `Canari Test Beta : Canari Test Beta : <text>` and the
expanded view stacked the name twice; untitled, the header reads `Canari - maintenant` and the name
appears once, above its line. **What the group shape costs**: the header circle is the app's bird,
not the person's face - the face moves down beside their line, as in a group, because a group
layout draws the conversation's icon, which a DM without a shortcut does not have. A reaction keeps the old shape on purpose: a reaction line is a sentence about its actor. A salon
took the group shape on 2026-11-01, titled with the salon, every line with its own speaker (see the
WP-MENTION-NAME section) - and still no conversation shortcut. Stacking, reply, "Marquer comme lu" and the supersede are untouched -
`repostReplyPending` copies the title and the group flag from what is in the shade.

**One identity, not a bird above a face (user, 2026-10-05).** The group shape above left the header
circle as the app's bird and put the sender's face beside the line: two round pictures stacked. A
group-shaped post (a group, or a DM naming each author; never a reaction, and never a salon, whose
group shape since 2026-11-01 takes no shortcut - see [sharing](sharing.md)) now publishes
a long-lived conversation shortcut (`publishConversationShortcut`, id `chat_<groupId>`) and sets
`setShortcutId`, so the platform draws the avatar as the conversation circle with the app's small icon
as its corner badge; the plain `setLargeIcon` stays only for the shortcut-less shapes. **COMPILED
NOTHING AND SEEN NOWHERE**: the Gradle project needs the Tauri-generated settings, and no Canari
notification could be raised on the Mi 9T without a push - owed a look on that phone.

**The shortcut put the name back twice on a DM, and a DM drawn as a conversation is one-to-one again
(owner, Android 16, `1.6.10`, 2026-11-11).** The expanded DM read the sender in the header, beside the
avatar, and again above the message line. The cause is in SystemUI, not in this code: from API 30 a
`MessagingStyle` post with a long-lived shortcut is drawn by `ConversationLayout`, and
`ConversationNotificationProcessor.processNotification` first OVERWRITES the style's
`conversationTitle` with the shortcut's label - the other person, for a DM. Leaving the title unset
(the 2026-10-01 decision) therefore stopped mattering the day the DM gained its shortcut (2026-10-05),
and the group shape then names every line under that header. The one-to-one shape is what removes the
repeat: `PeopleHelper.maybeHideFirstSenderName` hides the first group's sender when it equals the
header, while our own inline reply ("Vous") and any later change of speaker stay named - which is the
symmetry the 2026-10-01 decision wanted. **One pure function decides it**, `push/ConversationShape.kt`
(pinned by `ConversationShapeTest`): a group keeps its title and the group shape; a DM with a
published shortcut on API 30+ takes the untitled one-to-one shape; a DM with no shortcut, or below
API 30, keeps the untitled group shape of 2026-10-01 (no shortcut label on top there); a reaction
keeps the old shape (every salon banner, blind or not, is a message and takes the group shape). A
conversation the user demoted ("pas une conversation") is drawn by the legacy layout in the one-to-one
shape: the name is the title once and the other person's lines carry none - the lopsided reading of
2026-10-01, taken knowingly for that opt-out. **MIUI (the Mi 9T) may not draw `ConversationLayout` at
all** - it is an Android 11 skin with its own shade: if it draws the legacy layout, a DM shows that
same lopsided shape. The Mi 9T reading decides this before any stable.

**GROUP OR DM IS THE SOURCE'S FACT, NOT THE NAME'S (review of #3344, M1).** `ConversationShape.isGroup`
takes a `declared` discriminator that WINS when present: the push payload's `isGroup` (a third of
production groups carry no name, `push-payload.ts`), the WebView's conversation type on the socket
trigger (`notificationIsGroup`, carried through `notify_native_message` as a nullable
`java.lang.Boolean`), and `true` for every salon push. Absent (an older server, a row it could not
read, a row with no type, a reaction), the name rule decides as before. Without it, an unnamed
three-person group took the one-to-one shape on API 30+: no face per speaker, and the top speaker's name
hidden under a header naming them as if they were the peer. An UNNAMED group is titled by its other
members' first names on a decrypted push since 2026-11-27, composed on the phone by one Rust call
both platforms make ([chat](modules/chat-new-conversations.md));
when that has no label (an unreadable message, a member the phone never named) it is titled **"Conversation
de groupe" / "Group conversation"** (`notif_unnamed_group`, `notif.group.unnamed`) on both platforms,
never with its first speaker - which is what a DM looks like. The failed-reply re-post
(`repostReplyPending`) now keeps the conversation shortcut (`existing.shortcutId`), so it no longer
drops to the legacy layout. **iOS had no
such repeat**: a decrypted DM is titled with the sender, carries no subtitle, and its body is the
message (`applyMessageContent`, `NotificationService.swift`; `canari_push.mm` passes no subtitle for
a DM). **The line standing in for an UNREADABLE message repeated it on both platforms**, "Nouveau
message de X" under the title X, and now reads **"Nouveau message" / "New message"** on a DM (lead,
same day, the owner's "the name once"). A group keeps "Nouveau message de X": its title is the group,
so the sentence is what says who wrote. With no sender name the "message chiffré" line is unchanged.
One rule, three copies of its one predicate (the declared `isGroup`, else `groupName` non-empty and not
the sender's name): `push/FallbackLine.kt` + `ConversationShape.isGroup` (Android, pinned by
`FallbackLineTest`), `NotificationService.fallbackText` / `titledByGroup` (NSE) and
`CanariBuildFallbackText` / `CanariTitledByGroup` (`canari_push.mm`), with `notif_new_message` and
`notif.message.new` in fr and en; `messageNotificationShape.test.ts` pins the iOS half in the source.
The rig already classifies `^Nouveau message$` as a generic body (`notif-bodies.mjs`). **Owed**: expand
a DM on the Mi 9T and the iPhone 12, reply inline, and read the name once with "Vous" above the reply
(on the Mi 9T this also decides whether MIUI draws the conversation layout at all); one unreadable DM
banner on each, reading "Nouveau message" under the sender; one message in an UNNAMED group on each,
titled "Conversation de groupe" with every speaker named; and one failed inline reply on the Mi 9T,
whose re-post keeps the avatar header.

**The group key is still ONE constant**, `setGroup(GROUP_KEY_MESSAGES)` at three call sites of `CanariFirebaseMessagingService.kt` with one summary, where Messenger keys per THREAD (`GROUP:<threadId>`) - open, P3 ([backlog](../backlog.md)); measure on the Mi 9T after any change, since nothing in CI sees which section of the shade a notification lands in.

**What the shade's two actions cover (audited 2026-10-05).** Reply and "Marquer comme lu" exist on
Android and iOS for a one-to-one and a group (the MLS outbox and `read_watermark`, one function each,
app killed included). **A community salon (`channel_<id>`) carries NEITHER action on either platform,
by design** (server-authoritative send, not the MLS outbox) - acknowledging or answering a salon from
the shade is a feature, not a repair ([backlog](../backlog.md)). The web has no service worker, so no
web push actions exist.

### How a reaction notifies its author - the one account

**Decision of 2026-12-27 (owner, after a user's feedback: a message and its reaction reached the shade as two
notifications): "Toujours dans la conversation".** On Android a reaction is a SILENT LINE of its conversation's
MessagingStyle banner - same id, same bundle - never a notification of its own: it updates the banner without a
sound (`setOnlyAlertOnce`), or creates it silently when none stands, keeps the banner's channel (a mention stays a
mention), and is covered by any read of the conversation like the rest of the banner (`ReactionBanner`,
`ReadElsewhereMarks.Line.reaction`). It never makes an UNREAD conversation: a banner of reactions only is not in
the messages bundle and the launcher badge does not count it. **This retires the reaction channel of 2026-09-17**
(`canari_reactions_v3`, which let a reader silence reactions apart from messages; WhatsApp and Messenger do the
same): the owner traded that switch for the grouping, and the channel is deleted at the next start
(`SUPERSEDED_CHANNELS`). A reader who wants no reaction alert mutes the category in the app (`reactions`), which
the server still honours. Charter: principle 3 (your attention is not for sale) is served, one conversation makes one
thing to look at; principle 2 holds, the reaction itself stays in the conversation. iOS needed nothing: its push
already files a reaction under the conversation's `threadIdentifier` and stable id (`canari_push.mm`), the same
notification as the messages. Open: the push carries no text of the reacted message (it never does, by design),
so the line says "a réagi X à ton message", not a snippet.

**This is the ONE statement of the current truth** (read on the Mi 9T on 2026-12-11, 1:1 and group, 3 runs
per state: [the reading](../device-verification.md)); every
other page links here. A reaction reaches its author by TWO independent triggers, deduplicated by
identity (below), and the author sees a SYSTEM NOTIFICATION or nothing - never an in-app line:

| Author's app | 1:1 and group (same rule) | Which trigger |
|---|---|---|
| Background, process alive | a silent line of the conversation's own notification (Android), title = the reactor, body "a réagi X à ton message" | the push (`type=social`, `reaction=true`) |
| Killed (swiped away, evicted, OS-killed; FCM revives the process) | the same notification | the push |
| Force-stopped (`am force-stop`, "Force stop" in Settings) | **nothing until the app is next opened** | none: Android delivers no FCM to a force-stopped app. An OS rule, not a Canari defect |
| Foreground, ANOTHER screen (feed, another conversation) | notification | the frame trigger (the push is suppressed by `MainActivity.isInForeground`) |
| Foreground, THAT conversation open | **nothing, by design** | the bubble on screen carries the reaction; both triggers stand down |
| Reactor OFFLINE when reacting | the reaction is durable and so is the push (1.12.6: an owed `reaction-notice` write, kept for the reconnect) | [offline](../offline.md) row 6 (`reactionNoticeOwed.ts`) |

A reaction by the author on their own message notifies nobody (the server drops it, MUT-13). A removal
notifies nobody (a second tap on the same emoji toggles it off). On the web and desktop there is no
push: only the frame trigger exists there.

**The server half.** The reacting client sends the MLS control frame (silent) AND, when the target's
author is not itself, `POST /api/mls/notify-reaction` (`notifyReaction`,
`frontend/src/lib/utils/chat/reactionNotify.ts`, from `addReaction` in `utils/chat/messaging.ts`; a salon
goes through `notifyReactionAuthor` in `useChannelWorkspaces.svelte.ts`). `notifyReaction` in
`apps/chat-delivery-service/src/controllers/messaging.controller.ts` checks that the caller is a member
(`assertCallerReactsIn`), drops an actor-is-author call, refuses a private conversation whose notification
level is not `all` (a reaction is never a mention; a salon's level is not applied), and calls
`sendPushToUser` with `type=social`, `reaction=true`, `groupId`, `messageId`, `emoji`, `senderId` (the
actor), `deepLink` and the French legacy body. The push is content-free as to the message: an id, an
emoji and the actor, never its text ([content-free-push](../protocols/content-free-push.md)). With
`push_mode=wake` a `type=wake` message precedes it. Category `reactions` (`push-category.ts`).

**The client half.** Android: `CanariFirebaseMessagingService.onMessageReceived` posts on
the conversation's own banner (the ONE notification id of the conversation, no id or key of its own) unless
`ForegroundGuard.actsInForeground` holds, which logs `[PUSH_SHOW] outcome=suppressed-foreground-guard`.
iOS: the NSE and `willPresent`, collapse id `reactionCollapseId`. Every client: `notifyInboundReaction`
(`useMessaging`) asks the pure decision in `utils/chat/reactionNotification.ts`, which draws it when
the conversation is off screen and the frame is LIVE (the app's foreground state is not a term).

**Measured on Android only.** The iPhone was last read on `1.7.0-alpha.10` ([2026-11-18](../device-verification.md)); the code path is the same server push plus `reactionCollapseId`.

**Decided 2026-11-14 vs shipped.** The privacy order said "DM reactions travel as an MLS frame, never as
a plaintext push side channel" ([decisions](../decisions/owner-decisions-of-2026-11-14.md)); what ships
is the frame PLUS the content-free-of-text push above. Nothing in that push is the message text.

**Reaction notifications are at parity across the two platforms, and this is the list - do not
re-derive it.** Both take the MESSAGE path rather than the social one, both use the stable
per-conversation id and thread so a reaction replaces itself instead of stacking, both suppress
themselves in the foreground, both drop reply and mark-as-read (neither means anything against a
reaction), and both compose the sentence in the app's own Français/English rather than the OS one.
`pushContextFields.test.ts` pins the `locale` field across the Rust writer and all three native
readers. The push carries an id, an emoji and who reacted - never the message text, since the
recipient is its author and already holds it.

**The foreground guard once covered every screen (measured 2026-11-17, fixed for `1.7.1`).** The guard
says the bubble on screen already carries the reaction, which is true only while THAT conversation is
open, yet `MainActivity.isInForeground` (and iOS `willPresent`) is true on the feed and in any other
conversation too, and a reaction had no second trigger: a reaction that landed while the app was open
anywhere notified nobody. The frame trigger below is that second trigger; the guard is unchanged. In the
background the reaction is added to the conversation's banner as a SILENT line (see the decision below).

#### The frame trigger of a reaction (2026-11-17)

**Matches the owner's rule of 2026-12-12 (checked against the code, [decision](../decisions/2026-12-12/the-owner-answers-of-2026-12-12.md)):** a LIVE reaction to my message raises a banner when I am elsewhere in the app, and nothing when I am already looking at that conversation, where the reaction shows under the message (Messenger's behaviour). `reactionTriggerRefusal` refuses on `arrivalSeen` (the conversation open, or its row in a list on screen, the message path's own predicate), and the foreground drops of the push (`MainActivity.isInForeground`, iOS `willPresent`) are covered by the frame trigger. One nuance, the same rule as a message: a conversation whose row is visible in a list on screen also counts as seen. A catch-up never announces.

A reaction now has the second trigger a message has. Every applied reaction frame - the MLS path
(`setupMessageHandler` -> `applyReactionFrame`, which returns what it changed and whose message it
landed on) and the live salon path (`channelEventHandler`, `channel.message.created`) - is handed to
`useMessaging.notifyInboundReaction`, and the decision is
[reactionNotification.ts](../../../frontend/src/lib/utils/chat/reactionNotification.ts), pure, with
its whole matrix asserted beside it:

| term | refused when |
| --- | --- |
| the frame (`inboundReactionVerdict`) | my own reaction, or a reaction to somebody else's message (said nowhere: the ordinary frame); a removal, a replay or older state, or a frame that is not LIVE (said: it is a reaction to me). The author is the row held (window, then store), else the one the frame STATES (`ReactionMsg.target_author_id`, the reactor's own claim - the one `notify-reaction` already rests on). News whose author is still unknown is `unresolved` (WARNED each time) when the store FAILED to answer, `unattributed` (said ONCE per session) when the frame comes from a reactor predating `target_author_id` |
| live (`isLiveDelivery`) | not `channel === 'live'`, or `aheadOfMailbox`, or an `addressed` history answer - a catch-up on resume may carry a reaction already announced and dismissed. A page of salon history raises nothing, except the ONE row that arrived live before its seed (below) |
| the screen (`reactionTriggerRefusal`) | a MESSAGE landing in that conversation would be seen where it lands (`canSeeArrival`, the message path's own predicate, passed as `arrivalSeen`): **a reaction never announces louder than a message would in the same place** ([below](#an-app-that-is-not-active-is-not-read-2026-11-23)); on a phone, a frame with no `at` (it could not be made one with its push, so the push draws it); the `reactions` category is off; a private conversation's level is not `all` (a reaction is never a mention). **The app's foreground state is NOT a term** |

**A live salon reaction that arrives BEFORE its seed is still decided live (2026-11-18).** The first
frame of a reactor's new seed session (the distribution epoch moved: a member added or removed) often
lands before the seed that opens it. The live open then fails as repairable, the seed lands in the
same drain, and the repair re-reads the salon as history, which raises nothing - so neither trigger
drew it (Mi 9T, `1.7.0-alpha.10`). The fact "this row arrived live" is now carried, never guessed:
`channelEventHandler` parks the row's decision under its server id when `reportUnreadableChannelMessage`
answers REPAIRABLE (a missing seed, classified from the error's type) and the row is `silent` (the
only thing the server knows about a body, and a line is never silent), in
[owedLiveFrames.ts](../../../frontend/src/lib/utils/chat/owedLiveFrames.ts). Whichever history reader
opens THAT row first (`useConversations`' page load or search) takes the decision - only that id,
only once - and hands it the reaction it read and what applying it changed; the decision raises it
through the same `raiseLiveChannelReaction` as an opened live frame, `live: true`. Every other row of
a page finds nothing parked, so history still raises nothing. Emptied at sign-out with the seed layer
(`setGraineRuntime(null)`), and a handler still awaiting its open when the session ends does not park
(a session generation captured before the await). **No age term, deliberately:** the decision fires
when the row first opens, so a seed a peer answers hours later announces the reaction hours late -
once, since the push was dropped in front; principle 2 (the essential is never lost) over a
notification that reads as old. Tests: `channelEventHandler.reaction.test.ts`,
`useConversations.owedLiveReaction.svelte.test.ts`.

**A reaction's alert goes with its conversation - also when THIS device's reader opens it (2026-11-21).**
The native cancel had two triggers: a push (a silent self frame) and an own read learned over the
socket from ANOTHER device. The server never reports a read back to the device that took it, and the
activity does not resume when the app was already open, so an alert the frame trigger raised for a
conversation the reader then opened in the same session stood on screen. The receipt effect in
`MainChatPage` now hands the reading to the native side once per reading AND per advance of its mark
(`openedConversationDismissal.ts`: a first run can see a stale mark, which the native side keeps as
UNREAD, and only a later hand-over removes it; a hand-over the native side refused is not spent and
the next run retries it; then `recordNativeReadElsewhere(..., 'read_here', ...)` ->
`readElsewhereFromWebSocket`): the same decision as a read elsewhere, so the message banner and the
reaction go unless a message line newer than the read is unread. It runs BEFORE the effect's
`target <= held` return - a reaction moves no mark - and not for an idle window; leaving the
conversation, the app going away or an idle window re-arms it, so coming back dismisses what was
raised meanwhile. **iOS, desktop and web too:** the page remembers the reaction notifications it
raised through the plugin or the browser, per conversation, and `dismissConversationReactions`
removes them by id (`removeActive`) or closes them (a browser one also closes itself after 8 s); a
push-drawn one was never held by the page and is not reached. In split-screen the activity does not
resume either, and this reading hand-over is what clears them there.
Tests: `openedConversationDismissal.test.ts`, `nativeNotification.test.ts`,
`useNotifications.dismissReactions.svelte.test.ts`.

**A salon's level is not applied**, on either path: the server cannot read it for a reaction
(`sendPushToUser` reads a level only for a group uuid), and one rule written in only one builder is
decided by the route ([durable-rules](../durable-rules.md)).

**Deduplicated by identity, never by a flag read at two moments (review of #3792, round 2).** The
first design made the two triggers disjoint on a foreground flag: the page deferred while the app
was not active, the push drew only then. But the page decides when the frame lands and the push gate
when the push lands - a page that deferred while iOS was inactive (Control Center) or Android just
paused, then a push landing after the user came back, was dropped as foreground too: nobody
announced it. So the frame trigger ignores the app's state, both may post, and the REACTION's own
identity makes the two posts one:

- **Android**: both stamp the line with the reaction's own instant (`ReactionMsg.at`; the push carries
  it as `at`, forwarded by `notify-reaction`), and post the ONE composition `showReactionNotification`
  (`notif_reaction_body`, `reaction = true`, the banner's own quick actions) on the conversation's ONE
  notification id and ONE lock (`REACTION_POST_LOCK`), so whichever lands second is recognised by `alreadyPosted` or,
  once dismissed, by the alerted ledger. The frame reaches it through `notify_native_message` with
  `reaction = true`.
- **iOS**: the page posts through the plugin, whose request identifier is `"\(notification.id)"`;
  the id is `stableNotifId(reaction:<messageId>:<reactor>)` (`reactionCollapseId`), and the
  server sends the push with `apns-collapse-id` = the same decimal (`reactionCollapseId` in
  `push-payload.ts`, from the `messageId` the reactor posts to `notify-reaction`; none when it names
  no message), so the system files both under one request and replaces one by the other, as a post's
  local twin already does (`CanariPostLocalNotification`). The two copies of the hash are held
  together by one vector asserted in both test suites. **The key is the reacted-to MESSAGE, never the
  conversation** (round 3): the id rides the content-free wake as a header Apple reads, and a call
  ring names the group and the caller in clear, so a hash over `<group>:<reactor>:<at>` could be
  confirmed by trying a few thousand instants. No wake and no ring names the message
  ([content-free-push](../protocols/content-free-push.md)). **One slot per reactor and message, no
  instant (2026-11-18):** with `<at>` in the key a reactor who changed one emoji for another left TWO
  entries in Notification Center (iPhone 12, `1.7.0-alpha.11`, locked and killed), where Android
  replaces the line; now the newer reaction replaces the older, as Android's does. The page's post is
  still throttled per reaction (`<slot>:<at>`), so a quick second emoji replaces the first rather than
  being swallowed by the 800 ms window (`useNotifications.reactionSlot.svelte.test.ts`). The web tag
  and the desktop id follow the same slot, so there too a reactor's second reaction replaces the first
  (a same-tag replacement in a browser does not alert again: no `renotify`). **The slot holds the
  LAST arrival, not the newest reaction:** a push of an older reaction delayed by APNs past the page's
  post of a newer one fills the slot with the older emoji - still a reaction that stands (several emoji
  per reactor may), stale rather than false; ordering pushes is not in APNs' gift. `willPresent`'s
  `List` answer now covers both a twin and the reactor's older reaction (`CanariPresentForegroundPush`
  says so). **Skew, both ways:** a `1.7.0` iPhone (page id with `<at>`) under a `1.7.1` server (push id
  without it), or a `1.7.1` iPhone under a `1.7.0` server (dev between a tester build and the server
  deploy), can show two entries for ONE reaction in the narrow windows where both triggers draw
  (Control Center, a push landing just as the app comes back); both end once app and server match.
- **iOS, while ACTIVE**: `willPresent` never answers a push with `None` blind - should iOS have
  replaced the page's delivered request by the push, that would erase the record. It reads the
  delivered notifications (`CanariPresentForegroundPush`, completed on the main queue) for EVERY
  active push, by identifier and never by data (a wake whose fetch failed or answered `gone` keeps
  `type=wake` yet carries the reaction's collapse id): the same identifier delivered -> `List`, none
  -> `None`. Worst case a double, never a loss.
- A frame with no `at` (a reactor predating it, whose push carries none either) cannot be made one with
  its push: on a phone it is left to the push, as before #3792. `notify-reaction` forwards `at` only
  as a positive integer at most a day ahead of the server (`REACTION_AT_MAX_AHEAD_MS`).

**Desktop and the browser** post the plain one too, with the same per-reaction id/tag; they have no
push, so the frame is their only trigger and a hidden tab or an idle window is told.

**What only a phone can say** (the background reading,
[readings](../device-verification.md); the iOS
identity reading, read PASS on `1.7.0-alpha.10` ([readings](../device-verification.md)). That iOS replaces a delivered LOCAL notification by a remote one with the same
`apns-collapse-id` (and the reverse) is what a post's twin already relies on, and is proven by no
test here: a reaction under Control Center shows ONE entry (a second sound on the replacement is
acceptable), and a reaction while ACTIVE on another screen keeps an entry (the `List` answer).

#### An app that is not active is not read (2026-11-23)

Two losses read on the iPhone 12 (`1.8.0-alpha.1`, iOS 27), both a reader judged "looking" who was not.

**A message in the seconds after the home gesture was announced zero times.** Dev logs, one device,
one sitting: the gateway routed a frame to the iPhone and the page ACKed it within 300 ms, then the
page's own `disconnect` arrived 8 s later. The page was running and held its socket, so the server
(correctly) owed no push: `scheduleDeferredPush` fires only for a row still unACKed after 10 s, and
no `[PUSH_DEFERRED]` line exists for the whole sitting. The page then judged the reader on screen and
raised nothing. Both of its signals are keyed on `didEnterBackground` - `__canariForeground`
(`CanariPublishForeground`) and the WebView's `visibilitychange`, which is what pauses the socket - and
the home gesture first makes the app INACTIVE (`willResignActive`): the app switcher, a slow swipe,
Notification Center or Control Center leave it there for seconds before the background edge, or for
good. So of the three candidates, the server's presence was right (the socket WAS live and read), and
the client's suppression was the defect.

**The fix is a second fact, written by the thing whose state it is.** The shell publishes the ACTIVE
pair as its own global and event - `window.__canariActive` / `canari:active` (`CanariPublishActive`,
from `willResignActive` first thing, `didBecomeActive`, and every page load), from `g_isInForeground`.
`canari:foreground` stays the background/foreground pair: the resume work keys on it and a Face ID
sheet must not re-run it (`appForeground.contract.test.ts` holds both). The page asks
`isAppInFront()` = foreground AND active (`appForeground.ts`) wherever it decides that a reader saw an
arrival or is reading a conversation (`arrivalRuntime.ts`), and the receipt effect follows the active
fact as state (`MainChatPage`), so returning to active marks what landed - no timer anywhere. Android
writes no such flag: its `onPause` already ends the foreground.

**Exactly once, by construction.** While inactive with the socket live, the page decrypts, ACKs and
announces (`notifyInbound`, through the announced-messages ledger,
[ios-notification-ownership](ios-notification-ownership.md)); the ACK means no push. If the page is
frozen instead, nothing ACKs and the deferred push carries it to the extension. The ledger keeps the
two from doubling when both happen.

**A reaction is never louder than a message in the same place (coordinator decision, 2026-11-23,
reversible; [principle 3](../../principes.md), "your attention is not for sale").** The sitting also
read "a reaction in a conversation left with Back raised nothing". `goBackToMenu` clears the selection
and a phone then shows the list, where `canSeeArrival` is true: a MESSAGE landing there gets the tone
and its row lights up, no OS notification. A first version of this change made the reaction trigger
ask `isReadingConversationNow` instead - which also made a wide layout (desktop, web, an iPad) raise
an OS notification for a reaction in conversation B while the reader reads A, where a message in B
gets only a tone. Refused at review: a reaction is the lesser news, so it may not be louder. The
trigger asks exactly the message path's predicate (`canSeeArrival`, `ReactionTriggerFacts.arrivalSeen`),
shared and never re-derived: where a message would raise a banner, so does the reaction (a salon left
with Back on `/communities`, another route, an app not in front); where a message gets a tone or
nothing (the chat list on screen, that conversation open), the reaction raises no notification. So the
Back-to-list case on `/chat` is the RULE, not a defect; the inactive-app half of it is fixed above.

**A late banner for a message already read (reviews of #3985).** The decision and the post are apart
by the sender-name resolution, two mirror flushes, and in the poster the permission read and the
announcement claim (two IPC calls). If the app comes back in front in between (`didBecomeActive`),
the receipt effect hands over `read_here` - which retires the conversation's banners - and a banner
posted after it stays up for a read message; if the reader moves to another conversation in between,
the snapshot selection (`ctx.selectedContact`) answers for the old screen, in both directions (a lost
post, a stale banner). So the caller hands the poster a LIVE re-ask
(`() => !canSeeArrivalNow(key, ctx.selectedNow())`), and every builder (`useNotifications`,
`readerNowSees`) runs it as the LAST SYNCHRONOUS STEP before the call that posts - after the
permission read and the claim, with no await between it and the post. A stand-down after the claim
leaves the claim standing, deliberately: the reader saw the message land, so the screen announced it.
One debug line says so. No clock: the same predicate, asked on the facts of the post's instant.

**The decision itself reads the live selection too (final review of #3985).** `addMessageToChat` and
`batchAddMessages` read the store (`getMessagesByIds`, the pending mutations) BEFORE they decide, and
the context they were handed is a snapshot from their entry. So `canSeeArrival` (whose consumers are
all inbound: the message notification, the reaction trigger, the tone) and the read-on-arrival verdict
of both paths (`isReadingConversationNow`) ask `ctx.selectedNow()`, never `ctx.selectedContact`. A
reader who moved from A to C during that read was otherwise judged "on A": a tone instead of a
notification, the message read on arrival - announced zero times and marked read unseen. The outbound
reads of `selectedContact` (send, retry, reaction, edit, delete, pin) are the reader's own gesture on
the screen they started it from and stay as they are.

**And it is ONE verdict, taken after the row's writes (review of #3985).** The single-message path
(`addMessageToChatOnce`) took the read on arrival before writing the row (`saveMessageWithOutboxEntry`
or `writeOrKeep`, then `settlePendingFor`), while the tone and `notifyInbound` asked `canSeeArrival`
again after those awaits. A reader who left A during the write (the home gesture, Back out of a salon)
got the message counted read on arrival - no unread, and for a salon the read signal that retires the
banners on their other devices - AND a banner on this device. Now the message is rendered first with
the count it found, and `arrivalVerdictNow` (`arrivalRuntime.ts`: `reading` and `seen`, both on
`ctx.selectedNow()` and the app-in-front fact, asked in one synchronous step) is taken once, after the
last await, and handed to all four effects: the unread count, the read signal, the tone and the
notification decision (`notifyInbound`'s `arrivalSeen`, never re-asked inside, the salon-level
re-entry included). The batch path already had no await between its verdict and its notify; it takes
the same verdict object. The poster's last-step re-ask (`stillOwed` / `readerNowSees`) stays: it
guards the post's own awaits, and can only stand a post down. No timer.

Tests: `appForeground.test.ts`, `appForeground.contract.test.ts`, `arrivalRuntime.ios.test.ts`,
`useMessaging.reactionNotification.svelte.test.ts`, `reactionNotification.test.ts`,
`useMessaging.latePost.svelte.test.ts` (the write held open while the reader leaves, and its control), `useNotifications.iosAnnounced.svelte.test.ts`. Owed on the iPhone:
[the alpha.2 reading](../device-verification.md).

#### Background MLS decrypt ladder

Both Android and the iOS NSE run the same ladder when an encrypted MLS message push arrives:

1. Try a direct decrypt (`tryDecrypt` / `decryptProto`). **A refusal at an epoch this device already holds stops here** (reason `mls-refused-for-good`, Kotlin `PushDecrypt.RefusedForGood`, since 2026-10-04): `background.rs` `refused_by_mls` splits MLS refusals by `DecryptErrorKind`, and a spent generation, a same-epoch refusal, a past epoch, our own frame or an eviction cannot be read by any later epoch. So no catch-up and no worker - each used to cost `fetchCommitsFromBackend` and an enqueue per message to learn `no commit to catch up`. A visible push still gets the generic banner, **and since NOTIF-10 (b) that banner is paired with the real one** (`push/GenericBannerLedger.kt`, tested by `GenericBannerLedgerTest`): the refusal means another engine (the WebView, alive but backgrounded) holds the message and posts the real line through `notifyMessageFromWebSocket`. Generic first: its MessagingStyle instant is remembered and the real post REPLACES it (`supersedes`, the channel path's mechanism). Real first (the order measured on the Mi 9T, 2026-10-06, 56 ms apart): a credit, kept only while a push for that group is in flight, makes the refused push post nothing. No clock; a real post with no push behind it leaves no credit. **ONE REAL POST CAN STAND FOR N MESSAGES** (2026-10-06, Mi 9T: a 600 s radio cut ended in ONE banner, `messages=5`, against three refused pushes - the first was covered, the second left a generic line, the third was suppressed): a catch-up flush raises a single banner for the last of N, so `covers` (N, 1 for a live frame) crosses the bridge (`useMessaging` flush -> `nativeNotification.ts` -> `notify_native_message` -> `notifyMessageFromWebSocket`) and `realPosted(groupId, covers)` answers up to N pushes: it replaces up to N generic lines (`supersedes` plus `alsoSupersedes`) and credits the rest, still capped by the pushes in flight. (The in-app iOS path, `canari_push.mm`, does not read the reason yet.)
2. If that fails, ask where the group stands: `groupLocality` / `GroupLocality` returns `LOCAL`, `ABSENT` or `UNKNOWN`.
3. `UNKNOWN` - the state could not be reached at all (lock not acquired, `mls.bin` unreadable, device key missing, JNI absent). **Neither recovery runs**, because neither is an answer to it. The push falls through to the fallback below.
4. `LOCAL` (epoch ≥ 0) - run in-memory commit catch-up (`tryDecryptWithCommitCatchup` / `decryptWithCommitCatchup`) immediately. On Android its answer is never a bare "nothing" for two cases that are not refusals (2026-11-25): **a server the commit fetch could not reach** is `PushDecrypt.Unreachable` (classified at the throw, `push/ServerFetch.kt`; the ciphertext fetch of step 1 answers it too), **an MLS state lock held elsewhere** is `PushDecrypt.StateBusy`, and **a foreground that took over** while it waited is `PushDecrypt.Yielded` - it used to be `null`, read as `Refused`, which enqueued a worker and posted the accusing fallback while the app was in front.
5. `ABSENT` - **nothing is waited for**, and the push falls through to the fallback below. On Android a frame whose Welcome is QUEUED on the push lane never reaches this step: it is queued again behind that Welcome (`WELCOMES_ON_LANE`, [channel-encryption §20](../protocols/channel-encryption.md#how-it-is-built)). What this step was until 2026-09-28 - three decrypts 1.8 s apart on both platforms, betting that another engine joined the group meanwhile - was a clock nobody had seen win, and on Android it sat in front of the very Welcome it waited for (NOTIF-21). Deleted on both at the user's word (*"Supprime ce délai"*).
6. If everything fails, a visible push shows the generic fallback line (a silent one returns quietly), and what Android does besides depends on WHY:
   - **refused** (`PushDecrypt.Refused`): `MlsBackgroundWorker` is enqueued, and **it does not retry the frame** - it sweeps the pending DB (`background.rs` `cleanup_pending_db`) and never fetches, decrypts or re-posts. The generic line stays until the app's drain reads the message. The log line says so (`MLS refused the frame -> MlsBackgroundWorker enqueued to sweep the pending DB ...`); it used to read `Decryption failed -> MlsBackgroundWorker enqueued`, promising a retry that does not exist.
   - **the server could not be reached** (`PushDecrypt.Unreachable`): no `MlsBackgroundWorker`; the frame is HELD and replayed once a network is back, and the real line replaces the generic one - [below](#a-push-the-network-refused-is-held-and-replayed-2026-11-25).

   The iOS NSE cannot enqueue work from the extension, so it shows the fallback directly.

   **A first-seen group while the app is suspended gets the generic line, and that is the decided text** (2026-12-13, [NOTIF-2](../cross-client-campaign.md)): a group's name is sealed in its MLS state, which the NSE does not hold for a group it has never joined, so no name can be known at that point; opening the app joins the group and the real line replaces the generic one.

**Every answer of this ladder may carry `ownDeviceAdded`** - the keys of the "a new device was added to your account" alerts the commits it merged in memory produced. Both platforms claim them in a shared marker ledger and raise one local notification for the keys they claimed (`announceOwnDevicesAdded` in Kotlin and in the NSE); see [mls-protocol](../protocols/mls-protocol.md#new-device-notices-decided-by-the-user-2026-10-22-refined-the-same-day).

This order matters because a silent commit push advances the epoch but cannot persist state while the app is closed; the next message push therefore looks like an epoch gap on a group that is already joined. Running catch-up first for local groups avoids the old ~9.6 s retry loop.

**That epoch gap is read from the frame, never learnt from MLS** (2026-11-05). `decrypt_loaded` compares the frame's cleartext epoch with the stored one before any decrypt (`MlsManager::frame_epoch_ahead`, the ONE copy of that question - the foreground's `recevoir_message_bytes` asks it too, and since it does an evicted group's frame is no longer queued there as a `[GAP]` awaiting a resync that cannot come) and answers `mls-refused` with `kind: EpochAhead` at info - the Kotlin decoder says it at debug and the ladder runs the catch-up as before. It used to hand the frame to MLS: an ERROR `process_incoming_message Err(... epoch gap ...)` plus a WARN claiming a "resync" this path never runs, 13 times in one Mi 9T reading of `1.6.5-alpha.1` while every banner still drew its text. A frame of a group this device was removed from stays with MLS (`Evicted`, refused for good), and a gap still standing AFTER the catch-up applied its commits keeps its ERROR - that one is a defect.

##### The Android half of it is ONE FUNCTION, COMPILED TWICE (2026-09-22)

Steps 2-5 above are `PushRecoveryLadder.run` in
`gen/android/app/src/main/java/fr/emse/canari/push/PushRecoveryLadder.kt`, and that package is a
source directory of TWO Gradle projects: the app module, and the standalone JVM project in
`frontend/src-tauri/android-tests`. `PushDecryptLadderTest` therefore drives the code the service
runs.

**IT USED TO DRIVE A COPY, AND A COPY CANNOT FAIL.** The suite held a private `runLadder` that
restated the branching, because the real methods are private and JNI-bound; its green tick said only
that the mirror still agreed with itself, which is the one thing a regression test is not for.
Changing the race's retry count in the service source failed two cases - measured 2026-09-22, and
that is the assertion this shape exists to make (the race itself is gone since 2026-09-28).

The ladder is generic over the outcome type and knows one thing about it, `isRefused`; the JNI
decrypt, the commit catch-up, the locality query and the logger all
arrive as lambdas. So the file needs no Android at all - **and an Android import added to that
package breaks `:compileKotlin` in the JVM project, by design**: the refusal is immediate and names
the file, where a silent exclusion would leave the ladder untested again under a green tick.

The two constants live there too, so `3 x 1.8 s` has one definition rather than one per reader.

**`UNKNOWN` is step 3 and not a value of "is it local" because the two were the same value until WP-PUSHHERD-1.** Every failure to reach the state answered "not local", so a message in a months-old DM went down the Welcome-race branch, whose retries re-entered the very lock that had just timed out. Twenty such verdicts came from ten epoch queries in one measured run. See [cross-client-testing](../cross-client-testing.md).

##### A push the network refused is held, and replayed (2026-11-25)

**What happened.** An Android reading of 2026-11-25: a DM peer committed while the phone was in the
background, so every later push of that DM was one epoch ahead of the stored state. The ladder ran
the catch-up, whose `fetchCommitsFromBackend` hit `UnknownHostException` (the phone's native resolver
failed for minutes at a time) and returned `null` - the same `null` as an HTTP refusal - so the
outcome stayed `Refused`. Each push enqueued `MlsBackgroundWorker`, logged `Decryption failed`, and
posted "Nouveau message". Nothing ever upgraded those lines: the worker sweeps the DB, and the app's
drain read every message hours later, when it was opened. The frames were readable the whole time.

**The mechanism.**

- **Classified at the throw.** Both fetches of a background decrypt answer a `ServerFetch`
  (`push/ServerFetch.kt`): `Got`, `Answered(httpCode)`, `Unreadable`, or `Unreachable` for any
  `IOException` (DNS, connect, TLS, timeout, a cut body). `fetchProtoFromBackend` (the ciphertext) and
  `fetchCommitsFromBackend` (the catch-up) both turn `Unreachable` into `PushDecrypt.Unreachable`;
  every other failure stays a refusal, as before.
- **A held lock is not a refusal either.** `tryDecrypt`'s tryLock, the catch-up's two
  `withMlsStateLock` sections and `groupLocality` (`GroupLocality.BUSY`, handed to the ladder as its
  `busy` outcome) answer `PushDecrypt.StateBusy` when the MLS state lock stayed held. It used to be
  `Refused`, which a replay read as "drop the frame" and logged at WARN.
- **Held, with its line's identity.** The visible push still posts the generic line - the user is owed
  the fact of a message. `showMessageNotification` returns the MessagingStyle instant it posted the
  line at, and the frame (its data map, unchanged) is written to `noBackupFilesDir/held_push_frames.json`
  with that instant (`HeldFrameWorker.hold`, arithmetic in `push/HeldFrames.kt`). A suppressed post
  (app in front, already read) holds nothing: there is no line to upgrade. The hold asks whether the
  app is in front under the store's lock, which the takeover takes too, so the two cannot interleave.
- **One job per conversation, waiting on an event, blocking no thread.** `HeldFrameWorker` is a
  `CoroutineWorker` enqueued under `HeldFrames.uniqueWorkName(groupId)` with `NetworkType.CONNECTED`.
  Every step of a run - pick the next held frame, replay it, settle it - is ONE task on
  `MLS_PUSH_LANE`, and the job suspends until the lane ran it. WorkManager's shared pool (four threads
  on the Mi 9T, shared with `OutboxRetryWorker` and `MlsBackgroundWorker`) is never parked behind MLS
  work, however many conversations come back with the network, and a cancel frees the job at once.
  `ExistingWorkPolicy.REPLACE`, not `KEEP`: the frame is written before the enqueue, and a `KEEP`
  arriving while a run is past its last read of the store would be dropped and leave the frame to no
  job. No lock: the lane is one thread, so a replaced run's last step settles its frame before its
  successor's first step reads the store. A lane task whose job was cancelled while it waited picks
  nothing. A run STOPS at its first kept replay (`HeldFrames.stopsRun`): the next frame meets the same
  network, lock or app, and one more unreachable fetch costs a full network timeout.
- **Replayed through the push path itself** (`replayHeldFrameOnLane`): the same `tryDecrypt`, the same
  ladder (`recoverRefused`), the same foreground yield, and the same presentation (`presentFrame`) -
  with `supersedes`/`alsoSupersedes` set to the held instants, so the real line REPLACES the generic
  one (`push/SupersededLines.kt`, the mechanism the refused-for-good pairing and the salon seed redraw
  already use), AT ITS PLACE (`SupersededLines.insertionIndex`, asked by the replay alone through
  `keepsPlace`; the two live supersedes append as they did): appended, a replayed message read as
  newer than the lines that arrived after it. Its quick actions then carry the NEWEST line's instants
  (`SupersededLines.actionInstants`), or "Marquer comme lu" would leave the lines below it unread.
  The job's service instance is given the application
  context as its base (`attachedTo`), because the replay reads files, posts and takes wake locks
  through it.
- **What each replay comes to** (`HeldFrames.Replay`): `UPGRADED`; `EMPTY` - it decrypted to NO
  message (a control frame, key material absorbed as on the push), so its generic line is removed
  (`dropLines`, which matches only `LINE_PLACEHOLDER` lines of the held instants, through the same
  silent re-post as the pending reply, `repostBanner`); `UNSHOWN` - it decrypted to a REAL message
  this path cannot draw (`PushDecrypt.NothingToRender` carries `push/UnshownReason.kt`: an unknown
  kind, a sender MLS did not verify, a seed request), so the generic line STAYS, as on the live push;
  `CONSUMED` - refused for good, the app's drain or another engine already read it; `NOT_READABLE` -
  refused, at WARN; `FAILED` - the replay threw, settled and said once at ERROR, so a frame that
  throws every time cannot hold back its conversation's other frames; and three that say nothing
  about the frame and KEEP it: `STILL_UNREACHABLE`, `STATE_BUSY` (both retry the run on
  WorkManager's backoff) and `FOREGROUND`.
- **Ended by durable state, never by a clock.** Before any MLS work the replay asks whether the app
  is in front and whether a generic line of the frame is still in the conversation's notification
  (`GONE` when read, swiped or read elsewhere: debug, nothing posted). `MainActivity.onResume`
  cancels every replay but EMPTIES NOTHING (`takenOverByApp`): an app opened offline drains nothing,
  so its frames are still owed. `onPause` hands every held conversation back to its job (`handBack`),
  as the outbox is handed back - unless the app is in front again by then, asked under the store's
  lock as the hold asks it. A frame the app's drain did read meets an MLS state that has moved
  past it, is refused for good, and ends `CONSUMED` at debug with nothing re-posted.

**No smart reply to a placeholder.** The reply action allowed generated replies unconditionally, so
Android offered chips ("Si", "OK") answering the generic line. Each line now carries
`LINE_PLACEHOLDER`; when the newest line somebody else wrote is one (this account's answers and
pending replies are skipped), `PlaceholderReplies` turns off both
`setAllowGeneratedReplies` and `setAllowSystemGeneratedContextualActions`. "Répondre" and "Marquer
comme lu" stay.

Tests (JVM, `frontend/src-tauri/android-tests`): `ServerFetchTest`, `HeldFramesTest`,
`SupersededLinesTest` (including the insertion place), `PlaceholderRepliesTest` (including own lines
skipped), and the ladder cases in `PushDecryptLadderTest` (an unreachable catch-up, a yielding one and
a locality the lock kept from being read are handed on, never left refused). Owed on the Mi 9T:
the reading.

##### A wake-up push the network refused is held too (2026-12-03)

**What happened.** The owner's 1.8.4 Android log of 2026-12-02 evening, Battery Saver on (20 of the
23 lines after a failure read `powerSave=true`): 22 content-free wake pushes whose fetch failed with
`UnknownHostException` - `[PUSH_WAKE] no response (phase=connecting)`, then `fetch FAILED ...
stage=transport`. 12 were silent and drew nothing; 10 drew "could not be loaded". Unlike a frame
whose decrypt could not reach the server (held above), a wake was only logged: the message appeared
when the user opened the conversation.

**The mechanism - the held-frame one, not a second one.**

- **Classified where it is known, by CAUSE** (reviews of #4398, rounds 3 and 4).
  `WakeAnswer.Outcome.Failed` carries a `WakeAnswer.Cause`, set at the throw and never read back from
  the stage: `SILENCE` - the network said nothing about the row (the transport branch of `classify`,
  a 5xx, 408 or 429); `WINDOW` - our own window closed first (every `WakeAnswer.deadline` phase,
  `deadline-queued` on a pool backlog, a ticket's deadline); `FAULT` - a device fault or a defect
  (`no-push-context`, `no-push-secret`, `uncaught`, `not-scheduled`, `unreadable-body`, via
  `WakeAnswer.fault`); `VERDICT` - an answer about the row (a 4xx, a body that names no frame). Only
  `SILENCE` and `WINDOW` are HELD (`Failed.held`): nothing about the row was learnt. A `FAULT` is
  accused at ERROR and NOT held, live or replayed (a replay that meets one ends `FAILED`, dropped and
  said; its line stays and the row stays queued for the next open): a network coming back changes
  none of it, so holding it would only replay a known failure, and blaming it on the network - or
  letting it stop a pass - would point the reader at the wrong cause. The first cut held only
  "unreachable" failures, so a burst of 200 held wakes on the four-thread pool ended mostly in
  `deadline-queued` and was settled out of the store without ever being fetched.
- **Held in the same store, under ONE key.** `HeldFrames.wake` holds the wake's data map as it arrived
  under `HeldFrames.WAKE_QUEUE` (a wake names no conversation, so every held wake shares one
  `HeldFrameWorker` job), keyed by its `queuedMessageId`, with the identity of the "could not be
  loaded" line it posted (none for a silent wake) and the account it was pushed for. Same file, same
  lock (`HeldStore.LOCK`), same `NetworkType.CONNECTED` job, same takeover and hand-back - and every
  held frame or wake gets its job back at process start too (`resumeAtStart`: an app that died in
  front never handed them back). The store holds at most `WAKE_CAP` wakes, the oldest dropped at ERROR.
- **Replayed by re-arriving, in PASSES, never on the lane's time** (`push/WakeReplayPasses.kt`).
  `rearriveHeldWakes` runs ONE pass per process at a time - a trigger while one runs joins it, so the
  same wake is never fetched side by side. A pass first takes EVERY held wake's `WAKE_ORDER` ticket,
  in hold order, on the trigger's thread (`arriveHeldWake` -> `arriveWake`, which returns the ticket
  as a `WakeTicket`): a push that triggered the pass takes its own ticket after all of them, so a held
  Welcome in ANY place still joins before the salon push sealed on it (round 4 - only the first held
  wake kept its place before). The fetches then run in bounded batches on one waiting thread: the
  first wake alone (a probe), then two at a time (half the pool, which live wakes share). The pass
  STOPS at the first wake that meets a fact about the device (`HeldFrames.stopsRun`: `SILENCE`, a
  held lock, the app in front, a closed window); the wakes after it are left UNTRIED at once
  (`Arrival.leaveUntried` settles their tickets, kept), so no push behind them waits for a fetch that
  will not come.
  - **No unbounded wait, by proof, not by timeout.** The pass thread waits only on a ticket's RELEASE,
    and every ticket is released: its deadline is scheduled at arrival (or it is settled at once when
    that fails), so it is released at most `WAKE_FETCH_DEADLINE_MS` (awake time) after the latest
    arrival ahead of it - all the same pass's tickets, taken together. The release completes the
    pass's future in a `finally`. The frame's DECRYPT, on the MLS lane, is not waited for by the pass:
    it is handed off (`Report.handed`), and `Report.decided()` combines it without blocking a thread
    - the job waits for it cancellably, the pass's line is said when it completes.
  - **A window that closes** (a late batch's tickets reaching their deadline) leaves the rest
    `UNTRIED`, blamed on nothing. If the pass made progress, the next pass starts at once; it
    terminates, since each pass with progress settles at least one wake out of the bounded store and a
    pass with none starts nothing.
  - **An UNTRIED wake does not keep its place before the push behind it - the bounded case, stated
    exactly** (round 5). When a pass stops, its untried tickets are released without a fetch, and a
    push whose ticket is behind them is released next. That push may be sealed on an untried held
    Welcome, which then joins only in a later pass: its frame meets the group unjoined and takes the
    path any frame refused for a missing group takes. This happens ONLY when a pass stops before
    reaching that Welcome, which is one of two cases. (a) The network is silent: no fetch could have
    joined the Welcome before the push anyway. (b) The window closed: the held wakes ahead of the push
    took longer than `WAKE_FETCH_DEADLINE_MS`, two at a time, to fetch. Deferring the push would not
    help in (b): every ticket of the pass reaches its deadline at the same instant, so the untried
    tickets would be released at that instant whatever this code did. It is the contract
    `WakeOrder` already has for a live wake whose fetch outlives its deadline: order within the
    bound, never an unbounded wait. Holding the push past the bound (a second order keyed on held
    Welcomes) was refused: it trades a bounded overtaking for a wait with no bound.
  - **One pass, one line**: `[PUSH_WAKE] replay pass source=... upgraded= replayed= drained= ended=
    failed= kept= untried= stoppedAt=` at `HeldFrames.passLevel` (WARN with the network's state when
    the network stayed silent, INFO when messages reached the user, debug otherwise).
  Triggers: the job, any push reaching the device in the background (before its own ticket), the
  recovery watch below.
- **A replay never re-enters the live dispatcher** (review of #4398, MUST-FIX). A frame is decrypted
  on the lane by `replayWakeFrameOnLane` -> `replayDecryptOnLane`, the same function a held frame's
  replay uses: a refusal for good ends at `CONSUMED` and posts NOTHING (the live push draws the generic
  line and counts on an in-memory pairing a replay's process does not have, and the wake fetch never
  ACKs its row, so a row the page drained without its ACK landing still answers `frame`). A silent
  frame runs as the silent push it is. A frame whose `type` is not the MLS row a wake stands for
  (`WAKE_FRAME_TYPE`) is not run at all - a call ring replayed late must not ring.
- **The same wake is drawn once, and a crash never drops it: the ledger records the DRAW** (rounds 3
  and 4). A push path never persists `mls.bin`, so a held replay, a live copy and a redelivered live
  copy each decrypt the same frame. `wake_draws.json` (`DrawnWakes`, the last 500 ids, under
  `HeldStore.LOCK`) holds each id as `drawing:<process run>` or `drawn`. A visible message copy CLAIMS
  its id before decrypting (`HeldFrameWorker.claimDraw`) and records `drawn` once the message is
  POSTED (`markDrawn`): the replay around `replayDecryptOnLane`, the live path where
  `handleMlsFrame` presents it (`onLiveWakePresented`, found through `HeldFrames.LIVE_WAKE_KEY` on the
  dispatched map - not after `dispatchPush`, since the frame may be re-queued behind its Welcome). A
  recorded draw refuses for good (the replay ends `GONE`: its line is false). A claim of THIS run
  refuses while it stands - the other copy is drawing now - and the replay ends `DRAWING`: kept, its
  line untouched. A claim of ANOTHER run is one a dead process left between claim and post: it is
  RE-TAKEN, so a process killed mid-decrypt costs a replay in the next run, never a refusal that
  withdraws a line nothing proved false (round 3's ledger recorded the intent, and did). A claim whose
  draw did not happen, or threw, is released; a crash after the post and before `drawn` costs a second
  post, never a lost one. A LIVE copy's claim ends in a `finally` (round 5,
  `DrawnWakes.afterLiveFrame`). It is recorded only when `presentFrame` actually POSTED: a message
  yielded to the app in front or read meanwhile does not count. It is carried along when the frame
  is re-queued behind its Welcome. It is given back otherwise: a throw, a frame that stopped before
  the lane at a guard of `dispatchPush` (the app in front, a signed-out device), a message not
  posted. Without this, a claim left behind kept the held copy as `DRAWING` for the rest of the
  process. The live copy takes the held copy out of the store (`supersedeHeldWake`) only
  once it posted, and the replay checks on the lane that it is still held.
- **What it comes to** (`HeldFrames.afterWakeFetch`, then the decrypt): `UPGRADED` (a visible wake's
  message drawn), `REPLAYED` (a silent one's), `DRAINED` (the server answered `gone`), `CONSUMED`,
  `GONE`, `STILL_UNREACHABLE`, `NOT_READABLE`, `FAILED` (a fault), and three kept ones: `FOREGROUND`
  (kept for the hand-back), `UNTRIED` (no line of its own), `DRAWING`. Each wake's own
  line `[PUSH_WAKE] replay <name> queued=... lineWithdrawn=...` is debug unless it accuses something of
  its own (`HeldFrames.wakeLevel`: `NOT_READABLE` WARN, `FAILED` ERROR); the counts are the pass's line.
- **The "could not be loaded" line is withdrawn only when false and standing for nothing else**
  (`HeldFrames.withdrawsWakeLine`): after `UPGRADED`, `DRAINED` or `GONE` (read elsewhere, or drawn
  by its live copy) -
  when the line the shade shows carries the identity of a HELD wake (a random 64-bit id in its extras,
  not its `when`, which two failures in one millisecond shared), and no other held wake drew a line.
  Every post of the line and every withdrawal goes through `WakeLineShade` under `HeldStore.LOCK`, so
  a failure never held cannot post between a replay reading the shade and cancelling it
  (`WakeLineShadeTest` races it on threads, and fails without the lock).
- **The not-loaded notice is an ANNOUNCEMENT of its queue row (2026-12-07, Mi 9T, `1.9.0-alpha.7`).**
  A wake the network refused knew nothing but `queuedMessageId`, drew the notice (id 9995) WITH sound,
  then the app opened and its socket delivered the same message with sound again: one message
  alerted twice. The identity both paths know is the queue row id (the page's `frameId` is the same
  string). `showWakeUnavailableNotification` writes it to a durable set (`canari_alerted_messages`,
  key `wakes`, cap 128) only when it alerted (a silent notice announced nothing). The page hands the
  row id with each announced message (`<at>:<serverAt>:<sender>:<queuedId>`), and
  `AlertedMessage.coveredByNotice` marks the ones a notice announced: a banner whose messages are all
  covered posts the real line SILENTLY (still posted, the text must replace the notice), a catch-up
  still alerts for the earlier messages no notice covered, and the rows are forgotten once posted.
  No timer, nothing lost on a process kill. `AlertedMessageTest` fails without it.
- **The app's read settles the held wake of the same row.** After the notify,
  `HeldFrameWorker.settleWakesRead` settles every held wake whose `frameKey` is among the announced
  row ids, so `handBack` and `takenOverByApp` no longer keep a frame the app has read. Rows the page
  reads without drawing a banner are still settled by the replay's `gone` answer, as before.
  **A held wake's own replay is covered too (Android):** `handleMlsFrame` hands the replayed row's
  queue id to `showMessageNotification(queuedId = ...)`, which puts it in the drawn identity, so
  `coveredByNotice` marks it and the draw is a silent re-draw (`RepostAlert.Mode.SILENT`: no existing
  post to update, so `setSilent`); the row is forgotten after the post. Same durable set, no clock.
  `handleMlsFrame` serves EVERY push, so `queuedId` is set for every drawn frame; that is harmless
  because the wake set only holds rows a notice alerted for. **Assumption: queue row ids are globally
  unique** (the set is device-wide, not keyed by account): checked, `QueuedMessage.id` is
  `@PrimaryGeneratedColumn('uuid')` (`queued-message.entity.ts`), one table for every recipient.
  `androidWakeReplayWiring.test.ts` pins the two wiring edits at source level.
  `AlertedMessageTest` (a replay naming only its drawn row) fails without the drawn row in
  `noticedIds`/the identity. **Not closed on iOS:** the same hole (the NSE's refused fetch alerts, the page's
  claim is keyed conv:sender:at, which the wake does not know) and it is not a symmetric edit: left
  unchanged, the page already sends the field and the Swift ledger ignores it.
- **Ended by durable state, never a clock.** The server's row: `gone` ends it; a frame read without
  its ACK landing is refused for good (`CONSUMED`). A server still unreachable on the validated
  network the job waited for (WorkManager's `CONNECTED` requires a validated network) is NOT retried
  on backoff (`HeldFrames.wakeRunEnd`: only a held lock retries): the next push, the app leaving the
  front or the next process start replays it (`resumeAtStart`, off the main thread). A wake whose
  account is no longer signed in, or held with no account at all (`_heldForUser` missing), answers
  nothing and is dropped with a log (`HeldFrames.belongsTo`).
- **Waiting for the REAL event, not a clock** (rounds 3 and 4). A pass stopped by the network's
  silence (or by a window that closed with nothing answered) starts a watch, once per process: a
  default-network callback that fires a pass when a network passes VALIDATION that the last one had
  not (`NetworkDiagnostics.recovery` - the network current at registration does not count), and a
  run-time receiver for `ACTION_RESTRICT_BACKGROUND_CHANGED` that fires one when Data Saver lets the
  app back on. Both are delivered on the main thread; their work runs on the pass thread
  (`onPassThread`). They die with the process, and a FROZEN process (cached in the background) hears
  them only when it is thawed, late: the job covers what outlives either. Under Data Saver
  (`restrictBackgroundStatus` `ENABLED`), `CONNECTED` is satisfied by the metered network the app is
  barred from - the job would run, fail and wait for nothing - so the job ALSO enqueues a sibling with
  `NetworkType.UNMETERED` (its own unique name, `KEEP`, under the takeover tag): Data Saver does not
  restrict an unmetered network, so that constraint is met exactly when the fetch can work, and
  WorkManager runs it whether this process is frozen, dead or alive. It is cancelled once the store
  holds no wake (`cancelUnmeteredWhenIdle`, called from the pass thread: WorkManager is never called
  from under the store's lock or the wake order's monitor). A callback alone was refused (dead or frozen with the process);
  `UNMETERED` alone was refused (it would never run on mobile data with Data Saver off, where
  `CONNECTED` is the right event).

**Which network refused (Defect B, diagnostics only).** The `[PUSH_WAKE] no response` line and the
background `fetchCommitsFromBackend` failure line now end with
`net(restrictBackground=<disabled|allowed|ENABLED> active=<b> internet=<b> validated=<b>)`
(`push/NetworkDiagnostics.kt`, read by `networkState()`): Data Saver's verdict on this app
(`ConnectivityManager.getRestrictBackgroundStatus`) and the active network's `INTERNET` and
`VALIDATED` capabilities. A validated network with no restriction leaves the resolver; `ENABLED` or no
validated network is the OS withholding the network from a background app. Nothing else changed.
**Settled 2026-12-07 on the Mi 9T** ([reading](../device-verification.md)):
it is the OS. Under Battery Saver the app's uid reads `effective=BATTERY_SAVER|APP_BACKGROUND` even on a
validated Wi-Fi, so the `CONNECTED` job waits; the next push's FCM allowlist window runs it.

Tests (JVM): `HeldFramesTest` (the wake cases: held as it arrived under one job with its account,
redelivery merged, the replay's next step by cause, the takeover while a fetch runs, the wake and
pass levels, no retry without a held lock, the cap, the withdrawal rule, `DRAWING` kept without
stopping), `WakeReplayPassesTest` (on real threads with the real `WakeOrder`: a 200-wake pool backlog
keeps every wake it never fetched, at most a batch in flight; EVERY held wake released before the
triggering push, the untried at once with no deadline needed; a closed window is untried, not
unreachable; a frame handed to the lane never holds the pass; a trigger joins the running pass, said
once), `DrawnWakesTest` (a crash between claim and post re-taken by the next run; a replay while the
live copy draws kept, refused for good once drawn; two live copies and a replay racing on threads:
one draw; release never undoes a recorded draw; cap), `WakeLineShadeTest` (an unheld post racing the
withdrawal on real threads), `WakeAnswerTest` (every failure's cause), `NetworkDiagnosticsTest`
(`restricted`, `recovery`); the service's shape (`pushWakeReplay.test.ts`: no dispatcher in a replay,
the pass and the fetch off the lane, the draw recorded at the post, the recovery watch on the pass
thread and the unmetered job, the start-up hand-back off the main thread). Read on the Mi 9T, every item PASS
(2026-12-03 and [2026-12-07](../device-verification.md)).

#### One lane for everything that touches `mls.bin`

Android runs the ladder - and the two Welcome paths - on a **single process-wide executor**
(`MLS_PUSH_LANE`, entered via `runSerializedWithWakeLock`). Work that does not touch the MLS state
(token refresh, channel notifications) keeps a thread of its own via `runWithWakeLock`.

This is not a throttle and costs no latency: `MlsStateLock` had already made the work serial. A
thread per push only added the contention around it - 5 s per timeout, a full 1.6 MB state read per
winner, and a retry per loser - which behind a backlog reached 97 timeouts and 20+ threads and
ended with `ActivityManager` killing the process for `excessive cpu`. The lane must live in the
companion object: the FCM service object is recreated per delivery, so an instance field would be a
new lane per push wearing a queue as a disguise.

The iOS NSE needs no equivalent - the extension is invoked serially by the system - but it carried
the same `UNKNOWN`/`ABSENT` conflation and got the same tri-state.

#### AND IT MUST NOT CROSS THE IPC BRIDGE, WHICH IT DID TWICE UNTIL 2026-09-15

Tauri serialises a `Vec<u8>` / `number[]` as a **JSON array of per-byte numbers**. On a real account
`mls.bin` is **8 131 838 bytes**, which is **29 074 883 characters** of JSON per crossing - and the
login path made two: Rust read the file, handed it to the WebView through `load_mls_state`, and the
WebView handed the same bytes back through `initialiser_mls`, to the side they had come from.

Measured on a Pixel 6a with `bun tools/cold-start/launch-trace.mjs --heartbeat`
([tools/cold-start](../../../tools/cold-start/README.md)): **908 ms of main thread warm, and a single
2 731 ms block on a cold launch**.
The fingerprint prompt is raised by an `invoke`, so it sat in the queue behind that block and
appeared **51 ms after it ended** - the prompt looked slow and was not. A 50 ms main-thread
heartbeat found this; the resource timeline could not, because the work issues no request.

The login path now sends a flag instead of bytes (`InitMlsOptions::state_on_disk`) and the native
side opens the file it already owns. **The flag exists because an absent array already meant
something**: FIRST INSTALL, which fresh-starts - rotating the device identity and resetting the
send-ratchet ledger. "There is no state" and "the state is on disk, not in this argument" are two
facts and one missing value cannot carry both. Two callers still pass real bytes, and correctly: the
pre-v0.11.0 Argon2id migration retry and `openLocalStateWithKey`'s probe of a candidate key, neither of
which is bytes the native side could have read for itself.

The same shape, smaller: asking **whether** a state exists by loading it. `mls_state_size` answers
with one `metadata()` syscall, and zero means absent - the rule the bytes already obeyed, since a
state written short by an interrupted flush is damage, not history.

The web has no bridge to cross: the bytes go from IndexedDB to WASM in one process, so
`hasMlsState` still loads them there. That split is not a fallback, it is the same question asked
the way each store can answer it.

### Nothing local travels to another phone (2026-11-20)

**The defect.** A member moved to a new iPhone through an iCloud backup or Quick Start. The new
phone arrived holding Canari's local stores - IndexedDB, LocalStorage, the SQLite stores, `mls.bin` -
but not the at-rest key, a `ThisDeviceOnly` Keychain item that never migrates (Apple, on
`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`: "Items with this attribute do not migrate to a
new device"). The PIN screen then said the data was unreadable. **None of it may travel**: without
the key it is ciphertext nothing opens, and with the key it would be a second holder of one MLS
device identity. A new phone enrols as a new device ([backup](backup.md)). **The decision, and its
cost** ([owner, 2026-11-20](../decisions/owner-decisions-of-2026-11-20.md), item 5): an encrypted
backup restored onto the SAME iPhone also brings back no data and no at-rest marker, and the phone
enrols as a new device, its history from the account's other devices, from peers or from a
`.canari` backup. Charter principle 1 (no second holder) wins over principle 2 for that restore;
principle 2 is still served by the peers and the `.canari` file ([principes](../../principes.md)).
Android refuses both channels since 2026-08-26 (`data_extraction_rules.xml` with
`allowBackup=false`, [below](#plays-q3-2026-quality-requirements-measured-against-this-app)).

**What the iOS app stores, measured** on the bench iPhone 12's full backup of 2026-11-20
(`pymobiledevice3 backup2 backup --full`, its `Manifest.db` read, the backup deleted), before this
change. Everything below was IN the backup except the two native caches:

| Where | What | In the backup before 1.7.2 | After |
| --- | --- | --- | --- |
| `Library/Application Support/fr.emse.canari/` (Tauri's `app_data_dir`, and `app_config_dir`, where `tauri-plugin-sql` opens `canari_<user>.db`) | the SQLite stores (`canari_<user>.db`, `mls_pending.db`), `mls.bin` (3.5 MB), `mls_accounts/`, the `at_rest_keys/` markers, the session and push credentials, `push_context.json`, `display_names.json`, `conversation_nicknames.json`, `seen_posts.json`, `logs/` | yes (only `graine_seeds.json` excluded, per file) | excluded: the flag is on `Library/Application Support` |
| `Library/Application Support/Google/`, `google-heartbeat-storage/` | Firebase Messaging's store | yes | excluded (same directory) |
| `Library/WebKit/WebsiteData/` (the default persistent `WKWebsiteDataStore`) | `Default/<salt>/<salt>/IndexedDB`, `LocalStorage`, `CacheStorage` (254 MB in 159 files), `ResourceLoadStatistics`, `DeviceIdHashSalts`, `MediaKeys` | yes | excluded: the flag is on `Library/WebKit` |
| `Library/Preferences/` | `fr.emse.canari.plist`, `canari_notif_ids.plist` (conversation ids to notification ids), Firebase's plist | yes | excluded |
| `Library/Cookies/`, `Library/HTTPStorages/` | absent on that phone | - | excluded (the pass creates them) |
| App Group `group.fr.emse.canari`, its root | `mls.bin`, `push_context.json`, `push_secret.txt` (the extension's copy of the push credential), `display_names.json`, `conversation_nicknames.json`, `seen_posts.json` (the posts the app displayed, [engagement](../engagement.md#a-campus-trend-for-a-post-this-device-already-displayed-shows-nothing-2026-11-24)), avatars and logos, `device_notices/`, the lock files - 35 files | yes (only `graine_seeds.json` and the push cache excluded, per file) | moved into `store/`, which is excluded; the ROOT refuses the flag (`1.7.2-alpha.1`), so nothing of ours stays there ([below](#the-app-group-a-store-directory-never-the-root-172)) |
| `Documents/` | log exports and an agenda image the member saved there himself | yes | **kept**: the member's own files, which Apple says never to exclude |
| `Library/Caches/`, `tmp/` | the HTTP cache, the picker's copies | never (Apple: purged, so not backed up) | unchanged |
| the NSE's and the Share Extension's own containers | nothing in the manifest | - | unchanged |

**The mechanism** (`src-tauri/src/backup_exclusion.rs`, the only copy). In `setup`, at every launch
and before the WebView is built: each directory is created when absent (WebKit creates
`Library/WebKit` lazily, on the page's first storage access, which comes after the pass), gets
`NSURLIsExcludedFromBackupKey`, and the flag is READ BACK (`native_cache::ios_is_excluded_from_backup`).
One line per launch says what holds, at INFO:

```
[BACKUP_EXCLUSION] 6/6 directories excluded from backups, flag read back: Library/Application Support, Library/WebKit, Library/Preferences, Library/Cookies, Library/HTTPStorages, AppGroup(group.fr.emse.canari)/store
```

or, at ERROR and still ONE line, the count, each label that did not hold WITH ITS REASON - for a
Foundation refusal the `NSError`'s domain and code and its underlying error's, and its class
(`no permission` or `other`, read from the domain and code: `backup_exclusion::FlagError`; never the
`localizedDescription`, which can quote a path) - then what the App Group root still holds and what
the move refused (WARN, still one line, when the only news is entries an older build wrote back). A
directory flag covers its contents (Apple, *Optimizing your app's data for iCloud backup*: "move
those files into a directory and update the directory's isExcludedFromBackup resource value"), and
unlike a per-file flag it survives an atomic rewrite of what is inside. It sits on parents nothing of
ours deletes: `clear_app_data` removes `fr.emse.canari/`, never `Application Support`. The pass also
checks that Tauri's data directory lies inside an excluded directory, so a home that is not the one
Tauri derived the path from is said at ERROR.

#### The App Group: a store directory, never the root (1.7.2)

**Read on the bench iPhone, `1.7.2-alpha.1`:** the pass flagged five directories and the App Group
container's ROOT refused, at every launch (`setResourceValue refused` - the `NSError` was discarded,
`error: NULL`), and a full backup carried 35 App Group files, `mls.bin` and the push credential among
them. The container is the system's, not the app's: the fix is not to retry the root but to keep
nothing of ours there.

- **One directory, `store/`, holds everything the app and its two extensions share**
  (`backup_exclusion::APP_GROUP_STORE`). Each process kind has ONE resolver, and it answers the store:
  Rust's `app_group::app_group_dir` (every Rust caller), which the app's Objective-C reaches through
  `CanariAppGroupPath` and the notification extension through its `appGroupDir()` - both by the FFI
  `canari_app_group_store_dir`, so the two processes that link `libapp.a` share one implementation -
  and the share extension's `ShareCapture.storeDir`, which links no Rust and mirrors the rule (a
  source test, `nativeCacheSeal.test.ts`, holds the name, the allowlist and the classification equal,
  and fails on any other `containerURL` call).
- **Flagged by every process that opens it, created or found.** A store created by the app, by the
  extension woken by a push before the app ever ran after the update, or by the share extension, is
  flagged before anything is written into it, and each process flags it again at its first
  resolution (one call); the app's launch pass sets and reads it back at every launch. A file the
  extension writes later lands under a flagged parent from its first byte: no sweep, no window
  between sweeps.
- **The move of an older build's files** (`backup_exclusion::open_store`, `migrate_root`). A
  process's FIRST resolution moves the root's entries of ours into the store with an EXCLUSIVE rename
  (`renamex_np`, `RENAME_EXCL`), under an exclusive `flock` on the store directory (the Swift twin
  takes the same lock), before it returns. The opening runs ONCE per process: a second thread
  waits for the first rather than opening again, so no write of the process lands before it ends.
  In the app, the move runs inside a `BackgroundTime` task, as the seed edit does: an app suspended
  while it holds a lock in the shared container is killed (`0xdead10cc`). An extension has no
  `UIApplication`, and `sharedApplication` may RAISE there rather than answer nil. So
  `BackgroundTime::begin` itself reads the process kind first
  (`NSBundle.mainBundle.bundleURL.pathExtension`: `app` or `appex`, `app_group::process_kind`) and
  answers `None`, silently, in an extension. No caller can repeat the mistake. So: no process of
  this build reads or writes a name the root
  still holds, and the seed mirror, the undrained push cache and the device notices arrive whole.
  An unreadable root or a refused rename is COUNTED and the store is still answered - the
  notification extension decrypts from it either way; only a store that cannot be created is an
  error for the caller.
- **The move touches an ALLOWLIST** (`OURS_STEMS`, `OURS_PREFIXES`, mirrored by
  `ShareCapture.rootStems` / `rootPrefixes`): the names our builds write. A stem covers the name and
  what continues it after a dot (`mls.bin.tmp`); a prefix covers the extension's avatar and logo
  caches. It includes `channel_keys`, an older build's plaintext epoch keys: once moved in,
  `native_cache::remove_legacy_channel_keys`, which looks in the store only, deletes them. Each
  entry of that ONE table also says what the name HOLDS (`Holding`):
  - a **mirror** the app rewrites from a source of truth that lives elsewhere (`mls`, the push
    context and secret, the display names and nicknames, the share epoch, the foreground mark,
    `channel_keys`, the avatar and logo caches);
  - a **sole copy**, data held nowhere else (the seed mirror, the push cache, the device notices,
    the extension's outcome records, the share inbox and its manifest).

  The source test compares the holdings too. The
  system's entries (`Library`, the `.com.apple.*` metadata) are never moved; any other name is
  counted, left where it is, and fails the verdict: either a writer the list missed, or not ours.
- **A downgrade, then this build again: the ROOT copy wins.** An older build (`1.7.1`) writes
  `mls.bin`, the push credential and the rest at the root again; the next upgrade finds the same name
  in the store. Under the lock no two processes of this build race one name, so a conflict has that
  one cause, and the root copy is the NEWER one. What happens to the store's copy depends on what
  the name holds:
  - a **mirror's** store copy is REMOVED, since the next mirror rewrites it anyway;
  - a **sole copy's** goes to ONE quarantine generation, `store/.superseded/<name>`. It is flagged
    with the store, and a previous quarantined copy of the name is replaced, so the quarantine
    never grows.

  Then the root copy moves in. **A sign-out** (`end_push_registration_files`), **an account's
  deletion** (`remove_user_push_files`) and **the factory wipe** (`wipe_app_group`) all remove
  `.superseded` (`storage::remove_superseded`), so nothing of a signed-out account stays on the
  phone. The launch
  verdict says it once, at WARN ("n entries came back from an older build"); the next launch is
  back to INFO. (The real MLS state lives in `Application Support`, so a downgrade does not hinge on
  the App Group copy.) A pending share keeps working through all of it: its import takes the file
  NAMES from its manifest, not its paths (`app_group_share::files_in_moved_dir`).
- **A sign-out an older build made is carried into the store** (`backup_exclusion::carry_sign_out`).
  The case: a downgrade, a sign-out in `1.7.1`, then this build again. That sign-out never saw the
  store, where the account's push credential and the quarantine stayed. So the APP's opening, under
  the store lock and after the move, reads THE FACT: the sign-out mark `push_signed_out`
  (`push_registration::SIGNED_OUT_FILE`) in the app's data directory. The mark is written at every
  sign-out, removed when a registration is answered, and the same in `1.7.1`. The opening resolves
  the directory as `CanariTauriDataDir` does: `app_group::app_data_dir`,
  `Library/Application Support/fr.emse.canari`.
  - **The mark is there:** every entry this build's sign-out removes (`AtSignOut::Removed`, a third
    column of the same table, mirrored in Swift: `push_secret`, `group_names`, `channel_names`, `seen_posts`) and `.superseded` are removed.
  - **No mark:** nothing is touched.
  - **The directory unknown, or the mark unreadable:** nothing is touched, said at WARN. A
    destructive control acts on a KNOWN state.

  The store's `push_context.json` plays no part. It is a MIRROR, and it can lag its source: a failed
  copy (`follow_push_context_in_extension`) is only logged.

  It removes exactly what `end_push_registration_files` removes, never more. The seed mirror (the
  iPhone's ONLY copy of the seeds), the device notices and the push cache are kept by a sign-out
  here as in this build's own. The account's deletion and the factory wipe remove them. The
  extensions never carry it: only the app writes the session's files.
- **No log names the container's id.** A path inside the App Group is logged relative to its label
  (`storage::loggable_path`, `backup_exclusion::name_in_group`:
  `AppGroup(group.fr.emse.canari)/store/...`), in a removal that failed, the share sweep's lines,
  the push-secret write's error and the bench listing.
- **What the move did is kept, not only logged** (`StoreOpening`, `app_group::store_opening`). The
  native bootstrap can open the store before the Rust logger exists, and the notification extension
  has no Rust logger at all: the extension says the opening once per process through its own
  `Logger` (`canari_app_group_store_report` carries the line and its severity), and the app's launch
  verdict reads what its own opening did.
- **What the verdict reads back:** the store's flag, the root (`root_state`: entries of ours still
  there, unknown names) and this process's move (moves refused, entries that came back). Entries of
  ours or unknown names at the root, or a refused move, fail the launch at ERROR; entries that came
  back from an older build are one WARN.

**The Keychain stays `ThisDeviceOnly`**, checked 2026-11-20 on the four `SecItemAdd` of the app and
its plugin: the keystore plugin's background copy (`AfterFirstUnlockThisDeviceOnly`) and its primary
item (`WhenUnlockedThisDeviceOnly` with `.userPresence`), the native cache key (`canari_ios.mm`) and
the push secret (`canari_push.mm`), both `AfterFirstUnlockThisDeviceOnly`. The background item is
updated in place, which keeps the class it was added with. Firebase's own Keychain items are its own.

**What is NOT proven, and cannot be from here.**
- **Quick Start.** Apple documents the flag for backups only. Nothing in its documentation says
  whether a device-to-device transfer honours it, and two Apple developer-forum threads asking it
  (749467, 853078) carry no Apple answer. Only two iPhones and a transfer would settle it; the bench
  has one.
- **The flag is guidance, not a guarantee** - Apple's own words: "it's not a mechanism to guarantee
  those items never appear in a backup or on a restored device". And a backup taken BEFORE 1.7.2
  still carries everything. The session and push credentials in it expire: a refresh token at its
  next use or at the session's idle expiry, the push credential at the next registration
  ([sessions](../sessions.md)). So the app must still recognise a copied install by itself, from the
  at-rest key proven absent ([auth](modules/auth.md#the-at-rest-key-on-a-phone-is-held-by-the-hardware-2026-10-22)).
  This pass stops new backups from carrying the data; it does not make that detection unnecessary.
- **The at-rest markers no longer travel either.** They stayed in the backup on purpose, so a
  restored data set without its key read as a typed state. Excluded together with the data they
  describe, they have nothing left to type; a backup older than 1.7.2 still carries both.
- **The device reading passed on `1.7.3-alpha.5` (iPhone 12, 2026-11-22):** `6/6` at three cold launches
  and a `backup2` with no file in the app, the App Group or either extension domain; the per-file passes
  it released are deleted (1.8.2).

### The native caches are sealed at rest, and kept out of backups (2026-10-22)

Two files exist so a phone can act with the app shut, and each holds what the app's own stores
seal: `graine_seeds.json` (salon seeds, for the push service to derive a message key) and
`fcm_message_cache*.ndjson` (messages the push service decrypted, for the next start). Both are
sealed at rest by `src-tauri/src/native_cache.rs`, the only copy of the design. (The mirror's
entries also carry their writers' account labels since 2026-11-07, so one account's wipe removes
only its own: [auth](modules/auth.md#the-seed-mirror-labels-each-entry-with-its-writers-2026-11-07).)

- **The key is the INSTALL's, not the device key.** A random 32 bytes, created once by the native
  side at process start (Android `NativeCacheKey.ensure` from `CanariApplication`; iOS
  `CanariEnsureNativeCacheKey` at bootstrap and activation), kept exactly where the device key's
  background copy is kept: wrapped by a non-exportable Android Keystore key (`keystore_aliases`
  prefs), or a Keychain item `mls_bg_key_canari_native_cache_key` in the App Group access group,
  `AfterFirstUnlockThisDeviceOnly`. Not the device key, deliberately: that one changes with the
  PIN, and two background processes would have to re-seal both files across a change neither
  holds. A key that never rotates has no such window, and nothing the server holds derives it.
- **One creator.** Rust never creates it - the app process reads it through the keystore plugin's
  unattended read; the push service and the NSE read it themselves and hand it over (JNI / FFI).
- **Two envelopes**: the mirror is `CNSEAL1\n || nonce || AES-256-GCM`; a cache LINE is
  `cs1:<base64>`, so the append, the take and the size-checked ack still work line by line. Each
  purpose has its own HKDF subkey.
- **No key, nothing written**: a writer with no key writes nothing (the message is still on the
  server), a sealed file with no key is an error and never "empty", and a take with no key does not
  hand over (so never acks) a file holding sealed lines.
- **The mail notice's faces map (Android, 2026-12-20)** is a third sealed purpose: `mail_watch/mail_faces_<account>.bin`, which
  school addresses are Canari members, bounded by count and age, opened only by Rust for the native mail watcher
  ([mail-client](../mail-client.md#the-new-mail-notice-draws-the-senders-face-on-android-2026-12-20)).
- **Only Rust opens the mirror.** The Kotlin service, the NSE and `canari_push.mm` ask
  `graineSeedHeld` (1 / 0 / -1) and pass the key to `open_graine_push`; the seed never enters the
  JVM or Swift.
- **The upgrade**: a mirror without the marker is in the older unsealed format, read as such and
  sealed by the first write and by `migrate_legacy_files` (run once per process from
  `take_fcm_cache`, for the data dir and the iOS App Group copy; the file's marker is the durable
  record, so it is idempotent). `channel_keys.json` has no reader and is deleted. Unsealed cache
  lines are taken beside sealed ones and leave with the ack. The reader for the older format has a
  removal condition, in [legacy-compatibility](../legacy-compatibility.md#no-date-yet---a-plaintext-native-cache-written-by-a-build-older-than-the-at-rest-seal).
- **Any question about the mirror's contents goes through `read_graine_mirror` with the key.** A
  second reader that parses the raw file still compiles, and against a sealed file it answers
  "holds nothing" for every salon. `nativeCacheSeal.test.ts` allows exactly one raw read.
- **One key read per push, and absence said once.** A salon push on Android unwraps the key once
  and hands it down. `take_fcm_cache` runs at every login, return and native write, so `app_cache_key` logs a missing key when it
  goes missing and again when it comes back, never once per take. **And the key is read only when
  there is something to open** (1.8.4-alpha.8): a take first asks `fcm_cache_waiting` - the live
  cache, or a taken file never acknowledged - and with neither (and the once-per-process legacy
  pass done) it answers empty without touching the keystore. Until then every empty take read the
  key, one `[KEYSTORE] retrieve_device_key: unattended read` line every 5 s for as long as the app
  was on screen (Mi 9T, 1.8.4-alpha.7). The 5 s poll itself went in 1.9.0: the take now runs on the native side's word ([the on-screen take](#the-on-screen-take-of-the-push-cache-is-signalled-never-polled-190)).
- **Backups**: Android already excludes its whole data domain (`data_extraction_rules.xml`, see
  below). **Since 1.7.2 iOS excludes the DIRECTORIES whole at every launch**, the data directory,
  WebKit's stores and the App Group's `store/` included ([below](#nothing-local-travels-to-another-phone-2026-11-20)),
  which reverses this bullet's older "never on a directory" (a restored `mls.bin` opened under a
  PIN-derived key; with the at-rest key hardware-held and `ThisDeviceOnly` it no longer opens, and a
  copied install would clone the MLS device anyway). **The per-file passes that predated it are
  deleted (1.8.2)**, the iPhone reading having proved the directory flag holds: an atomic write is a
  new inode, but it lands under a flagged parent and needs nothing re-applied. No writer flags a file
  any more (Rust `with_graine_mirror_inner`, the announced and key-group ledgers, the Objective-C
  cache writers and the NSE's `writeFcmCache`); `nativeCacheSeal.test.ts` fails on a return of one.
  The directory flag's one writer is the launch pass (`backup_exclusion.rs`), plus the share
  extension's `storeDir`, which flags the store it creates.
- **Desktop has no reader**, so it writes no mirror and deletes one an older build left.
- **A third sealed file: the push key-group join ledger** (`key_group_push_joins.json`, Android
  only, [channel-encryption](../protocols/channel-encryption.md) section 26). It names key groups,
  their join state and the salon scope the server answered - metadata, not key material, but what
  the app's own stores seal - so it is sealed whole (`CNSEAL1`, its own purpose subkey) by
  `mobile/key_group_join.rs`, the ledger's one reader and writer. It never existed in the clear in
  a shipped build, so it has NO plaintext reader: a file without the marker reads as empty. The
  push service hands the key to `nativeKeyGroupJoinClaim` / `Settle`; with no key it attempts no
  join, and `take_key_group_push_joins` leaves the ledger for a start that can read it. Its staged
  post-join state, `mls.bin.keygroup-join`, is sealed under the DEVICE key like `mls.bin`. The
  state reset (`terminer_session_mls` with `sweepState`) removes both with `mls.bin`: the stage
  holds epoch secrets, and the ledger's `joined` entries would otherwise be adopted by the next
  account's start.

`nativeCacheSeal.test.ts` pins the alias across the five files, that every cache writer seals,
that no native reader opens the mirror, that the join ledger is written sealed with the key handed
over, and the iOS exclusion. A rotation of the key, a key lost
with the Keystore entry (Android re-creates it only when the wrapping entry is GONE), or a sealed
line under another key costs a cache entry or a richer banner, never a message: the durable stores
are the truth.

### What a native log line may carry (2026-10-22)

Native log lines - logcat, os_log and the Rust log - carry ids (truncated) and counts only
(`chars=${text.length}`, `named=true`), never message text, a name or a key.
`nativeLogContent.test.ts` is an **ALLOWLIST** (2026-11-15; it was a denylist of content names until
a Kotlin lambda's `it` printed a sender's real name and the `e.message` of an `org.json` exception,
which quotes the whole input, was never inspected): it scans every Kotlin, Swift, Objective-C++ and
Rust log call and fails on any interpolated expression that is not one of

- a measure or a flag (`.length`, `.len()`, `isEmpty`, `!= null`, `hasVideo`, a comparison, an outcome
  chosen between two literals);
- a count, a size, a position or a duration (`epoch`, `index`, `.as_millis()`), a status or a code;
- an id (`groupId`, `callId`; `.take(8)` / `.prefix(8)` when it is a user's), a constant, a class name
  (`e.javaClass.simpleName`, `NSStringFromClass`), or the domain and code of an Apple error
  (`CanariErrorReason`, `errorReason`);
- a Swift `Logger` interpolation marked `.private` (redacted in release);
- a Rust error value (`e`, `err`): the one reviewed category, because every error type this tree logs
  is io, openmls, serde, SQLite, keystore or an own enum that quotes no payload;
- a value in the small named sets of the test (`SAFE_LOCALS`, `SAFE_LABELS`), or the exact
  `file|expression` of the reviewed table (`REVIEWED_GROUPS`, each group saying why).

**Everything else fails, including `$it`, `${e.message}`, a bare Kotlin `e` as a `Log` throwable
(its message and stack are printed whole) and an `NSError` handed to `%@`.** The way out is never
adding the word by reflex: read where the value comes from, then either rewrite the line to a shape
above (`e.javaClass.simpleName` is almost always enough: the class names the failure, the stack
names the line) or annotate the call with `// log-safe: <why>` on its own lines - a reason of at
least ten characters, or the annotation does not count. A Kotlin `catch` that parses (`JSONObject`,
`Base64.decode`, `Instant.parse`, a file read of user data) never logs its message: org.json,
`java.time` and the Base64 decoder echo their input. The harness rules reading those lines
(`watch.mjs`) match these shapes.

**What the scan reads, and what it cannot (review of 2026-11-15).** A measure or a comparison counts
only as the WHOLE value - `if (name != null) name else ""`, `body.take(body.length - 1)` and
`names.filter { it != me }` print content; a conditional is judged by its two branches. A local
named like a pass-through call (`suffix`, `description`) is still a value. Besides the platform
loggers it reads stdout and stderr (`println`, `print!`, `dbg!`, `printStackTrace`, `log::log!`)
and the app's line-taking wrappers (`output.log`, the ladders' `log` lambda, `sayOnce`), and a line
handed in as a local (`val line = "..."` then `Log.w(TAG, line)`) is read where it was assembled.
A table key carries its line count (`3x file|expr`), so the next line spelling a reviewed word in
that file fails. A throwable handed to a logger (a Kotlin `Log.*`'s third argument,
`x.printStackTrace()`) is judged by its POSITION, whatever the local is called. A second review
(same day) closed the shapes that still walked past: a measure ending a concatenation
(`body + body.length`), a `var` reassigned after its literal, a statement continued on the next
line, Rust's `{{{text}}}` and `'"'`, a ternary written tight (`ok ? body:"none"`), an annotation
spelled inside the logged string, a name merely ending in "id" (`said`), and the restore plugin and
the plugins' Rust, which were not read at all. **Two gaps no regex closes**: a value laundered
through a NAME that is trusted (`why`, `reason`, `detail` - a parameter filled with a message by a
caller, as `CallBridge.parse` did with an org.json message until that review, or a local assigned
one; following every such local to its right-hand side flags 18 safe lines), and a wrapper with a new
name - both are review questions, and a new wrapper is added to `CALL_START`. **A catch-all over a
body that parses** (a push lane, a notification redraw, a broadcast receiver) cannot vouch for an
exception's message, so it logs `throwableSite(e)` (`push/ThrowableSite.kt`: the class and the
app's frame that threw) and does not hand the throwable to `Log`, whose stack starts with the
message.

**A URL is logged WITHOUT its query and fragment (2026-11-15)**: the WebView navigation handler
logged every URL it allowed, and the redirect back from the identity provider carries a one-time
`code` there (`navigation.rs`, `loggable_url`).

**An Apple error's TEXT is content (2026-10-24)**: a `localizedDescription` (or
`localizedFailureReason`, `localizedRecoverySuggestion`) often quotes the file it failed on - a
shared file's name, a path. Only a Swift `Logger` call redacts it (an interpolation is private
unless marked `.public`), so the scan exempts it THERE alone, unmarked; `NSLog`, Swift `print` and
`os_log` write it whole, and there a line says the error's domain and code instead -
`CanariErrorReason(error)` (`canari_push.h`) in Objective-C, `errorReason(error)` in the NSE. A file
NAME is content for the same reason: the picked-file commands say a copy's size, never its path.

### FCM message cache

Both platforms write decrypted message previews to `fcm_message_cache.ndjson` after a successful decrypt, each line SEALED (previous section):

- Android: `CanariFirebaseMessagingService.writeFcmCache` → `{app_data_dir}` directly. The FCM service runs in the app's own process, so it shares that directory.
- iOS NSE: `NotificationService.writeFcmCache` → the **App Group container**, then `CanariDrainAppGroupFcmCache` (called from `canari_ios_bootstrap` and on `didBecomeActive`) moves the entries into `{app_data_dir}`.

That extra hop is not optional: an app extension has its own data container, so `app_data_dir` resolved inside the NSE is a directory the app can never read. The App Group is the only storage the two processes share - the same reason `mls.bin` is mirrored there. The NSE also writes with `completeFileProtectionUntilFirstUserAuthentication`, because it runs on a locked device where the default protection class cannot be written.

The file is bounded to 50 entries and taken at boot by `take_fcm_cache` (Rust) so the app can pre-inject messages into the local store before the full MLS sync finishes. The take RENAMES it to a new generation (`fcm_message_cache.taken.<n>.ndjson`, atomic, so a native write lands in it or in the next live file) and `ack_fcm_cache` deletes each named file only once `consumeFcmCache` has run its writes (2026-10-18). A take a dead process never acknowledged is handed over again at the next take, which the injection's never-downgrade rule makes harmless. The ack carries each file's size when read: a file a native write grew after the read is kept for the next take, never deleted unread. Takes are serialized in the frontend (two paths: the login's, and the page's `flushFcmCache` for the return, the native signal and a catch-up's end), so a leftover generation means a process death, and is logged as one. A failed per-entry write is logged and NOT replayed: replaying it at every later take would re-inject what the user deleted since. Account deletion removes every taken generation with the live file. Both writers must produce the same JSON fields (`groupId`, `messageId`, `senderId`, `senderName`, `groupName`, `content`, `timestamp`, `type`, plus optional `isGroup`, `replyTo` and `mediaKind`). `fcmCacheFields.test.ts` pins the fields **and** both halves of the iOS path - off macOS it is the only gate on either.

**`groupName` IS THERE BECAUSE THE CONSUMER BUILDS A CONVERSATION ROW, AND A SENDER IS NOT A CONVERSATION (added 2026-09-15).** `consumeFcmCache` writes a placeholder conversation row alongside the message - it has to, the message has a foreign key to `conversations(id)` - and it labelled that row with `senderName`. For a DM the two coincide, which is why it read as correct for as long as it did; for a group it named the conversation after whoever spoke first. Measured on a two-person group: the sidebar then held two rows carrying the same person's name, the DM and the group, with nothing on either to tell them apart. The push had carried the group's name the whole time (`buildPushDataFields.groupName`, empty for a DM by contract) - the two native writers simply did not copy it across. `placeholderNameForPushEntry` is the one place that decides the label now, and it answers the older-file case too: the cache is a file on disk that survives an app update, so an entry queued before this change carries no `groupName` at all and falls back to what it always did.

### The on-screen take of the push cache is signalled, never polled (1.9.0)

A take runs at three moments, and no clock is one of them: at login (`sessionAuth.ts`), at every
return to the front (the resume sequence's `fcm` step in `ChatBackgroundService`), and when a
native writer says an entry is ON DISK. Android `appendFcmCacheEntry` (both of its callers: a push
decrypted, a quick reply sent natively) and iOS `CanariAppendFcmCacheEntry` (the app process's
writer; the NSE writes into the App Group, whose entries reach the take only through the activation
drain) dispatch `canari:fcm-cache` on the live page through the app's one native-to-page path
(`MainActivity.tellPage`, `CanariTellPage`) after the write; `tellPage` answers false for a WebView
no longer attached to a window, so the log never claims a page was told that runs no script. An
entry the NSE writes while the app is in front waits in the App Group for the next activation, as
it did under the timer. The page's half is `utils/chat/fcmCacheSignal.ts`: on screen the signal asks
for a take now; off screen it is left to the return's resume.

**A REFUSED TAKE IS OWED, WHOEVER ASKED.** `flushFcmCache` cannot run beside a catch-up drain
(`isMessageCatchupActive`), and a pause does not end a drain: a user who leaves during a cold-start
drain, gets a push, and returns while the drain still runs has the resume's take refused. So every
take - the signal's, the resume's, the drain end's - asks `fcmCacheTaker.attempt` first; a refusal
there is logged and marks the take owed, the drain's end pays it on screen (or the next return does),
and only a take that RUNS clears the debt (review of #4490, M1). The other silent exits are said
too: no user id yet, and no session yet - the login's own take covers both, since `sessionAuth.ts`
publishes the device key and the storage before its `consumeFcmCache` and reads them back from the
same session. A return held on a failed step (`lifecycle.retryOwedReturn`) skips the resume's `fcm`
step with the rest of the sequence: its entry is taken when that return is retried (a touch, the
network back) or at the next return. The file is the durable state, so a lost event costs a delay to the next return,
never an entry.

Until 1.9.0 a 5 s `setInterval` took the cache while the app was on screen - a clock deciding when a
push's cache is injected, and a take (a directory check since 1.8.4-alpha.8) every five seconds all
day for the entries a foreground app almost never receives: Android's foreground guard skips MLS
pushes while the activity is in front, so an entry written with the page alive is one whose decrypt
straddled the return, or a reply sent natively at the PIN gate. Guard: `fcmCacheSignal.test.ts`.
The Mi 9T reading was closed by a provoking test (2026-12-12): the refusal line, the take owed to the drain's end and the absence of the timer are asserted in `fcmCacheSignal.test.ts`.

### The kind of conversation is its own field, because a name could never carry it (2026-09-21)

**`groupName` was the label AND the discriminator, and that was recorded here as a virtue** - one
fact rather than two, `''` meaning DM by the server's own contract. It is wrong, and a `GROUP BY`
on production settles it in seconds: `''` covers THREE states.

| what the server means | what it sent | what every reader concluded |
| --- | --- | --- |
| a DM, which has no name by design | `''` | DM - correct |
| a group whose `name` column is null | `''` | **DM, with its first sender as the peer** |
| a group row the query could not read | `''` (the `catch` swallowed it, silently) | **DM, same** |

**Measured on production, 2026-09-21: 467 of 1433 ordinary groups carry no name at all - 33% - and
374 of those have advanced past MLS epoch 0**, so they are established conversations rather than
abandoned rows. None had queued traffic at the moment of the count, which is why no user has
reported it; the state is a third of the population and one message away from being drawn wrong.

The discriminator was never missing. `messaging.service` already SELECTs `isGroup` and threw it
away in a ternary - *never learn by failing what a fact could have told you*, in its quietest form.
It travels now as its own key, and **it is OMITTED rather than sent `false` when the server cannot
read the row**: absent is "no information", which a reader must treat differently from "DM". The
failed read also logs, where it used to be an empty `catch`.

Four readers took the old inference and all four are updated: the web placeholder builder
(`placeholderIdentityForPushEntry`, which consults `isGroup` first and keeps the `groupName`
reading for cache files written by older builds), the Kotlin writer, the Swift NSE writer, and the
ObjC++ writer - which carried NEITHER field until this change, so the killed-app and
foregrounded-app iOS paths were writing rows with no group name at all.
`fcmCacheFields.test.ts` now pins the key on all three writers.

**The notification TITLE still derives `isGroup` from the name**, in Kotlin, Swift and ObjC++
alike, and that is deliberate: with no group name there is nothing else to title the banner with,
so knowing the kind would change nothing there.

**The label still has to be REPAIRABLE, which is the other half.** The comment beside the write used to promise that the Welcome would overwrite it - true for a group the device is joining, vacuous for one it is already in, which is every group a push can arrive for. A group's name reaches a device by exactly two routes: the `groupRenamed` system message, which a device offline at the time never sees, and the server's group list. So `ensureConversationForServerGroup` now relabels a group row it finds already present instead of returning `existed` and leaving it alone - groups only, since a DM's server-side name is the canonical `self::peer` key and not a label. **AND THE SWEEP HAS TO REACH THAT BRANCH, WHICH IT DID NOT UNTIL 2026-09-15**: `discoverMissingGroups` called the seam in a loop over the groups MISSING locally, so the only branch it ever took was the one that creates a row, and a second loop below silently adopted the server name for the groups that already had one. It now calls the seam for every active server group - the `existed` branch is a map scan, no round trip - and the loop below carries the avatar only. See [chat-delivery](../services/chat-delivery.md).

**THE INJECTION MAY ONLY EVER MAKE A ROW RICHER, AND UNTIL 2026-09-17 IT COULD MAKE ONE POORER - FOR GOOD.** Everything above reasons about the cache arriving FIRST, which is what it was built for. It is a file on disk, so it also arrives second. The native writers cache every frame that decrypts, with no foreground check - only the notification is suppressed while the app is open - so a message received by a RUNNING app, drawn from its real envelope over the WebSocket and acknowledged, still left an entry behind. The next boot drained it and `saveMessage` (a `put` on the primary key, in both backends) wrote the notification's caption over the envelope, with `isFcmPreview` back to `true`. **And nothing could repair it**: an acknowledged message is deleted from the server queue (`messaging.service.ts`, the one delete site, and only from an authenticated per-device `/ack`), so no envelope is ever delivered for that id again and `shouldUpgradeMessage` never gets its chance. The user reported it as a photo that became the words "📷 Photo" on opening the conversation; it needed no race, only a restart. `consumeFcmCache` now reads the row first and drops the preview when what is already there is a full envelope - `isEnvelopeContent`, the same predicate `shouldUpgradeMessage` uses to decide the opposite - and it does not report a dropped entry as injected, since the in-memory merge would otherwise paint the caption over a message already on screen. `fcmCache.test.ts` covers the three arrival orders.

**AND THERE WAS A FOURTH ORDER, WHICH THE INJECTION WINS AND THE DRAIN THEN THROWS AWAY (fixed
2026-09-23).** The paragraph above closes the case where the cache arrives second; this one is the
case where it arrives first and is never relieved. At login `consumeFcmCache` injects the caption
and `mergeFcmMessagesIntoConversations` puts it in the conversation - correct, that is the point of
the cache - and the queue drain then reaches the frame it previews. **A boot drain is a BULK
INGEST**, and `addMessageToChat`'s bulk branch asked one question only, "do I already hold this
id": the envelope was logged as `Duplicate ignored during a bulk ingest`, dropped, and the handler
answered `true`. The frame was acknowledged and deleted server-side, and all three recovery routes
shut in the same instant - the queue row gone, the generation spent, and the archive replay
skipping the fingerprint for ever because the drain had marked it consumed
(the seen marks are durable - inside the MLS state since KILL-2). The bubble reads `📷 Photo` for good, on a device that
never missed anything. The live path below it had always asked `shouldUpgradeMessage`; the bulk
path now asks too. An upgrade first **fell through to that live path** rather than being buffered,
because the ack then ran when the handler returned. **Since 2026-11-24 it is buffered like any other
arrival**: the ack now waits for the window's close to store the row (rows before ratchet), and
`batchAddMessages` upgrades a shown preview by the same compare-and-set - while the live path cost a
render and two store round trips PER PREVIEW, 34 of them under the open pane in the owner's 1.7.3
catch-up ([chat](modules/chat-thread-scroll.md)).

**Reproduced on hardware before it was fixed**, because three of the four ordinary lifecycles do
not produce it: `archive/photoprev.mjs` sends one uncaptioned image and reads the pane across a
kill and a cold relaunch in seven orders, and only `restored` - preview injected at a boot with no
estate, estate restored while the app runs, then a cold relaunch - leaves the caption behind.
`killed`, `background`, `foreground` and `elsewhere` are all clean, and `foreground` writes no
cache entry at all, a live app having acked the frame before `scheduleDeferredPush` could fire.
**A row already stuck cannot be repaired by this fix or by any later boot**: the only copy left
anywhere is a peer's, so it would take a history bundle from a member who still holds the envelope.

**AND THE FIX WAS MEASURED THE SAME WAY IT WAS FOUND - all seven modes PASS on a debug APK built
from it (Mi 9T, 2026-09-23).** `restored` now logs
`[ADD_MSG] Preview upgrade during a bulk ingest - taking the live path` and `Message upgraded`
BEFORE `messageCallback -> true`, where it logged `Duplicate ignored` and acked in the same
millisecond (since 2026-11-24 the upgrade is in the close's `Batch into ... N upgraded` line instead). Each mode's second read is taken after a kill and a cold relaunch, so the picture it
counts was read back from disk: the decoded count rises by exactly one per mode across the ladder
and the caption count never rises. The two captions the PRE-fix runs stranded on that phone are
still there after all seven passes, which is the paragraph above, measured.

**A DIAGNOSTIC WORTH KEEPING: `📷 Photo` INSIDE A BUBBLE ALWAYS MEANS A PUSH ROW THAT WAS NEVER
UPGRADED.** `📷 Photo` is a NOTIFICATION string (`proto_fields.rs`, hardcoded per `mediaKind`),
while the app's own label for an envelope it summarises on purpose (a conversation-list line, a
reply quote) uses the SAME words since 2026-11-20 (`previewForMedia`, mirrored from `push_text.rs` by a
test, [chat](modules/chat-composer.md)): the wording alone no longer
tells a push row from a summary, so the DIAGNOSTIC is the row's origin, not its text. If `📷 Photo` is ever seen in a bubble again, the arrival orders above are
where to look. The same holds for every media line of `push_text.rs`, `🎬 CanaReel` (WP-RC-7)
included. Whether the rows already stuck are worth recovering is the user's decision
([backlog](../backlog.md#owed-to-the-user---decisions-rotations-and-one-off-clicks)).

**THE CHECK CANNOT BE MOVED INSIDE THE WRITE, AND THAT IS A PROPERTY OF THE ENGINE RATHER THAN A CHOICE.** An IndexedDB transaction closes on the first `await` of a non-IDB promise, and reading a stored row means awaiting WebCrypto - so no single transaction can both read the existing content and decide on it. The read is a separate step, exactly as in `updateMessage`, which is safe here because the injection runs inside the `fcm_cache` startup phase, after the conversations are loaded and before the MLS sync writes anything. `getMessage` is the primitive that reclaimed it: it was already written twice, inline in the body of each `updateMessage`, and both now delegate to it.

**THE MEDIA REFERENCE IS DELIBERATELY NOT CARRIED, SO DO NOT "FINISH" THIS LATER.** `DecryptedMessage` holds `mediaId`, `mediaKey`, `mediaIv` and `mimeType` - it must, the notification thumbnail decrypts the blob with them - and `writeFcmCache` copies none of the four. Adding them would let a cold boot draw the picture immediately instead of waiting for the sync, and would write an AES-256-GCM content key in CLEARTEXT into a plain `writeText` file, beside an `mls.bin` that is explicitly encrypted at rest. That asymmetry is the point: this file holds a caption, never key material. The latency it would buy is the sync's, and the sync repairs the row correctly now that it cannot be undone.

**The cache also carries OUTGOING messages, not only received ones.** A notification quick reply is built and delivered entirely natively (`writeSentMessageToCache` on Android, `CanariWriteSentMessageToCache` on iOS), so it never becomes a TypeScript outbox entry - and `reconcileOutboxSent` only *deletes* entries. Without an entry here, a reply the peers received would leave no trace whatsoever on the device that sent it, which from the app is indistinguishable from a reply that was never sent. The entry carries OUR user id as `senderId`, which is all the injection path needs: `mapStoredMessagesToChatMessages` derives `isOwn` from it, so the row renders as our own message and raises no phantom unread. It is written only once the drain reports the reply delivered - an undelivered reply must not appear as sent.

An undelivered quick reply is kept in `outbox_pending.ndjson` only, and `store_outbox_mirror` **rewrites** that file from the TypeScript queue - which has never heard of an entry the native side appended. That used to erase it on the next foreground outbox mutation. `adoptOrphanedMirrorEntries` closes it: see [Outbox mirror](#outbox-mirror) below. The notification is still left up as the immediate retry affordance, since adoption only happens at the next login.

### A quick reply the server refuses for good is told not sent (2026-12-14)

The native drain classifies each `POST /api/mls/push/send` answer where its status is known (`CanariClassifyQueuedSendStatus`, iOS) with the SAME table as Android (`QueuedSendAnswer`, `OutboxRetry.isFinalRefusal`): 200 and 201 accepted; no answer, 408, 425, 429 and every 5xx transient; 401 and a 403 typed `push_secret_rejected` the credential (the drain stops, entries stay sendable, the app must register again); a 403 typed `sender_not_active` with status `pending` transient (a re-add is in flight); any other 4xx, a plain 403 included, a permanent refusal of THIS frame. A refused entry is marked `unsendable` with `unsendableCause` `refused` and parked: later drains skip it, it does not count as owed (no endless outbox retry), and the page adopts it as a failed row with its Retry when the app opens (`outboxMirror.ts`, `NativeRefusal`) - the one owner of the failed row. A quick reply whose own entry was refused posts the not-sent notice at once and no pending-sync notice. A drain with no reply of its own (BGTask, push, read watermark, welcome) that refuses an entry while the app is not in the foreground raises the pending-sync notice once, as Android's `OutboxRetry.tells` does for any entry refused for good; the quick reply's own entry is excluded from that nudge (`ownReplyId`) because it says its own outcome. **No second not-sent notice is possible:** the notice has the fixed id 9997 (a repeat replaces, never stacks), and a reply sent by the native route has NO quick-reply hold (holds exist only for a reply handed to the page, `CanariHandQuickReplyToPage`), so the page adopting the parked line through the outbox mirror cannot release a `Failed` outcome against it; pinned by source. The 403 body is read by its typed fields only, never its prose. Pinned by source in `iosQueuedSendRefusal.test.ts` (a mutation of the table or of the notice branch fails it).

### Background execution

- **WorkManager** (`OutboxRetryWorker`): exponential backoff retry for unsent outbox messages
- **BootReceiver** (`CanariBootReceiver`): re-registers FCM token + drains outbox on boot
- **WorkManager** (`MlsBackgroundWorker`): sweeps `mls_pending.db` after a refused push frame or a
  `process_queue` push; it raises "Synchronisation en attente" only on three consecutive REAL
  failures - [below](#the-pending-db-sweep-raises-its-notice-on-real-failures-only-2026-11-26)
- **Foreground guard**: retry is deferred when the TS outbox flusher is active. A quick reply typed
  while the guard holds never reaches the mirror: it is handed to the page
  ([above](#one-notification-delegate-and-a-tap-that-waits-for-the-page-2026-11-01), "Android takes
  the same road")
- **The ongoing-call foreground service** (`CallForegroundService`, type `microphone`, WP-C-BG-A,
  2026-10-20): the ONLY foreground service this app declared until mail lot 4 added `MailWatchService` (`specialUse`, [mail-client-transport](../mail-client-transport.md#as-built---lot-4)); declared in the main manifest since the flip of `CALLS_COMPILED` (2026-10-22; it was a gradle-merged overlay on pre-releases before). A backgrounded or locked app lost its call socket and its microphone 5 s in
  while its JavaScript kept running; the service keeps both for the call's life, draws the
  `CallStyle` notification and owns the audio OUTPUT (the mode is Chromium's when Chromium set it).
  Started by the page through `window.canariCall` (`CallBridge.kt`) with a plain `startService`
  while the activity is resumed, never from the background; every end path (hang-up, page reload,
  Recents, activity destroyed) releases it without waiting on the page. `android.yml` fails a build whose manifest
  disagrees with `CALLS_COMPILED`. Design, Play declaration and the readings owed:
  [calls](modules/calls-background.md#wp-c-bg-a---the-android-ongoing-call-service-2026-10-20).

**THE WORKER LOOKS AT THE QUEUE FIRST, AND ONLY A DRAIN THAT RAN IS AN ATTEMPT (2026-10-01).** It
used to test WorkManager's `runAttemptCount` before anything else, and that counts every
`Result.retry()` - the foreground deferral included. Measured on a Mi 9T: a worker enqueued for a
reply the app then flushed itself deferred three times and posted "Vous avez peut-etre des messages
en attente" over an EMPTY outbox; it also posted that nudge on the first failed drain, beside the
reply notification already re-posted as pending. Now an empty mirror succeeds, a deferral is not
counted, real attempts are counted per request id in `canari_outbox_retry_prefs`, and the nudge is
posted once, after three failed drains. **The count is gone since 1.7.3**, see the next heading.

#### The retry ends on durable state, never on a count (1.7.3)

Found in the #3912 review (round 11): three failed drains - about three and a half minutes of
WorkManager backoff from 30 s - ended the retry, so a backend down that long while the phone was
online spent every attempt, and a reply queued in the outbox then waited for the user to open the
app (principle 2, the essential is never lost). A count answers "how long have we tried"; the decision
needs "can a retry ever succeed".

- **The drain says WHY each entry it leaves remains, as a type, classified where it is THROWN.**
  `drainOutbox` (`drainOutboxBackground` is its count) returns one `OutboxRetry.Prospect` per entry
  left (`push/OutboxRetry.kt`):
  - `NOT_YET` - a retry may send it: no answer (`KeptCause.TRANSPORT_FAILED`), a 5xx or any status
    that is neither an acceptance nor a final refusal (`NOT_ACCEPTED_STATUS`, which keeps 408, 425
    and 429), a 403 `sender_not_active` whose row is `pending` (`SENDER_BEING_READDED`: a re-add of
    this device is in flight - read from the server's typed `error` and `status`, never its prose), a
    captive portal's or lost body, the POST budget spent, a staged commit, a refused `mls.bin` write.
  - `NEVER` - THIS entry will not go from here: any other 4xx (`KeptCause.REFUSED`,
    `OutboxRetry.isFinalRefusal`; the route answers 400 `public_frame_refused` /
    `message_id_invalid`, 403 `sender_not_member`, 410 `group_deleted`), a group this device does
    not hold or was removed from, a proto that does not decode.
  - `BLOCKED` - NOTHING will go from this device's state: no push secret, no `mls.bin`, a key that
    does not open it, or the push secret REFUSED - a 401, or a 403 typed `push_secret_rejected`
    (`KeptCause.CREDENTIAL_REFUSED`; every refusal of `verifyPushSecret` carries that `error` since
    1.7.3). A refused secret meets every entry alike, so the drain stops at the first: the rest are
    not attempted, none is marked, and the retry ends once, with the nudge. A server older than the
    typed body answers a bare 403, still read per entry as `REFUSED` until it is deployed.
  The native batch classifies its own failures (Rust `SendProspect`, `mobile/background.rs`): each
  entry's result and a whole-batch failure carry a `"prospect"` token (`never` / `not-yet`), read by
  `OutboxRetry.Prospect.of`. On a state load, `StateUndecryptable`, `StateSealedUnderAnotherKey`,
  `StateAltered`, `StateIdentityMismatch`, `KeystoreKeyUnavailable`, `Serialization` and
  `Unrecoverable` are permanent; on an encrypt, `GroupNotFound`, `Evicted` and `Unrecoverable`.
  **Where no type exists, the failure reads `NOT_YET`, named:** `MlsError::OpenMls` (and
  `InvalidData`) carry openmls' errors as prose, so nothing says permanent; a failed serialise at the
  save, and a JNI marshalling fault, likewise. Each retries at the backoff's cadence.
- **An entry that will never go does not strand the others** (review of #3928: one `NEVER` used to
  end the whole retry and set the failure flag). It is MARKED in the mirror (`unsendable`; no native
  writer deletes it), skipped by every later drain - no push-woken drain re-encrypts or re-POSTs it -
  and TOLD: the drain that marked it asks for the nudge ("Vous avez peut-etre des messages en
  attente"), which stays while the mirror holds it. The page adopts it at its next login AND at its
  next return to the front (1.7.3, below) as a FAILED message with its Retry (`adoptMirrorEntry`,
  parked at `MAX_CONSECUTIVE_SERVER_ERRORS`; a control frame, which has no bubble, is adopted
  pending), and the page's own mirror write keeps it until then.
- **The worker decides on them** (`OutboxRetry.decide`): any entry `NOT_YET` is a `Result.retry()`
  with no cap - WorkManager's backoff bounds the cost, up to five hours between runs; none left that
  can go ends the request; a `BLOCKED` drain, or an unreadable push context, sets the failure flag
  and posts the nudge. The flag (`KEY_FAILED`) is set by that end alone, so it never holds back an
  entry that can go: every state that sets it is one no retry leaves. An ABSENT push context (an
  erased account) posts nothing - there is no one to send as, and the nudge would promise messages.
  The attempt counts the capped builds left (`drain_attempts_<id>` in `canari_outbox_retry_prefs`)
  are deleted at a run's start, said once.
- **A run in front ends its request** (`OutboxRetry.Run.END_FOR_PAGE`, `Result.success()`): the
  outbox is the page's while it is visible. It used to be a `Result.retry()`, which grew the backoff
  of a chain the next request is appended behind (`APPEND_OR_REPLACE`), so a reply queued after a long
  foreground session could wait for hours. Ending it was not safe alone: once the page has adopted
  the mirror, nothing native enqueued a retry when it left the screen. So **the app's move to the
  background enqueues a fresh request whenever the mirror holds an entry**
  (`MainActivity.onPause` -> `OutboxRetryWorker.enqueueIfMirrorHolds`, off the main thread).
- Tests: `OutboxRetryTest` (three transport failures in a row still retry, a refused entry beside
  ones that can go keeps their retry, only `BLOCKED` gives up, a refused push secret blocks instead
  of marking, the `sender_not_active` split, the
  three deferrals in front end their request and the background run drains at once),
  `QueuedSendAnswerTest` (the refused/not-yet split), the `SendProspect` cases in
  `mobile/background.rs` (a key that does not open the state, a group not held, a malformed proto, a
  refused write), `outboxMirror.adopt.test.ts` (an unsendable entry adopted failed),
  `androidOutboxRetry.test.ts` (the wiring).
- **A warm page no longer erases a native-only entry (1.7.3, the P1 found by the review of #3928,
  observation 5).** The page used to rewrite the mirror WHOLE from its queue, under no lock the
  native writers take, and to adopt the entries it did not know only at a login - so a reply queued
  natively while the app was warm in the background, or an entry the drain had marked unsendable,
  was erased by the page's first outbox mutation after it: neither sent, nor shown failed, nor
  retried. The file now says which line is whose, the page writes only its own under the lock the
  native writers take (`OUTBOX_LOCK` on Android, `OUTBOX_MIRROR_LOCK` on iOS), and it adopts the
  native lines on every return to the front. A native append no longer waits behind a drain: it
  goes to `outbox_journal.ndjson` under its own short lock, and every holder of the mirror lock
  folds it in first -
  [chat-delivery](../services/chat-delivery-push-outbox-mirror.md).
  Read on a phone and pinned by tests (2026-11-22, `1.7.3-alpha.6`): the retry in
  [the retry section](#the-retry-ends-on-durable-state-never-on-a-count-173), the warm page in
  [chat-delivery](../services/chat-delivery-push-outbox-mirror.md).

**ONE ENTRY, ONE SEND.** `drainOutboxBackground` reads the mirror, encrypts, POSTs and only then
rewrites it, so two drains overlapping both sent the same entry - measured the same day, the
quick-reply send and the worker 5 ms apart both posted `f79aac25`, each under its own ratchet
generation. Every native read-modify-write of the mirror (the drain, after folding the journal
`enqueueOutboxMirror` appends to) holds one process lock, `OUTBOX_LOCK`, taken before
`MlsStateLock`; the second drain waits and reads the mirror the first one rewrote. The append
itself takes only the journal's lock, so a shade reply is on disk before any drain's POSTs end.

**Pinned by tests, not by a bench (reading of 2026-11-22, `1.7.3-alpha.6`).** A validated-network outage for one
app cannot be produced on a bench (a per-app deny leaves the worker unscheduled, so no run happens) and the shared dev
backend may not be made to answer 5xx, so the "several failed runs before a success" row is
`OutboxRetryTest.kt` (`twenty-five failed runs in a row never end it...`: 25 retry decisions, no `NEVER` prospect, then
a drained queue ends `DONE`); the in-front run ending its request is `a run in front ends its request`, the refused
entry beside one that can go is `a refused entry is told and does not strand the ones that can still go`, and the
refused entry adopted failed with its Retry is `outboxMirror.ownership.test.ts` (`an unsendable native line is adopted
FAILED`).

#### The outbox nudge

**THE NUDGE FOLLOWS THE MIRROR, UNDER ITS OWN ID (1.7.3).** Seen on the Mi 9T, 2026-11-21: a quick
reply queued offline was delivered by `OutboxRetryWorker`, and "Vous avez peut-etre des messages en
attente" stayed in the shade until the app opened. Every drain that left sends posted the nudge
(`maybeNotifyPendingSync`, the worker's cap) and no path withdrew it; `replyDelivered` cleared each
reply's own "not sent yet" line, and the nudge had no counterpart.

- **One decision, from durable state.** `settleOutboxNudgeLocked` is the only place the nudge is
  posted or cancelled. It runs under `OUTBOX_LOCK`, reads what is queued - the mirror and the
  journal not folded yet (`readOutboxQueuedOrNull`) - and
  applies `OutboxNudge.decide` (`push/`, pinned by `OutboxNudgeTest`): an empty mirror WITHDRAWS (an
  idempotent cancel), sends still queued KEEP what stands, an ask with sends queued POSTS, and an
  unreadable mirror withdraws nothing (`UNKNOWN`, a WARN - an unreadable file is not an empty queue).
  No timer and no "was it shown" flag.
- **Every drain withdraws, whoever drained** - the worker, a push-woken drain, the boot drain, a
  quick reply's first try: `drainOutboxBackground` settles inside the same `synchronized(OUTBOX_LOCK)`
  that rewrote the mirror. `showPendingSyncNotification` (the ask) takes the lock too and reads the
  mirror again, so a drain that emptied the queue between a caller's drain and its ask has the last
  word, in both orders. This is why the settle is INSIDE the lock, where the backlog entry had
  proposed after it: unlike `replyDelivered`, the nudge has no record and so no lock order to keep,
  and outside the lock a post and a withdrawal could land in the wrong order. Under the lock it takes
  only leaf locks: `AwaitedReplies`' own and, through the post's `callHoldsSound`,
  `RingSequencer.lock`. The retry worker that
  finds the mirror already empty (emptied by the app's own flush while its WebView ran in the
  background) settles too (`settleOutboxNudge`).
- **A withdrawal says what stood, and nothing when nothing did** (review of #3922).
  `withdrawOutboxNudge` reads the shade ONCE (`OutboxNudge.nudgeStood`): every drain that empties
  the mirror lands there - each quick reply, each read mark (`sendReadWatermark` queues and drains),
  each worker run on an empty queue - so an unconditional "withdrawn" line would be false on nearly
  all of them, and it is the line the device reading takes as evidence. One line, only when the
  nudge stood: `outbox mirror empty - nudge withdrawn (id=999)`. The cancel of 999 is unconditional
  (idempotent, and it also takes a post the read lags behind); only the line follows the read. A
  read that throws is caught and logged as an ERROR, and the cancel still runs after it. The cost is
  one `activeNotifications` binder call per drain that leaves the mirror empty.
- **A quick reply sent online is TWO queued sends, and that is expected.** `replyAnswered`
  (`CanariNotificationActionReceiver`) runs `sendReadWatermark` once the reply is delivered -
  answering is reading (product decision, 2026-08-31) - which queues a silent, durable
  `read_watermark` frame under a fresh UUID and drains it at once; its `✓ sent` line comes BEFORE
  `sendReadWatermark: queued+drained`, and no `handleReply` line names it (the second send seen on
  the 1.7.3-alpha.2 reading, 201 within a second of the reply).
- **Its own id: `FixedNotifIds.OUTBOX_NUDGE` = 999.** It shared 9998 with `MlsBackgroundWorker`'s
  foreground notice, now `FixedNotifIds.WORKER_FOREGROUND`, so a blind cancel would have taken that
  notice down. 999 is below the conversation counter's start (1000, only ever growing), so no install
  has ever persisted it for a conversation - which an id inside the counter's range could not promise,
  since an id already stored is never moved. The badge count (`countUnreadConversations`) excludes
  every `FixedNotifIds.ALL` id rather than a hand-kept list, so the nudge and the worker's notice
  (both on the messages channel) are never counted as conversations. **A behaviour change with it:**
  the new-device notice (9996) and the worker's failure notice (9997), also on the messages channel,
  each raised the launcher badge by one before 1.7.3 and no longer do. Pinned by
  `androidOutboxNudge.test.ts` and `UnreadBadgeCountTest`.
- **No nudge posted under 9998 before the update survives it, so nothing cancels 9998** (settled
  2026-11-21, from AOSP; the guard #3922 shipped for it was deleted). The claim that a pre-1.7.3
  nudge could still stand needs a mechanism that keeps a package's notifications across its own
  update, and there is none on API 28-36: every update (adb `install -r` and Play alike, both
  through `PackageInstaller` into the package manager's post-install step) sends
  `ACTION_PACKAGE_ADDED` with `EXTRA_REPLACING` to every running receiver for a package that is not
  a static shared library - `PackageManagerService.handlePackagePostInstall` (`android-9.0.0_r61`),
  `InstallPackageHelper.handlePackagePostInstall` (`android14-release`),
  `BroadcastHelper.sendPostInstallBroadcasts` (`android16-release`), with `killApp` and
  `INSTALL_DONT_KILL_APP` deciding nothing about it. `NotificationManagerService`'s
  `mPackageIntentReceiver` listens for `ACTION_PACKAGE_ADDED` and `ACTION_PACKAGE_REMOVED`; for
  either, `cancelNotifications` stays `true` (only a `PACKAGE_CHANGED` to an enabled state and the
  suspend / distraction broadcasts clear it, and `EXTRA_REPLACING` only changes `removingPackage`,
  which is passed to the listeners and the preferences, not to the cancel), and it calls
  `cancelAllNotificationsInt(MY_UID, MY_PID, pkg, null, 0, 0, ...)` - no flag spared, ongoing and
  foreground-service records included. Read identically in `android-9.0.0_r61`, `android10`
  through `android16-release` and `main`. Measured too: on the Mi 9T, a 9998 nudge standing on
  1.7.3-alpha.1 was gone after `adb install -r` of alpha.2, and the shade held no Canari
  notification at all. So no code cancels `FixedNotifIds.WORKER_FOREGROUND` BY ID
  (`androidOutboxNudge.test.ts` fails on any `cancel` of it in the service or the two workers). (Until 2026-11-21 an
  app-open sweep cancelled every messages-channel record by `sbn.id`, a standing 9998 included, and the
  platform refused that cancel while the record is a foreground-service record; the sweep is gone.)
- **Residual.** The app's own `store_outbox_mirror` rewrite does not settle the nudge: a mirror the
  WebView empties in the background leaves the nudge up until the next drain, worker run or open.
- **Read on the Mi 9T, 1.7.3-alpha.2**: the nudge goes up under 999 and leaves with the reply a
  push-woken drain delivers, the app never opened
  (backlog (entry deleted 2026-11-22, read)).

**A RESIDUE AFTER A DRAIN WAITS FOR THE NEXT TRIGGER, AND MAY WAIT A LONG TIME.** Observed on A1,
2026-08-11: a 110-message backlog drained to **3** and then stopped, with the app foregrounded,
unlocked, connected and polling `/api/presence` successfully throughout - and **zero log lines**
about those three for roughly ten minutes. One ordinary send into the same conversation cleared them
within 45 s (mirror 3 → 4 → 0), so the three were never stuck: the drain had simply run out of
triggers. Two consequences for anyone reading a residual count:

- **A non-zero mirror with no log is "nothing has happened since", not "delivery failed."** It is the
  same trap as reading the mirror at all while the FOREGROUND path is the one draining - the mirror
  is rewritten wholesale by the TS queue, so it lags. The server-side `queued_message` count for the
  group is the instrument that answers "did it leave"; during that run it climbed 55 → 162 while the
  mirror still read 110.
- The exponential backoff above did not visibly fire inside that window. Deliberately not opened as a
  Work Package: nothing was lost, and the trigger set (a send, a reconnect, a foreground, a boot) is
  what a real user generates constantly. Worth re-measuring only if a residue is ever seen to survive
  one of those events.

#### The pending-DB sweep raises its notice on real failures only (2026-11-26)

**The owner saw "Canari - Synchronisation en attente / Ouvrez l'app pour recevoir vos messages
chiffrés" often, right under a correctly decrypted message.** `MlsBackgroundWorker` posted it (and set
`mls_bg_failed`) once WorkManager's `runAttemptCount` reached 3 - the same trap the outbox worker
fell into on 2026-10-01 ([above](#background-execution)). That column counts every `Result.retry()`,
and the worker retried on runs that had failed at nothing: the app in front (deferred to the
foreground engine) and `MlsStateLock` not taken within 15 s (a push decrypting). With the minimum
backoff, three of those take about seventy seconds, so an open app - or one just opened by the tap on
the message - drew the notice. The count was checked FIRST, so the fourth run gave up without even
trying.

**Neither deferral guarded anything the work reads, so both are gone rather than reclassified.** The
worker's only job is `background.rs` `cleanup_pending_db`, an age-based prune of
`mls_pending.db`: it never fetches, decrypts or re-posts a frame (step 6 of the
[ladder](#background-mls-decrypt-ladder)), and the JNI took `mls.bin`'s bytes, the push context and
the user and device ids only to ignore them. It now takes the directory alone - the shape of iOS's
`canari_native_cleanup_pending_db` - and runs with the app in front, beside the foreground engine
that writes the same database through SQLite's own locking (WAL, 5 s busy timeout on both pools). No
message rides on the sweep, so running it in front, or not at all until the next enqueue, loses
nothing.

**A failure is typed where it happens, and only a streak of them speaks** (`push/SweepFailureLedger.kt`):

- an outcome is `Swept` or `Failed(cause)` - the native sweep answered false, the native library is
  not loaded, or it threw. `cleanup_pending_db` used to swallow both DELETEs' errors (`let _ =`), so
  "answered false" could not see the failure it exists for; they now propagate. A database without
  the table yet (no app start on this install) is read from `sqlite_master` and is a success with
  nothing to prune, never a failed DELETE.
- the streak of consecutive `Failed` runs is `mls_bg_consecutive_failures` in `canari_worker_prefs`,
  durable across work requests; a `Swept` run and `resetFailureFlag` (`MainActivity.onResume`) zero
  it. Below 3 a failure is a `Result.retry()` logged at error; the third raises the notice, sets
  `mls_bg_failed` and ends with `Result.failure()`; a request already queued that fails after the
  give-up stops without a second notice.

**What `mls_bg_failed` held back.** `CanariFirebaseMessagingService.enqueueWorkerIfHealthy` reads it
and enqueues nothing while it is set, until the next `onResume`. Since the false give-up usually
happened with the app already in front, the flag stayed set for the rest of that session and through
the next background stretch. What it blocked was the sweep only - no message delivery, no decrypt -
so its user-facing effect was the false notice alone, plus pruned rows accumulating until the app
was next opened.

Tests: `SweepFailureLedgerTest` (runs that did not fail raise nothing, three real failures raise one
notice on the third, a success resets the streak, a late request raises no second notice) and the
two `cleanup_pending_db` tests in `background.rs` (no table is a success; exhausted and expired rows
are pruned, the rest kept). The phone reading is
owed.

### Outbox mirror

Both platforms maintain an `outbox_pending.ndjson` mirror for background sends:

- TS writes to the mirror on every outbox append (`syncOutboxMirror` → `store_outbox_mirror`, a full rewrite, never an append)
- Background path reads + drains the mirror
- Preserves `silent` flag per entry
- Shared drain path: encrypt via JNI/FFI → POST `/api/mls/push/send`

The mirror is not one-way, and that is the part worth remembering. The native quick reply **appends** to it, so an entry can exist there that the TypeScript outbox has never heard of - and since `store_outbox_mirror` rewrites the file wholesale from the TS queue, the next foreground mutation would delete it. Two passes keep the two sides in step, and they are twins:

| Direction | Pass | What it does |
|---|---|---|
| native → TS, delivered | `reconcileOutboxSent` (`read_and_clear_outbox_sent`) | drains `outbox_sent.ndjson` and **deletes** the matching outbox entries |
| native → TS, undelivered | `adoptOrphanedMirrorEntries` (`read_outbox_mirror`) | **creates** an outbox entry, plus the local message, for every mirror line the TS queue does not know |

Notes on the adoption pass:

- It runs **before** `loadAndRestoreConversations`, so the adopted message is picked up by the ordinary history load and marked `pending` by `applyOutboxPendingStatuses` - there is no separate in-memory merge path to keep correct.
- `read_outbox_mirror` deliberately does **not** clear the file: the mirror stays authoritative for the background service until the next rewrite.
- The proto is decoded, not replayed opaquely, so an adopted entry becomes a first-class `text`/`reply` that the flusher re-encodes identically (same `messageId`, same `sentAt`). A `silent` entry stays `control` - sent verbatim and without a push, which is what silent means. Anything else logs and is left alone.
- A delivered send is removed from the mirror by the native drain, so an entry still present was not delivered. Should one race through, `reconcileOutboxSent` deletes it moments later; adoption is idempotent on the stable `messageId` either way.
- **No entry is queued without its row (2026-11-22).** A text or a reply is adopted ROW FIRST, ENTRY SECOND, and only once `getConversation` finds its conversation stored; otherwise the line stays native (one WARN per page life) and **the write of that conversation's row adopts it**: SQLite's `saveConversation`/`mergeConversation` announce every row (`db/conversationStored.ts`), and the outbox controller runs a pass when a waiting line names it. **A conversation this device DELETED is told apart from one not stored YET by a durable fact, never by the server's refusal (2026-11-26, owner decision of 2026-11-22):** SQLite's `deleteConversation` writes the id to `deleted_conversations`, a row written for a non-`removed` conversation clears it (`wasConversationDeleted`, optional on `IStorage`: only SQLite runs the mirror). A waiting line naming a deleted conversation is SHOWN: `mergeConversation` recreates it as a `removed` stub named "Deleted conversation" and the reply is adopted parked failed, typed `nativeRefusal: 'conversation_deleted'`, with its Delete (charter principles 1 and 2). A conversation deleted before this build left no mark, so its line still waits. The row is the ENVELOPE an own send stores (`ownRowOfQueuedText`: `serializeEnvelope(mkTextEnvelope(text, quote))`), never the raw text, so a reply keeps its quote and a JSON-looking text stays text. **Claim passes run one at a time** (`claimNativeEntries` chains the start pass, the return to the front and the row-write pass): two passes that read before either wrote re-inserted an entry a flush had sent in between. Until then the entry was queued first and the row written "best-effort": on the Mi 9T (1.7.3-alpha.6) a shade reply to a group whose Welcome this device had not yet processed had its row refused by SQLite's foreign key (`messages.conversation_id`), and the entry stayed queued alone - parked failed (the native drain had marked it unsendable on a 403), invisible and undeletable, and accused at ERROR (`is queued with no stored message`) on every page life for a day. The comment beside the write claimed the flusher would drop such an entry; it parks it. The order is safe because the mirror line is the durable record until the queue holds it: a tear between the two writes leaves the row, and the line is adopted at the next pass. An entry already left alone by an older build gets its row back from its own text in `restoreQueuedRow` (one accusing line, then nothing: the row exists). Pinned by `outboxMirror.ownership.test.ts`.
- **An unsendable line carries its cause (2026-11-22).** The Android drain writes `unsendableCause` beside the mark, typed where the answer is read (`push/UnsendableCause.kt`: `refused` for a final 4xx, `not_encryptable` for a frame the batch could not encrypt for good), and `outbox_mirror.rs` keeps it through the page's write (`NATIVE_VERDICTS`). The page adopts it as `OutboxEntry.nativeRefusal` (encrypted payload; `unrecorded` for a line an older build marked), and `terminalFailureCause` says the failure as that cause. Before, the adopted entry, parked at the 5xx bound, was logged "the server answered 5xx on 5 attempts in a row" for what was a 403. The member's Retry clears it. Pinned by `QueuedSendAnswerTest.kt` (every NEVER cause has a verdict, no other has), `outboxMirror.adopt.test.ts` and `outboxMirror.ownership.test.ts`. **The page's own parks carry theirs too (2026-11-22, `OutboxEntry.parkedCause`: `server_error` or `not_now`)**, so a parked entry read back after a start says what it really failed on; one with neither field was parked by an older build and says so. **A park is accused once**: the adoption (native) or the park itself (page) logs it at ERROR; every later start finds it already terminal and says only `N parked entries carried forward`, at log level.

#### The drain is a BATCH, and every part of its shape is load-bearing (WP-ANR-1, 2026-08-11)

The drain used to call the single-message native entry point once per queued message. Each call
re-read `mls.bin`, CBOR-decoded the entire OpenMLS keystore, encrypted one message, re-serialised
the whole keystore and wrote it back - `O(N x |mls.bin|)` on a 2.7 MB file, inside the **60 s the OS
allows a `goAsync()` BroadcastReceiver**. With the per-byte decode below multiplying it, that is
what ANRed the app from `CanariBootReceiver`, which fires after every Play Store update.

`send_messages_background_with_key` (`src-tauri/src/mobile/background.rs`) is now the one entry
point on both platforms - `nativeSendMessagesBackground` on Android,
`canari_native_send_messages_background` on iOS - and the platform loops only POST. Four properties,
each of which a plausible-looking implementation gets wrong:

| Property | Why it is not optional |
|---|---|
| **One load, one save** | The whole point: `O(\|mls.bin\| + N)` instead of `O(N x \|mls.bin\|)`. |
| **The save precedes any returned ciphertext** | A frame handed to the caller **is** a frame the caller POSTs. Returning one whose ratchet advance is not yet durable is exactly WP-LOSS-1: the sender rewinds and the peer can never decrypt what follows. A save failure therefore discards the entire batch. `one_load_and_one_save_cover_every_advance_in_the_batch` proves it by sending a further message from the *reloaded* file and having the peer decrypt it - a save that persisted only the first advance fails there and nowhere else. |
| **The batch is capped (`DRAIN_MAX_BATCH` / `kCanariDrainMaxBatch`, 100)** | The cap is on the ENCRYPT, not on the POST. Encrypting consumes a generation whether or not the frame is ever sent, so encrypting a backlog the drain has no time to deliver runs this sender ahead of the peer - eventually past OpenMLS's maximum forward distance, which is `GenerationTooFarAhead` and **no retry repairs it**. The surplus is not touched at all. |
| **Per-entry failures are isolated** | One group not yet joined on this device (`GroupNotFound`) must not strand the rest of the backlog. Each entry gets its own result; the id is echoed so a caller cannot mis-zip its own list. |

Two bounds sit on top of the POST loop, and they are different in kind. `DRAIN_POST_BUDGET_MS`
(35 s) is the safety net for a slow network: it leaves already-encrypted frames unsent, so it is the
abnormal exit, not the normal one - the cap above is what makes the normal case fit. And the mirror
is rewritten every `DRAIN_CHECKPOINT_EVERY` (25) deliveries rather than only at the end, because the
mirror is the *only* record of what is still owed: between two rewrites, a hard kill re-sends
everything already delivered. That bounds the duplicate window instead of letting it be the whole
backlog.

The shared logic is host-testable: `mod mobile` is gated on `any(android, ios, test)`, so
`cargo test` in `src-tauri` runs the batch tests (and the `proto_fields` tests, which were
device-only before) without a device build.

##### Measured on hardware, 2026-08-11

`adb install -r` over a device with a 110-line outbox mirror **is** the reproduction - nothing else
triggers `MY_PACKAGE_REPLACED`, and there is no gesture for it. The run went offline first (radios
disabled with `svc wifi/data disable`), which costs nothing: `drainOutboxBackground` calls
`encryptQueuedMessages` for the whole batch *before* the first POST and without consulting
connectivity, so the expensive half runs identically and only the POSTs then fail - the messages
stay queued, which is the outbox behaving as designed.

| Measurement | Before | This run |
|---|---|---|
| Receiver window, `onReceive` → `drainPendingOutbox: done` | **58.6 s** against a 60 s deadline | **2 331 ms** |
| The encrypt phase alone, 100 messages | - | **216 ms** (15:35:42.278 → .494) |
| MLS keystore loads for 100 encrypts | 100 | **1** (2 `MlsDeviceKeyStore.retrieve` for the whole process) |
| ANR lines | the user seeing "Canari ne repond pas" | **0** |

**The wall clock alone would not have earned the verdict.** A drain that gave up before encrypting -
offline, that is a plausible implementation - would also finish in 2 s, and the check as first
written could not tell the two apart. What settles it is the mechanism in the log: 100
`PrivateMessage::try_from_authenticated_content` and 100 *distinct* ratchet generations, against a
single keystore load. That is the `O(|mls.bin| + N)` shape, observed rather than assumed.

**The verdict is asymmetric, and saying so is the point.** This installed a DEBUG build over a debug
build, and debug measured ~10x release on the same fixture. A PASS here is therefore *stronger* than
a release pass - if the slow build clears the deadline, the fast one does a fortiori. A FAIL would
have been INCONCLUSIVE, and interpreting it would have needed a release build, which costs an
uninstall and therefore that phone's identity and history.

### Keyboard media (Android)

`KeyboardMediaBridge.kt` intercepts `InputConnection.commitContent` to handle GIF/sticker commits from the soft keyboard. Dispatches `canari-keyboard-media` DOM events routed by ONE dispatcher (`utils/keyboardMedia.ts`) to the focused composer, or refused with a toast → through the normal media pipeline. Its one hook is in the vendored wry template, not in `generated/`, which every Android build rewrites - the hook was lost that way for four months ([chat](modules/chat-thread-gestures.md)).

### OIDC login opens a dedicated in-app browser session (WP-OIDC-TAB-1, Android shipped and verified 2026-08-08; iOS verified on hardware 2026-08-27)

`startOidcLogin()` (`auth.ts`) used to open the Authentik login with `openUrl` from `tauri-plugin-opener` on every mobile platform - a plain `ACTION_VIEW` launch. On Android this left the browser tab behind after login: `openUrl` opens in a task with no relationship to the app's own, so once the `fr.emse.canari://callback` deep link brought the app back to the foreground, nothing on either side could close the tab it left sitting on Authentik's last page.

The fix is `tauri-plugin-customtabs` (`frontend/src-tauri/plugins/tauri-plugin-customtabs/`), a mobile plugin (one command, `open_custom_tab`) that opens the URL via `androidx.browser.customtabs.CustomTabsIntent` on Android. A Custom Tab shares the **launching app's own task**, which is what lets the OS close it automatically the instant that task's activity resumes - confirmed live via `adb shell dumpsys activity activities`: the tab's `ActivityRecord` shared the app's task id right after `startOidcLogin()`, and was gone from that task's history entirely the moment the deep link returned. `auth.ts` now branches on `isMobileTauriRuntime()` for both platforms - iOS no longer keeps the plain `openUrl` launch.

**iOS side (built, not yet run on a device or simulator - this repo has never done that for any iOS build, see the device-verification ladder in CLAUDE.md).** `ios/Sources/CustomTabsPlugin.swift` presents the same URL in an `ASWebAuthenticationSession` instead, following `patches/tauri-plugin-keystore`'s `ios/` structure exactly (`Package.swift`, `Sources/`, `@_cdecl("init_plugin_customtabs")`). The one thing that is NOT a straight mirror of Android and needs checking first on hardware: `ASWebAuthenticationSession` intercepts its `callbackURLScheme` redirect itself, bypassing the app's normal URL-opening delegate entirely - so it would never reach `tauri-plugin-deep-link`'s `onOpenUrl` listener the way Android's intent-filter callback does. The plugin works around this by re-opening the callback URL via `UIApplication.shared.open(_:)`: since `fr.emse.canari://` is this app's own registered scheme, that call is expected to route straight back into the same app-delegate path the Android deep link already uses, keeping `hooks.client.ts` and everything downstream of it (the `/auth/callback` exchange) unchanged and shared between platforms. **VERIFIED ON HARDWARE 2026-08-27** (iPhone, iOS 18.7, against production): the `ASWebAuthenticationSession` presented, the redirect was intercepted, the self-reinvocation routed back into the app, and `/auth/callback` ran - the login failed one step later, in a server's CORS allowlist, which is a different defect entirely ([below](#the-ios-login-that-died-in-a-cors-allowlist)). Nothing in this plugin needed changing.

**A Custom Tab is pinned to a provider (2026-12-13).** `CustomTabsIntent.launchUrl` alone hands the intent to the OS default browser, and a default without a Custom Tabs service (LineageOS Jelly on the Mi 9T) opened sign-in, sign-out and the Lydia payer page in the external browser although Chrome was installed. The plugin now lists the packages answering `android.support.customtabs.action.CustomTabsService` and calls `intent.setPackage` with `chooseCustomTabsProvider` (`java/pure/CustomTabsProviderChoice.kt`, JVM-tested): the default browser if it is a provider, else Chrome (stable, then channels), else the first listed. A provider that also resolves an https VIEW is PREFERRED, but never required: on the Mi 9T (`1.10.2-alpha.2`) Chrome listed its service while no https VIEW resolved to it, so a hard filter emptied the list and the tab opened in Jelly; with an empty intersection the choice is made among all the providers in the same order, and the log names the rule (`custom tab pinned to <pkg> (<rule>)`); the system chooser (package `android`) counts as no default browser. The plugin manifest carries the `<queries>` entries Android 11+ needs (the Custom Tabs service action and https VIEW + BROWSABLE, pinned by `customTabsPluginManifest.test.ts`), which is a package-visibility change: every https handler installed becomes visible to the app. With no provider the external browser still opens, logged at ERROR level (it is the degradation itself) with the default package; an `ActivityNotFoundException` on the pinned launch is logged at error level too, then rejected. The URL gates are unchanged.

**The command answers how the browser ENDED, typed (2026-11-04).** `open_custom_tab` resolves with `{ outcome }` - `completed` (iOS: the session caught the callback and re-dispatched it), `cancelled` (iOS: the user closed the sheet, or answered "Annuler" on the consent alert), `handedOff` (Android: the tab is an activity the OS owns, whose end IS the app's foreground edge) - and REJECTS on a failure (`start()` refused, any session error other than `canceledLogin`). `CustomTabOutcome` in the plugin's `src/models.rs` is the one definition; Rust deserialises the native answer into it, `parseCustomTabOutcome` (`customTabsCommands.ts`) types it for the page, and the Rust command awaits it with `run_mobile_plugin_async` so a sheet held open for minutes pins no runtime worker. **Why:** the iOS plugin used to resolve on PRESENTATION and drop a cancellation; an in-app sheet raises no visibility, focus or foreground edge, so `LoginPage.svelte` kept its button on "Redirection..." until the app was killed (iPhone 12, `1.6.3-alpha.7`). The page now releases the form on `cancelled` (`settleLoginStart`, pinned by `LoginPage.cancelledSheet.svelte.test.ts`) and keeps it busy on every other outcome. A second `openCustomTab` while a sheet is up answers the earlier invoke `cancelled` and cancels its session, so each invoke settles exactly once. The sign-out's end-session does NOT await the outcome: the app goes to `/login` behind the sheet, as before, and the outcome is only logged. Owed on the iPhone: check SC in [device-verification](../device-verification.md).

**Why this needed a real plugin and not a few lines of Rust JNI.** This app already has a working Rust → Kotlin JNI call (`flush_webview_cookies` in `commands/cookies.rs`, calling `CookieManager.getInstance()`/`.flush()`), and its own comment explains exactly why that pattern does not generalise: a JNI-attached native thread has no Java frames on its stack, so `FindClass` only reaches boot-classpath **framework** classes. `android.webkit.CookieManager` is one; `androidx.browser.customtabs.CustomTabsIntent` (bundled into the APK's own dex, like `MainActivity` itself) is not, and would fail to resolve the same way calling into `MainActivity` directly would. Tauri's own plugin-invocation mechanism (`@TauriPlugin`, `Plugin(activity)`) runs Kotlin code with the correct classloader context for exactly this reason, which is why the fix is a full (if minimal) mobile plugin, following `patches/tauri-plugin-keystore`'s structure - `Cargo.toml`/`build.rs`/`src/mobile.rs` on the Rust side, `CustomTabsPlugin.kt` + a Gradle module on the Android side - rather than extending the raw-JNI pattern.

**A modal's focused field is revealed again once its overlay stops moving (iPhone 12, 2026-10-15).**
`[data-keyboard-aware-overlay]` animates its height for 180 ms, and the reveal after a keyboard rise
runs one frame after the resize - into a scrollport still shrinking. In the PIN change dialog the
focused field then settled half under the footer's submit button, and a tap where the next field
stood submitted the form; the iOS keyboard drops and rises between two fields, so every move paid
it. `initKeyboardViewport` redoes the reveal on the overlay's `transitionend` for `height`
(`overlaySettledAroundFocus`). Read on v1.2.9-alpha.4: the focused field was then in view, but the
NEXT one (the confirm field) stood cut under the button and was reachable only after blurring.

**Inside a keyboard-aware overlay every field carries the room for the NEXT one (v1.2.9-alpha.4).**
The reveal stays `nearest`, which puts the field on the bottom edge of a scrollport the keyboard
made short - exactly where the next field is cut. A `scroll-margin-block-end: 6.5rem` on every
field inside `[data-keyboard-aware-overlay]` (`app.css`; one label and one field box) is honoured
by `nearest`, so the reveal stops with the next field still in view. A centred reveal was refused
in review: the reveal runs on every focus, overlay `transitionend` and viewport resize, so it would
jump the modal on a tap on a field already in view and snap back a hand-scrolled body on a QuickType
resize. The reveal never animates under `prefers-reduced-motion` (`revealBehavior`).

**A footer edge is opt-in.** `Modal`'s `footerEdge` (`border-t`, `pt-3`) is for a form that
overflows once the keyboard is up - the PIN change passes it, so the confirm field's cut ends at a
line rather than against the submit button. A one-line confirmation gets no line. The PIN gate,
a lock screen with no frame, gives its own footer `pt-3` and no line: the keypad cut by the
scrollport ends 12 px above "Deverrouiller", where rows 7-9 read as covered by it at the largest
text size. Owed one reading on the iPhone: the PIN change with the keyboard up, the PIN gate at the
largest size.

`keyboardViewport.svelte.ts` pins the shell to the visual viewport while the keyboard is up:

```
--app-viewport-height: <visualViewport.height>px
```

**That height is the whole visual viewport, and the shell does not start at its top.** An ancestor
carries the status-bar inset, so on A1 (Pixel-class, 411x914 CSS, `devicePixelRatio` 2.625) the
shell begins at y=51 and is then made 571.81 px tall - bottom at 623, i.e. **51 px underneath the
keyboard**. Everything anchored to the shell's bottom goes with it, and the composer footer
(`position: absolute; bottom: 0`, height 78) is the one the user notices: they are typing into a
box the keyboard covers.

Measured on device 2026-08-06, keyboard open:

| | value |
|---|---|
| `window.innerHeight` | 914 (the layout viewport does **not** shrink here) |
| `visualViewport.height` | 571.81 |
| `--app-viewport-height` | 571.81px |
| `--keyboard-inset-bottom` | 342.19px |
| `--keyboard-layout-inset-bottom` | **0px** |
| `.app-layout` rect | top 51, bottom 623, height 571.81 |
| composer footer rect | top 545, bottom 623 |

The invariant to restore is `shell bottom <= visual viewport bottom`: the pinned height is the space
below the shell's own top, not the viewport's full height.

**First attempt (same day) was wrong and was reverted.** It fixed `computeSnapshot` to subtract a
new `shellTop` measurement (`.app-layout`'s own `getBoundingClientRect().top`) from
`--app-viewport-height`, on the reasoning that the var should already be "the space below the
shell's own top" at the source, rather than patching every CSS consumer with its own
`- env(safe-area-inset-top)` the way the desktop `AppSidebar` already does. That reasoning was
right for `.app-layout` **considered alone** and wrong for the system as a whole: `.app-layout`'s
own ancestor chain - `routes/+layout.svelte`'s `h-(--app-viewport-height,100dvh)` wrapper,
whose `padding-top: env(safe-area-inset-top)` **already** reduces its content box by the same
inset, unconditionally, whether or not the keyboard is open - was *already* correctly shrunk by
that same variable. Subtracting the inset a second time, inside the variable itself, meant
`.app-layout` (still separately pinned to `height: var(--app-viewport-height)` via
`html.keyboard-open .app-layout {...}`) ended up **shorter than its own already-shrunk immediate
parent** by exactly the inset amount - a gap of that size opened between the shell's real bottom
and the keyboard, revealing the page background behind it (a visibly different color, which is
what caught this on re-test: the user's screenshot showed a lavender strip above the keyboard that
had no business being there).

Measured live over CDP (`tools/cross-client-harness/cdp.mjs`, `adb forward tcp:9222
localabstract:webview_devtools_remote_<pid>`) on a Xiaomi/HyperOS phone, keyboard open, WITH the
first (wrong) fix applied:

| element | rect | note |
|---|---|---|
| `.app-layout` | top 0, bottom 495, height 495 | `--app-viewport-height` = 495px (534 vvHeight - 39 shellTop) |
| its immediate parent (`page-scroll-wrap`) | top 39, bottom 495, height 456 | sized from the OUTER ancestor's content box: 495 (outer height, same var) - 39 (outer's own padding-top) |
| visible viewport bottom | 534 (`offsetTop 0 + vvHeight 534`) | |

`.app-layout` (495 tall) was **taller** than the box it sits inside (456 tall) by exactly 39 -
the double-subtracted inset - and the browser scrolled the (nominally `overflow:hidden`,
`page-scroll-wrap:has(.app-layout)`-gated) container to its far scroll position to keep the
focused composer in view, revealing the 39px sliver of empty space above `.app-layout`'s
now-too-tall box instead of clipping it.

**The real fix (2026-08-07) deletes the redundant CSS rule instead**:

```diff
- html.keyboard-open .app-layout {
-   height: var(--app-viewport-height, 100dvh);
- }
```

`.app-layout` was never supposed to re-consume `--app-viewport-height` independently of its
parent chain - every intermediate layer between the outer ancestor and `.app-layout` (`flex-1`,
`absolute inset-0`, `height: 100%`) is a pure proportional fill, so once the OUTER ancestor shrinks
(which it already did, unconditionally, before any of today's changes), the shrink cascades down
correctly on its own with the inset subtracted exactly ONCE, at the top. `computeSnapshot` is back
to its original, simpler `viewportHeight: m.vvHeight` - the `shellTop` field, `readShellTop()`, and
the tests pinning them were all removed along with it. Re-measured live after the fix, same device,
keyboard open: `.app-layout` rect = `{top: 39, bottom: 534, height: 495}` - bottom lands exactly on
the visible viewport's bottom (534), matching the composer footer's own rect. Confirmed visually by
the user afterward.

**A second, independent bug found in the same investigation: the phone's system nav bar had NO
reserved gap at all when the keyboard was closed.** `MainActivity.kt` never called
`enableEdgeToEdge()`. Targeting `compileSdk`/`targetSdk` 36 means Android 15+ *enforces*
edge-to-edge regardless of app code, but that enforcement is OS-version-gated and, on this
Xiaomi/HyperOS device (Android 16), the WebView still reported `env(safe-area-inset-bottom)` as
`0px` with the keyboard closed - measured directly via CDP, not inferred. Since this app's CSS
assumes edge-to-edge pervasively already (`env(safe-area-inset-top)` padding on the root layout,
`env(safe-area-inset-bottom)` on the composer footer, on `LoginForm`, `Sidebar`, `CallOverlay`,
`MediaLightbox`, `PdfViewerModal`, and more), the fix is to stop depending on OS-enforced defaults
and just call `enableEdgeToEdge()` explicitly in `onCreate` (before `super.onCreate`, same
ordering constraint as `installSplashScreen()`). Re-measured after the fix: `env(safe-area-inset-
bottom)` = `16px` with the keyboard closed on the same device - a real, non-zero gap above the nav
bar for the first time.

A third, smaller bug rode along in `app.css`: the composer footer's own bottom-padding floor was
`max(0.75rem, env(safe-area-inset-bottom))` with the keyboard closed but `max(0.5rem, ...)` with it
open - two different `git blame`d origins, no comment or rationale anywhere, the keyboard-open one
introduced by a commit literally titled "fix a lot of things". Combined with `env(safe-area-inset-
bottom)` collapsing to `0px` whenever the keyboard is open (confirmed live: the gesture-bar inset
doesn't exist once the keyboard covers that area), the composer's reserved space genuinely differed
between the two states - 12px vs 8px - which read as "the space below the input keeps changing."
Unified to `0.75rem` in both states (`.chat-composer-footer`, `.keyboard-open .chat-composer-footer`,
and their `.mobile-convo-open` mirrors) so the reserved space does not visibly shrink just because
the keyboard opened.

The same investigation also found a fourth, independent bug in `app.css`'s `.chat-messages-scroll`
padding: `--chat-composer-height` (the composer footer's real `offsetHeight`, via `ResizeObserver`
in `ChatComposer.svelte`) already includes the footer's own `env(safe-area-inset-bottom)` padding,
but the base rule and the `.keyboard-open` rule both added it a second time on top - only the
`.mobile-convo-open` rule had it right, and it lost to `.keyboard-open` by CSS source order
whenever both classes were active (mobile chat + keyboard open) - exactly the state a phone is in
while typing. Fixed by dropping the redundant addition from both rules; the guessed fallback
constants used only while the var is unset keep their own `env()` addition, since a fallback never
included it in the first place.

Two other things the measurement settles, both worth keeping:

- **`layoutInsetBottom` is dead on this path.** `computeSnapshot` sets it only when
  `isOpen && !layoutShrunk`, and `layoutShrunk` is true as soon as `winH - vvHeight > threshold*0.35`
  - which is precisely what "the keyboard opened without resizing the window" looks like. So
  `--keyboard-layout-inset-bottom` reads 0 exactly when it is needed. Whether that is the same
  defect or a second one is not established; do not assume.
- **How to reach it:** tap the composer (renders correctly), press HOME, return to the app. The
  keyboard comes back and the shell is never re-laid-out for it. A pure `focus()` from script
  reaches a different broken state - a large gap between the content and the keyboard - so the
  variable is mis-set in both directions and the repro that matters is the ordinary gesture.

### The release build's shape, and what Google Play's analysis asked of it

Play's pre-launch analysis listed four recommendations on 2026-08-26. Two were already answered, one
was a real defect (the avatar decode above), one was a missing line. **The value of writing this down
is knowing which parts of that list will never clear**, so nobody spends a session on them again.

**Answered already: edge-to-edge.** `enableEdgeToEdge()`, `viewport-fit=cover` and 46
`env(safe-area-inset-*)` declarations, all above. Play's advisory goes to every `targetSdk >= 35`
app; its static analysis cannot see CSS. `androidWindowLayout.test.ts` now asserts the call, which
nothing did before - and it lives in `gen/android`, which a Tauri upgrade regenerates from a
template.

**Will never clear: the deprecated window APIs.** Play names three call sites for
`setStatusBarColor` / `setNavigationBarColor` / `LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES` and not
one of them is ours.

- `androidx.activity`'s `EdgeToEdgeApi23/26/29` and `EdgeToEdgeApi28`, reached **by
  `enableEdgeToEdge()` itself** - the call Play's own first recommendation asks for. Checked against
  the 1.13.0 sources rather than assumed: unchanged, `@Suppress("DEPRECATION")`-ed, and even the new
  `EdgeToEdgeApi35` sets `statusBarColor = TRANSPARENT`. **No upgrade silences it**, and `minSdk` 28
  means those branches genuinely run on Android 9-14.
- `com.google.android.gms.common.images`, from play-services-base by way of Firebase.
- `MaterialDatePicker`, which WAS ours to remove.

**`com.google.android.material` is out of the APK, and dropping our own line would not have done
it.** Eight modules declared it - six Tauri plugins from the cargo registry, the two local patched
ones, and this app - and NOT ONE Kotlin file in any of them names a class from it; it is
plugin-template boilerplate. Its only real use here was the `Theme.MaterialComponents.DayNight.NoActionBar`
parent, now `Theme.AppCompat.DayNight.NoActionBar` (`WryActivity` extends `AppCompatActivity`, which
asks for nothing more). Removing the `implementation` line alone would have resolved the plugins'
1.7.0 instead and kept the library, `MaterialDatePicker` included, so `app/build.gradle.kts` also
excludes the module from every configuration. **The exclusion is an assertion that it is unused, not
a workaround for a conflict** - and the thing that makes it safe to state is the grep above, not the
build, since the plugin modules compile against their own declaration either way.

**Resource shrinking was off, and the flag that tunes it had been on the whole time.**
`android.r8.optimizedResourceShrinking=true` sat in `gradle.properties` doing nothing, because
`isShrinkResources` was never set - so R8 kept every resource, and therefore every class reachable
from one, which is how an unused UI library stayed in the DEX. Now set on the release build type.
Safe mode is the default, so a resource named through `Resources.getIdentifier` would still be kept;
there is no such lookup anywhere in this app, and no `R.layout` reference either, which is why
`activity_main.xml` - a `<merge>` whose own comment says it is not rendered - goes with it.

**`windowBackground` had never been set.** `onWebViewCreate` makes the WebView transparent on
purpose so the Activity background shows through while SvelteKit hydrates - that is the
startup-flash fix - but the theme declared no background, so what showed through was the parent
theme's grey `colorBackground`, while `app_background` sat defined in `values` and `values-night` and
referenced by nothing. It is now the theme's `android:windowBackground`, which is also what the
Android 12+ system splash paints behind the icon. `values-night/themes.xml` is deleted rather than
updated: `@color/app_background` already resolves per configuration, so the second copy of the style
said nothing.

`androidPlayRecommendations.test.ts` holds the actionable half - the two Gradle facts, the theme
parent, the icon size and every `BitmapFactory` call having options. **What it cannot hold is whether
the shrunk APK still works**, since the debug build type never minifies: that is
[device-verification check R](../device-checks-release.md#check-r---release-r8-shrunk-apk-still-behaves).

### The release names its ABIs, and a 32-bit phone was lost without a word (2026-11-21)

A Galaxy A11 (`a11q`, 32-bit userspace) could neither find the app on Play nor install the APK. Play
Console's device catalogue said, for the internal and production tracks alike, *"required ABI not
supported: arm64-v8a"*. Measured on the v1.7.2 assets: the AAB and the APK each held ONE native
library, `lib/arm64-v8a/libmines_app_lib.so`. The Gradle side was never the cause (`RustPlugin.kt`
lists four ABIs, `minSdk` is 28): `tauri android build` with no `--target` compiled `aarch64` only,
and Gradle logged `There are no .so files available to package in the APK for armeabi-v7a, x86,
x86_64`, an Info line nobody reads.

**The fix is in two parts.** `android.yml` names its targets (`--target aarch64 armv7`) on both the
AAB and the APK command, and a step after "Locate build outputs" reads both artifacts and FAILS when
`lib/arm64-v8a/` or `lib/armeabi-v7a/` holds no `libmines_app_lib.so`. `x86` and `x86_64` are left
out on purpose: emulators only, and each ABI costs build time and bundle size. The `armv7` target was
compiled locally in debug (NDK 28, 2 minutes) before the change; a release build and a run on a
32-bit phone are still owed: the first pre-release carrying this change is the reading.

### Play's Q3-2026 quality requirements, measured against this app

A second Google Play mail, the same day as the pre-launch analysis, announced two requirements with
their own enforcement dates. Three of the four thresholds are measured by Play from field data, not
by anything here, so what follows is where this app STANDS, and the one place it did not stand at all.

| Requirement | Threshold | Enforced | Where this app is |
| --- | --- | --- | --- |
| Dynamic memory | anon RSS + swap, 28-day P90, 2 GB foreground on a 4 GB device | Feb 2027 | **readable, still empty**: `anonRssAndSwapMemoryUsageMetricSet` carries P50-P99 with an `appState` dimension, and [the vitals watch](../../../tools/play-vitals/README.md) queries it. No rows yet - too few installs for Play to report a distribution |
| Bitmap memory | > 200 MB backgrounded, > 400 MB cached | Feb 2027 | **bounded by construction**, see below - and now also *observable*, via `bitmapMemoryUsageMetricSet` in [the vitals watch](../../../tools/play-vitals/README.md) |
| Code optimization | >= 25% across obfuscation, optimization and shrinking, for apps over 10 MB of DEX | Feb 2027 | **out of scope by size**: the release DEX is 2.83 MB. Minified and shrunk anyway |
| Zero-Tap Sign-In restoration | Restore Credentials API, apps with any sign-in | Apr 2027 | **BUILT 2026-10-18, owed a device reading before any stable** - [account-restore](../account-restore.md) |

**The bitmap threshold is answered by the shape of the code, not by a measurement.** Every
`Bitmap` in the Android app is allocated in `CanariFirebaseMessagingService`, and there are exactly
three producers: `decodeSampled`, which every `BitmapFactory` call now routes through;
`circleCrop`, which allocates one `target x target` ARGB_8888 where `target` is
`notification_large_icon_width`; and `generateInitialsBitmap` at a fixed 96 px. The peak is one
sampled source plus one target-sized copy - hundreds of kilobytes, three orders of magnitude under
the backgrounded threshold, and it is the FCM service process that would have paid for it.

**The migration requirement found a hole that had always been open.** The app has always meant to
refuse both extraction channels, and `res/xml/data_extraction_rules.xml` says so in full - `exclude
domain="root"` under both `<cloud-backup>` and `<device-transfer>`. It was referenced by nothing.
Its own header comment claimed the manifest referenced it; the manifest's header, in as many words,
listed `dataExtractionRules` among the attributes never to restore, on the grounds of a merge
conflict. So the file described a policy, the manifest forbade wiring it up, and each read as if the
other had it covered.

That gap is not equivalent to `allowBackup="false"`. That attribute is deprecated from Android 12,
and Google's own documentation says that on some manufacturers it disables cloud backup **without**
disabling device-to-device transfer; and where no `<device-transfer>` section is declared, that mode
is *fully enabled* for everything outside `cache` and `no-backup`. With minSdk 28 and targetSdk 36,
almost every install is on the side where the attribute does not reach. So both are kept: the
attribute covers API 28-30, the rules file covers 31 and up, and `tools:replace` names both - which
is all the merge conflict ever needed.

**What a transfer would have carried is worse than a leak, it is a broken install.** Keystore
material is non-exportable by construction, so a migrated app would arrive holding this device's MLS
state without the key that seals it. The product already has the right answer for a new phone: enrol
as a new MLS client and be re-invited, which is what `frontend/src/lib/backup.ts` implements and
what a restore onto a different device already reports as `lifecycle: 'pending'`.

**The instrument that found it was the resource shrinker turned on an hour earlier.** It reported
`xml:data_extraction_rules is not reachable` and dropped the file from the APK. It now reports
`reachable from AndroidManifest.xml`, and the file ships. That is worth keeping in mind for its own
sake: a shrinker's reachability report is a list of everything the app declares and never consults.


## Shared native code

Rust FFI functions shared across both platforms via `frontend/src-tauri/src/mobile/`:

| Module | Purpose |
|---|---|
| `background.rs` | Background message decrypt, media decrypt, outbox drain |
| `proto_fields.rs` | Minimal protobuf encoder (no TS runtime in background) |
| `*_ffi.rs` | Platform-specific FFI exports (JNI for Android, C-ABI for iOS) |

Key FFI functions:
- `nativeDecryptMessage` / `canari_native_decrypt_message` - MLS decrypt in background
- `nativeDecryptMedia` / `canari_native_decrypt_media` - Media blob decrypt
- `nativeBuildTextMessageProto` / `canari_native_build_text_message_proto` - Reply proto encoder
- `nativeBuildReadWatermarkProto` / `canari_native_build_read_watermark_proto` - Read-watermark proto encoder

## Acknowledging a conversation from the notification shade

**"Marquer comme lu" and a quick REPLY are the same acknowledgement** - a user who answered a
conversation has read it (product decision, 2026-08-31). Both call one function on each platform
(`sendReadWatermark` in `CanariNotificationActionReceiver.kt`, `CanariSendReadWatermark` in
`canari_push.mm`), so neither can drift into its own idea of what reading means.

### A salon: Mark as read only, and why Reply is not offered (decided 2026-10-10, Android)

A salon notification (`channel_<id>`) carries **Mark as read** and no Reply. Marking read is server-authoritative, so it is one PushSecret call (`CanariFirebaseMessagingService.postChannelRead` -> chat-delivery `POST /api/mls/push/channel-read` -> social-service, mechanism on [social-service](../services/social-service.md)); the local banner is cleared first, and the action is offered only when the notification holds the message's server instant (`ChannelReadMark.offered`, JVM-tested). **And only when the banner SHOWS the message (2026-10-14)**: the action moves the salon's "Lu par" receipt, which is kept on the shade because the reader read the message there, so a BLIND banner ("Nouveau message", no seed or no ciphertext or a refused decryption) offers nothing - `postChannelNotification` passes `showsMessage` only where the body is the decrypted text, and a blind line redrawn with its plaintext offers it again ([read-receipt-privacy](../read-receipt-privacy.md)). **Reply is not built, by decision**: a salon send is not a plain POST but an end-to-end encrypted message sealed under a Graine session (a signed v2 frame, [channel-encryption](../protocols/channel-encryption.md)), and the broadcast receiver holds neither the signing key nor the session. Building it means a native Graine sealing path in the JNI layer plus a PushSecret send route in the delivery service - a package of its own. **iOS has neither half**: the NSE category actions run in no gate of this repo, so they wait for a hand on an iPhone ([backlog](../backlog.md)).

### The instant is carried, never looked up

The frame is `AppMessage{ system: SystemMsg{ event: "read_watermark", data: {"at"} } }`, built by
`build_read_watermark_app_message` (`proto_fields.rs`) and reached through
`nativeBuildReadWatermarkProto` / `canari_native_build_read_watermark_proto`. `at` comes from the
notification's own intent - `EXTRA_SENT_AT` on Android, `userInfo["sentAt"]` on iOS - stamped when
the notification was posted, from the decrypted message's `sentAt`.

That is the whole correction. Until 2026-08-31 the action built a `read_receipt` naming message
**ids**, and got them from `fcm_message_cache.ndjson` - a file `consumeFcmCache()` CLEARS at every
app boot. Once the app had been opened after a notification arrived, the list was empty and the
action sent **nothing**, silently, because an empty list is indistinguishable from a conversation
with nothing to acknowledge. A fact the notification already holds must not be re-derived from a
cache written for another purpose and outliving nothing.

`at` is also never this device's clock. Watermarks merge by `max` across devices, so a phone running
fast would mark future messages read permanently and unfixably - the rule `watermarkAfterReading`
(`readState.ts`) states for the foreground path, holding identically here. `at <= 0` means "this
notification predates the extra": the action says nothing rather than inventing something. Since
`extract_full_message_info` always emits a `sentAt` key (0 when the proto carries none), the
`sentAt`-defaults-to-now branches in both platforms' decrypt-result parsers are unreachable from
here.

### Two destinations, because the frame only reaches the other side

| Destination | Carrier | What it fixes |
| --- | --- | --- |
| peers, and our own other devices | the outbox entry (`silent`, `durable`), drained in the background | their badge, their read ticks |
| **this** device's own database | `read_watermarks.ndjson`, merged at the next login | the badge on the phone the user is holding |

The second half is easy to lose and was: the control frame goes out to the group, and MLS does not
echo it back to its sender, so nothing told this device's conversation row. The user acknowledged a
conversation from the shade, opened the app, and found it unread - which reads exactly like the
action having done nothing at all.

`read_watermarks.ndjson` is one line per conversation (`{"groupId", "at"}`), collapsed on write
keeping the larger `at`, which bounds it by the number of conversations rather than by a cap that
could drop the very entry it was written for. `read_and_clear_read_watermarks` (`push.rs`) reads and
DELETES it; `consumeNativeReadWatermarks` (`readWatermarkCache.ts`) merges it at login, after
`consumeFcmCache` so the messages it covers are already in memory, and recomputes `unreadCount`
FROM the merged watermark rather than writing a count beside it.

The receiving side still accepts the legacy `read_receipt` and converts it through
`watermarkAfterReading` - that shim is for clients older than this change, and is dated in
[legacy-compatibility](../legacy-compatibility.md). Nothing in this repo sends one any more.

### A message the shade already answered is never announced again (2026-10-01)

**Measured on a Mi 9T:** a reply from the shade went out (`201`), and 2.5 s later the same message
came back as a fresh notification without the reply line. Three facts lined up. The incoming row is
not ACKed by the push path - by design, the engine that processes it on the next connection ACKs it,
so the 201 of the reply has nothing to do with it. The PAUSED socket was not closed: the pause sent
`disconnect`, the gateway stopped reading (`handle_disconnect(...); break`), the client kept the
socket and its heartbeat, and after four unanswered pings the zombie watchdog reconnected a
backgrounded app, which pulled that row. And nothing on the notifying side knew it had been read:
the watermark file was merged at login only.

Each fact is now answered where it lives, by durable state rather than a clock:

- **a paused socket does not exist** - `pauseConnectionImpl` calls `IMlsService.pauseSocket`
  (frame, then release with no disconnect callback), and the session's pause flag refuses every
  reconnect request (`online`, the service's own hook) until the foreground `resumeConnectionImpl`.
  **The frame is the probe (2026-10-08):** the Tauri socket the OS closed under a backgrounding app
  delivers no `Close`, but its `send` rejects and the plugin has already dropped it, so
  `disconnect()` could only answer "Trying to work with closed connection" - a `console.warn` on every
  background (Mi 9T, 2026-10-06). The native disconnect now follows an ACCEPTED frame only; a refused
  one is logged at `log` level as "already closed natively";
- **the resume merges the shade first** - `ChatBackgroundService` flushes the FCM cache and
  `consumeNativeReadWatermarks` BEFORE reopening the socket, in login's order;
- **already read is not news, on both builders' doorsteps** - `notifyInbound` asks
  `isUnreadForUser` against the row's watermark, and `showMessageNotification` asks
  `shadeReadWatermark` against `read_watermarks.ndjson`, which covers the socket that legitimately
  stays up in the background (see `appForeground.ts`) before the app has merged the file.

## A device's identity survived only a successful network call

`deviceId` is not a preference. The MLS credential is `userId:deviceId`, so losing it does not
degrade a feature - it makes the client a DIFFERENT device, orphaning the leaf it holds in every
group's ratchet tree and forcing a re-enrolment no peer asked for. Every re-enrolment costs a key
package, fifty prekeys, a Welcome per group and a leaf that nothing ever reclaims.

It lives in `localStorage` under `mls_device_id_<userId>`, which an Android WebView evicts under
storage pressure and a reinstall clears outright. Its only durable copy was `push_context.json` -
and until 2026-09-12 nothing wrote that file for the sake of identity. It was written exclusively
by `store_push_context`, which needs **three** things that have nothing to do with who this device
is:

| Precondition | Where it is | What its failure did |
|---|---|---|
| an auth-token refresh already back from the network | `getToken().then(...)`, the JS call site | the whole chain never ran; `.catch(() => {})` left no line |
| a non-empty derived device key | `if (deviceKeyB64.length > 0)`, same call site | biometric-mode login skipped the write entirely |
| a platform-keystore write that succeeds | `store_push_context` returns `Err` **before** `fs::write` | the JSON was never reached, so identity died with the keystore |

Each of them failing quietly minted a new device. **Production, 2026-09-12: 138 of 361 accounts
carry ONE device NAME under several `deviceId`s** - 40% of iOS accounts and 38% of Android, against
12% Windows and 9% macOS. The gap is mobile, which is exactly where WebView eviction happens, and
it was not an iOS defect: that hypothesis was tested against this population and refuted.

**The mirror is now a step of resolution itself.** `BaseMlsService.resolveDeviceId` calls
`persistDeviceIdNatively` - a no-op on the web, `store_device_identity` under Tauri - from the one
place that knows the id, with no precondition at all. It runs on **every** resolution and not only
on a mint, because that is what repairs the estate already affected: a device whose id sits in
`localStorage` but whose file was never written looks perfectly healthy and is one eviction away
from the same loss, and its next sign-in is the only chance to fix it.

Three properties the command owes, each asserted in `pushContextFields.test.ts`:

- **It patches two keys, it does not rewrite the file** - the same posture as
  `set_push_context_locale`, so a device-key refresh and an identity write cannot clobber each
  other.
- **It CREATES the file when absent**, which is where it differs from the locale writer and is the
  entire point: a lone locale is a context no reader can use, but a lone identity is exactly what
  `load_push_context` hands back to `restoreDeviceIdFromNative`. The three background readers
  (`MlsContextLoader.loadPushContext`, the Swift NSE's, the ObjC one) all require a non-empty
  `baseUrl` and return nil without it, so a partial file reads to them exactly as an absent one.
- **It drops `pushToken` when the user changes.** Despite its name that field is the AUTH BEARER
  token; left beside a new `userId` it would let a background fetch authenticate as the account
  that just signed out. The old whole-file rewrite made this impossible by construction, and a
  merge writer has to state it.

It depends on no device key and no keystore, and re-coupling it to either is the regression the
guard test exists to catch.

## The push secret has two homes, and the file is always the newer one

`POST /mls/push/register` mints a fresh `rawSecret` on **every** call and overwrites the stored hash,
so the previous secret is dead the instant it answers. That secret reaches the background sender by
two hops, and the second one is slower than the first:

| Store | Written by | When |
|---|---|---|
| `pending_push_secret.txt` (app data dir) | the WebView, via `store_push_secret` (`push.rs`) | at every `/register`, i.e. at each login/unlock that re-registers |
| Android Keystore / iOS Keychain | `CanariApplication.processPendingPushSecret` (also run from `MainActivity.onResume`) / `CanariRetrievePushSecret` | at process start and at each resume - always BEFORE the registration that writes the file |
| `push_secret.txt` in the App Group (iOS only, the NSE's copy) | `store_push_secret`, in the SAME call as the file above; `CanariMirrorPushStateToAppGroup` rewrites the same value at each activation and resignation | at every `/register` since 2026-10-12 |

**A secret the sign-out erased is not a lost Keystore** (S17, 2026-11-20; fixed 2026-11-23,
review of #4012). `CanariApplication.checkKeystoreHealth` logged `Keystore lost - background push
disabled` at ERROR after every ordinary sign-out, reading the sign-out's own erasure as a loss. The
fact is now carried to the check as positive evidence: `PushRegistrationEnd.eraseSecret` writes
`push_secret_erased_by_sign_out` once `PushSecretKeystore.clear` succeeded, and the next
`PushSecretKeystore.store` removes it BEFORE writing its ciphertext (a crash in between gives a
false ERROR, never a hidden loss). The verdict is `push/KeystoreHealth.kt` (`KeystoreHealthTest`),
and the mark explains ONE fact only, that nothing is stored:

| Fact | Verdict | Level |
|---|---|---|
| the secret decrypts | `OPERATIONAL` | debug |
| a ciphertext is stored but no longer decrypts (a lost key), mark or not | `LOST` | ERROR |
| the pending secret `processPendingPushSecret` failed to store in the SAME pass (its return value, not the file read afterwards), mark or not | `ADOPTION_FAILED` | ERROR |
| nothing stored, the mark on disk | `ERASED_BY_SIGN_OUT` | info |
| nothing stored, no mark | `LOST` | ERROR |

**Owed on the Mi 9T**: a sign-out then sign-in leaves no `Keystore lost` line.

### The extension's copy that followed the lifecycle, and the iPhones that presented a dead secret

**Measured, prod, 2026-10-12, 09:15-09:35 UTC** (the only window the container's 30 MB log rotation
kept): 45 `[PUSH_SECRET] rejected reason=mismatch` and 15 `[PUSH_AVATAR] outcome=rejected`, from
SIX devices of six real accounts - **every one an iPhone** (127 iOS push rows, 120 Android, zero
Android rejections), on 1.0.3 to 1.1.2. Not a retry loop: each burst is 1-3 calls landing 1-2 s
after a `[SOCIAL_PUSH] sent` to that device, i.e. one Notification Service Extension run per push
(avatar, commit catch-up, omitted proto). And not a stale second install: the same devices'
`refresh-token` calls - made by the APP process, from the Keychain - passed in the same minutes
(`caaf29` rejected at 09:17:38, refreshed at 09:17:48, no rejection after).

The NSE has no way to the app's data dir or its Keychain item, so it reads `push_secret.txt` from the
App Group, and that copy was written ONLY by `CanariMirrorPushStateToAppGroup` at `didBecomeActive`
/ `willResignActive`. The registration runs just after `didBecomeActive`'s mirror, so the copy was
one secret behind for the whole foreground session (`5dcbd8`: `[PUSH_REGISTER]` 09:21:25, push
09:21:31, rejected 09:21:32), and for ever when the app left the foreground before `/register`
answered. **A third store with its own writer is the "one value, two stores" defect again**, so
`store_push_secret` now writes it beside the handoff file (temp + rename, the NSE reads it from
another process); the App Group path comes from `app_group.rs`, through the Objective-C runtime
because `libapp.a` is linked into the extension too.

**And login registered twice.** `sessionAuth` and the root layout's effect both start the push
service, 500 ms apart, and both passed the skip check before either recorded its result - two
`[PUSH_REGISTER]` a second apart for `409811`, each invalidating the other, with the server keeping
the last COMMIT and the device the last ANSWER. `registerPushToken` joins an attempt already in
flight now, and awaits `store_push_secret` so a registration counts as finished only once its secret
is stored (`PushNotificationService.singleflight.test.ts`).

**What it cost**: no avatar on those notifications, and a generic text wherever the inline decrypt
needed a commit catch-up or the proto was omitted. The inline decrypt itself needs no secret.
**Owed**: one reading on the bench iPhone (dev) after a fresh login - a push received while the app
is open must fetch its avatar - and a production `grep -c 'reason=mismatch'` after the stable.

So the file, whenever it exists, is **newer by construction**, and the Keystore is one registration
behind for the whole window between an unlock and the next resume. `retrievePushSecret` reads the
file FIRST for exactly that reason, migrates it into the Keystore, zeroes it over its own byte length
and deletes it - the same consumption the startup hook does, so the two paths converge on one
representation and the file's presence never means anything but "newer than the Keystore". An empty
file is a half-written handoff, not an answer: it is left in place and the Keystore is used.

**Reading the Keystore first is what "the notification quick reply is broken" was.** Every background
send made from a merely backgrounded app authenticated with an invalidated secret and got `403`,
while a KILLED app worked perfectly - FCM starts a fresh process, `onCreate` migrates the file, and
the Keystore is valid again. That asymmetry is why the defect survived a passing measurement; see
[check K](../device-checks-push.md#k-notification-quick-reply).

### The launch race and the 3 084 refreshes are closed together (2026-12-31)

The race above (13 `reason=mismatch` a day, all iOS, 2026-11-13) was the native launch refresh
presenting the secret of the previous `/register` after the WebView's own `/register` had replaced
it; and the same refresh was sent 3-4 times a launch with an unchanged token (3 084 `[PUSH_REFRESH]`
a day from 182 devices). The server cannot keep the stored secret across a re-register (it stores a
hash, so it cannot return the raw one), so the closing is "no overlap": `refresh-token` is sent only
for a token the server has not CONFIRMED. The fact is durable and answers one question, never a clock:
`fcm_token_confirmed.txt` / `voip_token_confirmed.txt` in the app data dir hold `userId\ndeviceId\ntoken`,
written on a 2xx of `refresh-token` (`CanariRefreshTokenOnBackend`, the one path of both transports -
it used to have no completion handler and was silent) and by `store_push_secret` on a 2xx of the page's
`/register` (`write_confirmed_tokens`, the same format, pinned by `iosPushSecretRefusal.test.ts`). The
line names the account and the device, so a sign-out or an account switch needs NO deletion and can
never make the next registration be skipped. What stays: a token that ROTATED while the app was killed
is still sent (it differs from the confirmed one), and may still race the WebView's registration - the
rare case this does not remove. **Owed**: [the iPhone reading](../backlog.d/reading-owed-ios-native-handoff-and-token-confirmation.md),
then a production count after the stable: `[PUSH_REFRESH]` per iOS device per day falls from ~17 to the
rotation rate, and `grep -c 'reason=mismatch'` over a day reads ~0 on iOS.

### The iOS callers stop on the typed 403 `push_secret_rejected` (2026-12-31)

The server types a refused PushSecret (`PUSH_SECRET_REJECTED`, `push-secret.guard.ts`) and Android's
drain stops on it. iOS now does at every caller: `canari_push.mm` reads the typed `error` of a 403
(`CanariIsPushSecretRefusal`) in `fetch-proto` (no second attempt), the commit catch-up, the wake fetch,
`refresh-token` and every `CanariHttpRequest` that carries a secret, and on one it ERASES the stored
secret as a sign-out does (`CanariPushSecretRefused`): every later request of the run finds none and
stops, and the next registration writes a new one (a pending file the page wrote meanwhile is read
first, so a replaced secret is not lost). The notification extension keeps no Keychain, so `syncRequest`
sets a per-run flag on the typed refusal and sends no further request carrying a secret
(`NotificationService.isPushSecretRefusal`, `PushSecretRefusalTests.swift`). Another 403 (a sender
being re-added) says nothing of the secret and is not read as one. **Owed**: the production count of
`reason=no_stored_secret session=live` by `build=` over a day, and whether one device repeats.

The extension's expiry also applies the salon blind-banner rule now: a mention the server claimed and
the open did not prove in time loses the server's mention trill (`mentionSoundUnproven`).

**A failed background send owns the notification it came from.** Android consumes the `RemoteInput`
when the action fires and draws a spinner it never resolves, so `handleReply`'s failure branch
re-posts the notification (`repostReplyPending`) rather than leaving it: same id, spinner ended, both
actions restored, the typed text shown as a pending message attributed to our own `Person`. It also
calls `OutboxRetryWorker.enqueueIfHealthy`, which the FCM drain's failure path had had all along.
Neither cancels the send - the entry stays in `outbox_pending.ndjson` and is still adopted at the
next login by `adoptOrphanedMirrorEntries`.

## Android / iOS parity, and where it is actually guaranteed

**Code parity was audited file by file at v0.12.0 (2026-08-03) and holds.** The residual
asymmetries are imposed by the operating systems and are not defects: no boot broadcast on iOS,
CallKit against a full-screen intent, no self `Person` on iOS, and a quick-reply action that
relaunches a killed process on iOS where Android uses a broadcast receiver.

**That audit read SOURCE files, so it structurally could not see a divergence expressed in
CONFIGURATION** - and every parity defect found since has been exactly that. A second pass on
2026-08-07 covered the configuration surface; what it found and what now guards each one:

| Surface | Expressed in | State |
|---|---|---|
| Plugin ACL (`deep-link`, and every other plugin) | `capabilities/*.json` - **shared** | Was missing for `deep-link`, breaking **both** platforms' cold-start deep links. Fixed; `tauriCapabilities.test.ts` guards it |
| App Link **hosts** | `appSiteAssociation.ts`, `AndroidManifest.xml`, `canari_iOS.entitlements` | iOS claimed `applinks:www.canari-emse.fr` alone, which can never validate (`www` 301s, and Apple does not follow redirects). Removed; `appSiteAssociation.test.ts` now asserts all three agree |
| App Link **paths** | the same three files | Generated from one list, already guarded |
| Custom URL scheme | `AndroidManifest.xml` (per host), `Info.plist` `CFBundleURLTypes` (per scheme) | Equivalent by construction: iOS claims the scheme, so all five hosts follow |
| `push_context.json` fields | Rust writer, three native readers | `pushContextFields.test.ts` |
| `push_context.json` **identity** fields | `store_device_identity` - a SECOND writer, with no precondition | `pushContextFields.test.ts`; see [above](#a-devices-identity-survived-only-a-successful-network-call) |
| FCM manifest entries | `AndroidManifest.xml` | `androidFcmManifest.test.ts` (Android-only by nature) |
| Cookie-jar durability | `commands/cookies.rs` | Android-only **by API**, not by decision - iOS has no flush to call and has never been observed. `check P` |
| Server CORS allowlist | `apps/*-service/src/cors-origins.ts`, `ALLOW_ORIGIN` in `serve-prod.yml` | Named the Android origins ONLY. Broke iOS login outright - see below. One module per service now, with a test naming each platform's origin individually |
| Third-party cookie acceptance | `MainActivity.kt` (Android), nothing on iOS | MEASURED 2026-08-27: Android opts in and survives `am force-stop` (1 refresh, 200); iOS presented `cookies=[]` on 120. WKWebView has no equivalent API, so on `tauri://localhost` the credential is carried in a header instead - [`sessions.md`](../sessions.md#the-credential-a-client-carries-itself) |
| Push token acquisition | `canari_push.mm` (iOS), `MainActivity.kt` + FCM SDK (Android) | MEASURED 2026-08-27: `push_token` held 49 `android` rows and had NEVER held one `ios` row. The iOS launch-time FCM fetch was written as Android's mirror, but iOS has a precondition Android does not - see [below](#the-fcm-token-an-iphone-could-never-obtain-and-the-silence-that-hid-it-for-the-platforms-life). Fixed 2026-08-28; a device now REPORTS the absence, so one `GROUP BY` settles it |
| Device CLASS inside one platform | `navigator.userAgent`, until 2026-08-30 | An iPad reports itself as `Macintosh` (desktop-class browsing is WKWebView's default), so every iOS branch took its WEB side on an iPad - which is what App Review rejected, see [below](#the-ipad-that-called-itself-a-macintosh-and-the-login-app-review-could-not-finish). The platform is read from `tauri-plugin-os` now, and `appVersion.test.ts` / `mlsPlatform.test.ts` assert it against that exact user agent |

Two rules come out of that table, and they are the ones to apply before adding anything native:

- **Parity of code is not parity of the manifests, entitlements and served association files.** Those
  are a separate surface with its own tests - and it is the surface every divergence has been on.
- **A no-op on one platform must say WHY.** "Nothing to do here" and "there is no API for this and
  nobody has looked" are different statements, and only the first is evidence of parity. Where the
  answer needs hardware, it becomes a lettered check in
  [`device-verification.md`](../device-verification.md) rather than a comment implying safety.

**iOS ran on real hardware for the first time on 2026-08-27** (an iPhone on iOS 18.7, against
production), and the first thing it found was the CORS defect below. Everything the native project
owns worked on that run: the deep link, the `ASWebAuthenticationSession`, the self-reinvocation
through `UIApplication.shared.open(_:)`, and the `/auth/callback` route the two platforms share. What
did not work was owned by a server. Beyond that single flow nothing below the test line is verified on
iOS, so parity is still maintained by construction - one shared file wherever the platforms can share
one, and a test reading both trees wherever they cannot.

### The iOS login that died in a CORS allowlist

**Measured, prod, 2026-08-27 20:10:46 UTC.** The user signed in on an iPhone, Authentik accepted the
credentials, the deep link brought the app back, and the app showed "Échec de la connexion / Load
failed". nginx's access log named the whole defect in one line:

```
"OPTIONS /api/auth/oidc/callback HTTP/1.1" 404 89 "-" "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 ...)"
```

The four NestJS services each carried their own inline CORS allowlist, and each named
`http://tauri.localhost` - the ANDROID WebView origin - and nothing else from the native side. iOS
sends `Origin: tauri://localhost`, which matched nothing, so the delegate answered
`callback(null, false)`. The Rust chat-gateway's `ALLOW_ORIGIN` had no Tauri origin at all.

Three things compound into a defect that looks like a broken deep link:

- **A denied preflight is a 404, not a 403.** `callback(null, false)` only omits the CORS headers; it
  does not answer the request. The `OPTIONS` then falls through to a router with no `OPTIONS` handler,
  which 404s. Nothing anywhere reports "origin refused".
- **WebKit tells JavaScript nothing.** Any CORS refusal surfaces as a bare `TypeError: Load failed` -
  no status, no origin, no reason. That string was the entire diagnostic the app had, and it is why the
  report arrived as "the deep link does not work".
- **The allowlist did not read as mobile code.** It sat in four `main.ts` bootstraps, so a parity audit
  reading the native tree could not see it, twice: the surface is configuration, and it is not even in
  the frontend.

**The fix, and what now prevents the next platform from being forgotten.** `cors-origins.ts` (one
copy per service, deliberately duplicated - there is no shared TS package) owns the list, the
predicate and the delegate. `TAURI_WEBVIEW_ORIGINS` holds all three platform origins with the platform
written beside each, and `cors-origins.spec.ts` asserts each one BY NAME plus the list's length,
because a test that loops over the list under test passes just as happily when a platform is deleted
from it. A refusal now logs the origin once, budget-capped, at a level that accuses. A denial stays
`callback(null, false)` and is never `callback(new Error(...))`: that turns a refused preflight into a
500 on the request itself, which is a separate incident this repo already had (prod 2026-08-19, on
`GET /api/media/public/:id`).

Rules, in [`durable-rules.md`](../durable-rules.md): a server's origin allowlist is a
fact about its CLIENTS, and a Tauri client has one origin per platform; and platform parity is not a
property of the native project.

### The FCM token an iPhone could never obtain, and the silence that hid it for the platform's life

**Measured on prod, 2026-08-27.** `SELECT platform, count(*) FROM push_token GROUP BY platform`
answered `android | 49` and nothing else. Not one row had ever carried `platform = 'ios'`, and
`voipToken` was null on all 49, so no PushKit token existed either: an iPhone had never been able to
receive a message alert, a mention or a CallKit ring, and had not since the platform shipped. The
question was only asked because the CORS defect above had put an iPhone in front of a log for the
first time.

**Everything in the chain was present**, which is why this needed a measurement rather than a build:
the v0.14.6 iOS build resolves and links `firebase-ios-sdk @ 12.11.0` with an explicit
`FirebaseMessaging` dependency (read out of the run log), `canari_iOS.entitlements` carries
`aps-environment: production`, `Info.plist` declares `remote-notification` and
`FirebaseAppDelegateProxyEnabled: true`, and `canari_push.mm` installs a `FIRMessagingDelegate`, a
`PKPushRegistry` and the NSE.

**The defect was an ORDER, and the order was inherited from the platform that has no such
constraint.** `canari_push.mm`'s `CanariPushSetup` called `[[FIRMessaging messaging]
tokenWithCompletion:]` at the bottom of `canari_ios_bootstrap()` - written as the declared mirror of
Android's `FirebaseMessaging.getInstance().token`, which at launch has NO precondition. On iOS it
has one: **FIRMessaging cannot mint an FCM token before an APNs token exists**, and an APNs token
only arrives after `registerForRemoteNotifications`, which the same bootstrap registers an observer
for on `DidFinishLaunching` - i.e. strictly later. That call could therefore only ever fail with *No
APNS token specified before fetching FCM Token*, log one line, and return without writing.

**The fix carries the fetch to where the precondition is known to hold.**
`CanariSyncFcmTokenIfApnsReady()` (declared in `canari_push.h`) checks
`[FIRMessaging messaging].APNSToken` first and returns with a line if it is nil, rather than handing
the work to a layer certain to refuse it; `CanariOnDidBecomeActive` calls it. `didBecomeActive` fires
after launch completes and again on every foreground, so the first activation with an APNs token in
hand mints and persists the FCM token, and no timer is involved.

**THE DEFECT UNDERNEATH IS THE SILENCE, and it is the one that cost a platform's whole life.** A
client that cannot obtain a token used to `console.warn('[Push] No FCM token available')` and stop.
That line reaches a WebView console nobody can open on iOS from a Windows machine, the server was
never told, and **the absence of a row is indistinguishable from a device nobody opened** - so 49
healthy Android rows stood in for both platforms. `PushNotificationService` now returns a typed
`PushRegistrationOutcome` instead of a boolean, and when the retry ladder is exhausted it POSTs
`/api/mls/push/unavailable` with the platform and the reason. The server writes no row and only logs
`[PUSH_UNAVAILABLE] user=… device=… platform=… reason=…` - see
[chat-delivery](../services/chat-delivery-push-registration.md#a-device-with-no-token).

**MEASURED ON HARDWARE 2026-08-28, and the verdict was split.** On a fresh 0.14.8 install the
server printed `[PUSH_UNAVAILABLE] ... platform=ios reason=no-token` at 01:23:39 - the first thing
this platform had ever said about its push chain, so the reporting half is proven. But `push_token`
still held no `ios` row: **the ordering fix was necessary and was not sufficient.**

#### The APNs token had nowhere to land, because the proxy meant to catch it installed nothing

**FOUND 2026-08-28 by reading the order, not by another build.** `FIRMessaging` cannot mint an FCM
token before `FIRMessaging.APNSToken` is set, and the only thing that sets it is
`application:didRegisterForRemoteNotificationsWithDeviceToken:`. That method belongs to the
`UIApplicationDelegate` - **and on iOS this app does not own its delegate.** wry creates and installs
one inside `ffi::start_app()`; `main.mm` deliberately declares none, because a second one would never
be registered. Firebase's answer to exactly that situation is the App Delegate Proxy, which `Info.plist`
enables explicitly and `main.mm` names as the bridge.

The proxy installs itself ONCE. It reads `[UIApplication sharedApplication].delegate` at the moment
Firebase is configured, under a `dispatch_once`, and never looks again. `[FIRApp configure]` runs from
`canari_ios_bootstrap()` - that is from `main()`, **before** `ffi::start_app()` - when there is no
application object at all and therefore no delegate. It found nil, gave up, and never retried. So on
every launch for the platform's entire life: the OS obtained an APNs token, handed it to a delegate
with no such method, and the token was dropped; `APNSToken` stayed nil; every FCM fetch failed on its
precondition; the device reported `no-token`.

**The evidence was already in the file.** `CanariInstallRemoteNotificationHook` swizzles wry's delegate
BY HAND for remote notifications, and `CanariPushProcessRemoteNotificationUserInfo` calls
`[[FIRMessaging messaging] appDidReceiveMessage:]` by hand too - both are work the proxy performs when
it is installed. The codebase had already recorded that the proxy was absent; nobody had connected
that to the token.

The fix stops depending on it. `CanariInstallApnsTokenHook`, installed on
`UIApplicationDidFinishLaunching` - the first moment the delegate exists, which is precisely what
Firebase's proxy could not wait for - puts the two APNs callbacks on wry's delegate class with
`class_replaceMethod`, sets `APNSToken` itself, and asks FCM for a token on the spot. It ADDS the
method today and would CHAIN to a real one tomorrow, so a wry that starts implementing it is extended
rather than silently overridden.

**AND THE REPORT NOW CARRIES THE CAUSE INSTEAD OF THE SYMPTOM.** `no-token` covers faults whose fixes
are opposite, so the native layer - which branches on the distinction already - writes the branch it
took to `push_diagnostic.txt`, the Rust command `get_push_diagnostic` reads it and
`PushNotificationService` sends it verbatim: `no-apns-token` (APNs never answered),
`fcm-token-fetch-failed` (APNs answered, FCM refused), `apns-registration-refused` (the OS refused
registration outright - the branch that had no observer at all), `app-delegate-absent`. The file is
deleted the moment a token arrives, so a reason cannot outlive its cause. See
[check S](../device-verification.md) for the run this must be measured against.

### The iPad that called itself a Macintosh, and the login App Review could not finish

**Measured, prod, 2026-08-30 11:28:36 UTC**, in Authentik's own access log - one line, the only one
of its kind in five days:

```json
{"event": "/application/o/authorize/?client_id=...&redirect_uri=tauri%3A%2F%2Flocalhost%2Fauth%2Fcallback&...",
 "status": 400, "remote": "<reviewer-ip>",
 "user_agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)"}
```

That is App Review, on an iPad Air 11-inch (M3) running iPadOS 26.6, tapping Sign in and being shown
Authentik's "Redirect URI Error" page. The submission was rejected under guideline 2.1(a).

**The user agent is the whole defect.** WKWebView's default content mode is
`preferredContentMode: .recommended`, and on an iPad wider than 375 px "recommended" means
DESKTOP-CLASS BROWSING: the WebView reports `Macintosh; Intel Mac OS X 10_15_7` and names no Apple
device at all. Note also what the string does NOT contain - no `Version/`, no `Safari/`, no
`Mobile/15E148` - which is how an in-app WebView differs from Safari, and why nothing about the
device class survives into it.

`isIosTauriRuntime()` tested that string against `/iphone|ipad|ipod/`. On every iPad the answer was
false, so the app took the WEB side of each iOS decision in the same binary an iPhone runs
correctly:

| Reader | What an iPad got instead |
|---|---|
| `oidcRedirectUri()` | `${location.origin}/auth/callback` = `tauri://localhost/auth/callback`, which Authentik refuses - the rejection |
| `startOidcLogin()` | the main WebView navigated to Authentik, instead of the `ASWebAuthenticationSession` whose callback returns through `fr.emse.canari://callback` |
| `detectRuntimeDeviceOs()` | a device row filed under `deviceOs: macos` |
| `useMessaging` | the browser notification path beside the native one - a duplicate per message |
| `buildUpdateTarget()` | an APK, or a reload, in place of the App Store |
| `CallOverlay`, `ChatBackgroundService` | the desktop RTC and heartbeat branches |

**Fixed at the fact, not at its six readers.** `tauri-plugin-os` publishes the COMPILE-TIME target
OS into the WebView (`window.__TAURI_OS_PLUGIN_INTERNALS__`), and `platform()` - synchronous, so it
drops straight into functions that were regex tests - is what the detectors answer from. Where the
plugin is absent inside a Tauri runtime it THROWS, deliberately: a platform this app cannot name
must be loud rather than silently "not mobile". Only the web build still reads the user agent,
because there is no native side to ask; it is lied to identically, so an iPad browser is told apart
from the Mac it claims to be by `navigator.maxTouchPoints`.

**Why an iPhone run proves this one for the iPad.** `platform()` is a constant compiled into the
iOS target - it cannot differ between two devices running the same binary - and the iPad's only
difference, its user agent, is no longer read by anything. So a login on the iPhone that logs
`uri=fr.emse.canari://callback` establishes the mechanism for both, which is the one case in this
file where hardware we do not have is not owed a check of its own. What an iPhone would NOT prove is
anything about iPad LAYOUT, which nothing here has ever measured.

### Where the submission stands, and what each half is waiting on

**2.1(a) IS PASSED, and the evidence is what App Review did NOT say.** Build 0.14.14 carries the
platform fix above (`875d2fb0` is an ancestor of the 0.14.14 bump), it was reviewed on 2026-08-31 on
the same iPad Air (M3), and the letter that came back opens with *"upon further review, we
identified additional issues"* and never mentions the login again. A reviewer who could not sign in
could not have reached the age-rating and VoIP questions it does raise. That is inference from
silence, so it is written as such - but it is the only reading consistent with the two guidelines
they did cite. **The iPhone login that would have proven it directly was never run, and is no longer
owed.**

**What the 2026-08-31 letter asks, on a build where both causes were already known:**

| Guideline | What they found | Why they were right, and what answers it |
|---|---|---|
| 2.3.6 Accurate Metadata | Age Rating declared In-App Controls; no Parental Controls or Age Assurance in the app | The questionnaire's step 1 had *"Social networking features disabled for users under 13"* set to YES, which by Apple's own definition asserts the Declared Age Range API. The app has no age notion at all. Corrected to NO in App Store Connect on 2026-09-01; nothing in this repository changed. |
| 2.5.4 Software Requirements | `voip` in `UIBackgroundModes`, no VoIP service located | Literally true of the build they ran: on any iPad `startPushService` returned `desktop - no FCM` before `get_voip_token` was ever called (`48d31eaa`, NOT in 0.14.14), so no `voipToken` was registered and no CallKit ring was deliverable. Answered by holding the whole calling surface off in 0.14.15 - `CALLS_ENABLED`, see [calls module](modules/calls.md) - and removing the declaration with it. |

**0.14.15 also carries `48d31eaa` itself**, which is owed regardless of calls: it is why an iPad
could not obtain an FCM token either, and therefore received no message notification of any kind.

**The `audio` background mode follows the calls switch, not the native ring's: it was in PRE-RELEASE
builds only (2026-10-20, WP-C-BG-I) and is in the COMMITTED plist since the flip PR (2026-10-22).** WKWebView mutes a page's microphone the moment the app is hidden or the
screen locks unless `UIBackgroundModes` holds `audio` (measured on the iPhone: the process and its
WebRTC stack kept running, only the capture stopped -
[calls](modules/calls-background.md#wp-c-bg-i---the-iphones-microphone-in-the-background-2026-10-20)). The
flip made every build able to call, so the committed `Info.plist` declares it and the `ios.yml` patch is
deleted; the iOS job prints the built app's `UIBackgroundModes` and microphone string, read-only
(`callsCompiled.test.ts` asserts no build step writes them). **A TestFlight build for EXTERNAL
testers goes through Beta App Review, and that is the same risk as the 2.5.4 `voip` refusal.** A
reviewer probably cannot place a call on it: calling needs two accounts on the DEV estate and a
direct conversation between them, so the reviewer may again find a declared mode whose feature it
cannot locate. Internal testers are not reviewed. If an external group is ever added, the answer
must be ready before submission: a demo pair of dev accounts in the review notes, or the mode left
out of that group's build. The microphone purpose string names calls since the flip; the stable's review notes are drafted in
[calls, B14](modules/calls-store-answers.md#the-store-answers-b14).

### Where the three channels actually are - READ THEM, NEVER READ THIS

**THIS SECTION NAMES NO VERSION, DELIBERATELY, AND IT USED TO.** It carried a `2026-09-04` snapshot
table of the three channels, and every row of it was false within ten days while still reading as
current - which is the third time a paragraph in this file has gone stale that way. A channel's
state is not derivable from any version number and it is not derivable from this repository either:
two of the three are edited by a machine outside it, and one of those is edited by a human at Apple.
**So the state is MEASURED, each half by its own command:**

| | what settles it |
| --- | --- |
| production web | `curl -s https://canari.emse.fr/api/version` |
| dev web | `curl -s https://dev.canari-emse.fr/api/version` |
| Google Play | `bun tools/play-vitals/vitals.mjs` - the `production` track line |
| App Store | the `App Store / Build iOS IPA` job of that release's `release.yml` run - and when it DEFERRED on a held slot, the latest `stores` run of `scheduled.yml`, whose catch-up submits the latest stable the first morning the slot is free ([how](../../../tools/app-store/README.md#a-deferred-submission-completes-itself---catch-up-2026-11-25)) - plus App Store Connect for whether Apple has since APPROVED what was submitted |

**THE LAST ROW IS THE ONE THAT CANNOT BE CLOSED FROM HERE.** A green iOS job means the version was
created, the build attached and the submission submitted - it means the REQUEST succeeded, never
that the app is published. Apple's review sits between the two and nothing in this repository can
see it.

**PRODUCTION IS GATED ON BOTH STORES, which is why a stable can be fully green and still not
deploy.** The `production` job needs `android` AND `ios` green; two stables in a row were published
on 2026-09-04 and neither reached production for exactly this reason. That is the fact worth
carrying - the defects behind those two are in `CHANGELOG.md`, where a shipped defect's story lives.

**A RE-RUN OF AN OLD TAG CANNOT CARRY A FIX, AND THE REASON PEOPLE REACH FOR IS THE WRONG ONE.** The
duplicate TestFlight upload is not the obstacle: `ios.yml` reads `ITMS-4238 / Redundant Binary
Upload` as success precisely so that *Re-run failed jobs* works. The obstacle is that **the tag
carries the code** - a re-run checks out the old tag, which predates the fix, and replays the same
failure. The next stable is what completes it.

## Reading live state out of a running WebView, over adb

`android:dev`'s own HMR occasionally stops picking up file changes (observed twice in one session,
no root cause chased down - a full CDP-forced reload worked around it every time, see below), and a
screenshot cannot tell you why a JS condition evaluated the way it did. Both are solved by talking to
the WebView's own debugger directly, which needs no more than `adb` and a Chrome DevTools Protocol
(CDP) client:

```bash
# 1. Find the debuggable WebView's abstract socket (present on any debug build; the app
#    does not need to be built with anything special beyond the default dev/debug profile).
adb shell cat /proc/net/unix | grep webview_devtools_remote

# 2. Forward it to a local TCP port.
adb forward tcp:9333 localabstract:webview_devtools_remote_<pid>

# 3. List debuggable pages/targets - each has an "id" and a "webSocketDebuggerUrl".
curl -s http://127.0.0.1:9333/json
```

From there, any CDP client can drive the page. `wscat` cannot send-and-wait for a single response,
so a short Python script using the `websockets` package is the path of least resistance:

```python
import asyncio, websockets, json
async def main():
    async with websockets.connect("ws://127.0.0.1:9333/devtools/page/<id>", max_size=10_000_000) as ws:
        await ws.send(json.dumps({"id": 1, "method": "Runtime.evaluate",
            "params": {"expression": "location.href", "returnByValue": True}}))
        print(json.loads(await ws.recv()))
asyncio.run(main())
```

`Runtime.evaluate` runs arbitrary JS in the page - read `getBoundingClientRect()` on any element,
dispatch synthetic `scroll`/`click` events, or read a component's exposed state. `Page.reload` with
`{"ignoreCache": true}` forces a full asset re-fetch when HMR has silently stopped applying edits
(costs a much larger download over the dev-server's LAN connection, so expect a genuinely stuck-
looking splash screen for several seconds - that is normal, not a second hang). This is what caught
the sub-pixel scroll-threshold bug in [durable-rules](../durable-rules.md) - a screenshot only ever
showed "not sticky," never why, and the actual gap (0.05px) was only visible by reading
`getBoundingClientRect()` live against the exact values the running code was comparing.

## CI/CD

| Workflow | Output |
|---|---|
| `release.yml` | the ONE entry point: nine gates, then the version bump, then the three arms below as jobs of the same run |
| `ios.yml` | `.ipa` to App Store Connect (`altool`), then for a STABLE the App Store version created, the build attached and the whole thing submitted for review |
| `android.yml` | `.aab` to Google Play - `internal` track for a pre-release, `production` for a stable |

Both store arms also accept `workflow_dispatch` as a pure compile check: `publish` defaults to
false there, and it is the only way to COMPILE Swift, ObjC or Kotlin off macOS.

**Swift is PARSED on every pull request since 2026-10-09** (`.github/scripts/swift-syntax.sh`, a step of
`make test-ci-scripts`, so the always-on `Test CI Scripts` job). It runs `swiftc -parse` over every
`git ls-files '*.swift'` - 25 files at the time: the notification extension, the vendored plugins'
`ios/` trees, five `Package.swift` manifests - on the Linux runner, whose image ships Swift (6.4 at the
time of writing). `-parse` is Swift's own grammar with no SDK, so it needs no UIKit to resolve and no
Mac. **It finds syntax errors and nothing else**: a type error, a missing symbol, an availability
mistake or a `guard` body that falls through are semantic and stay with the `ios.yml` dispatch above.
The set is derived (an empty one fails), a missing `swiftc` fails on CI and is said out loud on a
workstation, and `tests/swift-syntax.test.sh` shows the instrument able to fail where a real `swiftc`
exists (a `guard` with no `else`). **There is no Swift test suite to run, and the measurement matters**:
the two `Tests/PluginTests` targets under the vendored plugins are the Xcode template (`testExample`
builds a plugin and asserts nothing) against packages that need a Tauri tree only a Mac has, and
nothing runs them. A real suite needs a macOS runner - `ios.yml` is the only workflow with one, and it
is a release path - so it is not built; the NSE's pure helpers (the cache-path and URL rules, mirrored
in Kotlin) are the place to start if it ever is.

See [`cicd.md`](../cicd.md) for the full pipeline.

## Notification quick actions are on every Android message notification, whoever posts it (resolved 2026-09-18, audited 2026-10-10)

The 2026-09-06 measurement (a notification posted by the WebView carried no actions, so check K's backgrounded case could not be performed) described a world with TWO builders. Since 2026-09-18 the WebSocket frame is a second TRIGGER for the ONE Kotlin builder ([nativeNotification.ts](../../../frontend/src/lib/utils/nativeNotification.ts) -> `notify_native_message` -> `showMessageNotification`, `quickActions = true` by default), so a backgrounded message carries Reply and Mark as read like a pushed one. The only conversations without them are reactions (`quickActions = false`) and salons (a \`channel_\` id), whose send is server-authoritative. What is still owed is the HAND: answering a backgrounded shade (NOTIF-6c).

**A page that dies holding a reply is pinned by `quickReplyDrain.test.ts`** (`a reply taken by a session that died is
settled by the next one`, 2026-11-22): the kill inside the 134 ms window between the hand-over and the page's
settlement cannot be timed from a shell, so the next session is staged - its queue holding the id is acknowledged
`pending` (`is held by the page (pending)`), an empty queue `lost` (the `LOST` error line), and a sign-out settles the
account's unsettled replies (`sign-out: the account's unsettled replies are settled`).

## WP-RESTORE-1 - Zero-Tap Sign-In restoration (accepted 2026-08-26, built 2026-10-18)

**BUILT 2026-10-18, out of any stable until the user has read it on a phone. The design, the threat model, the routes, the plugin and what verifies each claim are on [account-restore](../account-restore.md), the only copy;** this section keeps the requirement and the principle.

**Play's requirement:** an app with sign-in must support Zero-Tap Sign-In restoration on a new Android device (mobile and tablet; enforcement from **April 2027**). The exemptions (Block Store integration by 30 September 2026 - that date has PASSED - enterprise or permanently-private apps, regulatory) do not describe a student messaging app. The mechanism is the Restore Credentials API (`androidx.credentials`, Android 9+, our minSdk is 28; GMS core 24220000+): a system-managed WebAuthn credential tied to the package, created silently after sign-in, backed up with the device. It works regardless of `android:allowBackup`, so it does not reopen the device-transfer exclusion of 2026-08-26.

**The cost is a server we do not have:** `core-service` has no WebAuthn registration or assertion endpoint, and a restore key needs both plus a store keeping restore keys distinguishable from passkeys; a successful assertion must mint the usual pair of an opaque refresh row and a 1 h access token ([sessions](../sessions.md)).

**The principle is decided, not to be re-opened** (the user accepted it 2026-08-26): zero-tap signs the new device in with no second factor, Google says the API "does not handle multi-factor authentication", so a restore never asks MiConnect for anything its sign-in would. Accepted because a restored session authenticates, it does not decrypt: Keystore material is non-exportable, the MLS device key does not travel, and the new device still enrols as a new MLS client ([backup](backup.md)).

**Three traps for the build:** (1) the logout half is a requirement - Play requires deleting the restore key on sign-out, so a Tauri command down to `ClearCredentialStateRequest(TYPE_CLEAR_RESTORE_CREDENTIAL)`, run on the paths that log out WITHOUT a gesture too (401/403, revoked session); (2) the library was `1.7.0-alpha03` - check for a stable line before starting; (3) `E2eeUnavailableException` is expected (no screen lock or no Google backup), handled by retrying with `isCloudBackupEnabled = false`, a second path that is logged at a level that accuses with its rate measured.

## A sign-out ends this device's push registration (2026-10-22)

The device half of the guarantee on
[sessions](../sessions.md#a-session-that-ends-takes-its-devices-push-registration-with-it-2026-10-22). It runs
at EVERY sign-out from `clearAuth` (`endPushRegistration`), independent of the session, the
network, the tab's registration marker and the app shell.

**What the native side kept per account, and what a sign-out now does with it:**

| Material | Where | At sign-out |
|---|---|---|
| FCM token | FCM / `fcm_token.txt` + prefs | deleted natively (`FirebaseMessaging.deleteToken`, `-[FIRMessaging deleteTokenWithCompletion:]`), mirror removed, a fresh token fetched for the next sign-in |
| PushKit (VoIP) token | `voip_token.txt` | removed; PushKit hands a fresh one at the next launch |
| push secret | `pending_push_secret.txt`, Android Keystore-wrapped prefs, iOS Keychain, App Group `push_secret.txt` | all four erased |
| `push_context.json` (`baseUrl`, bearer `pushToken`) | data dir, App Group copy | reduced to `userId`, `deviceId`, `locale` (allowlist); App Group copy removed |
| `mls.bin`, device key, `graine_seeds.json`, FCM cache | data dir / Keystore / App Group | kept - a sign-out keeps the local state; without a `baseUrl` no background reader loads a context, so nothing decrypts with them |
| delivered notifications (iOS) | Notification Center | all removed (`removeAllDeliveredNotifications` in `endForSignOut`, badge zeroed): every one was addressed to the account leaving ([quick replies](#one-notification-delegate-and-a-tap-that-waits-for-the-page-2026-11-01)) |
| quick replies waiting for the page (iOS) | `pending_quick_replies.ndjson` | kept, sealed and tied to their account, sent by its next sign-in; only that account's DELETION removes them |

**Two durable marks** (`push_registration.rs` writes both; names shared with
`PushRegistrationEnd.kt` and `canari_push.mm`):

- `push_signed_out` - no account owns this install's pushes. `onMessageReceived` (Android) and
  `CanariHandleFcmData` (iOS app) drop every push while it exists; `write_push_secret` - the
  server answering a registration - removes it.
- `push_token_deletion_owed` - the OS token has not been deleted yet (offline sign-out). Removed by
  the native side once FCM confirmed the deletion. While it exists, `MainActivity.onCreate`, the
  boot receiver and `CanariSyncFcmTokenIfApnsReady` complete the deletion instead of mirroring the
  old token, and `startPushService` calls `complete_owed_push_token_deletion` and registers NOTHING
  until it answers true - the token of the account that left is never registered for the next.

Both marks survive the factory wipe of a revoked device (`KEPT_AT_TOP_LEVEL` in `storage.rs`),
which runs right after that device's sign-out wrote them.

**One deletion at a time.** The sign-out, `startPushService`'s check and an activation can owe the
deletion at once. Each platform runs it under one process-wide lock - `OwedTokenDeletion`
(`push/OwedTokenDeletion.kt`, tested in `android-tests`) on Android, `@synchronized` on iOS - reads
the mark again inside it, and fetches and mirrors the fresh token inside it too, so the mirror always
names the live token. On iOS the fresh token is fetched only once APNs has answered (the APNs callback
fetches it otherwise), and `CanariSyncFcmTokenIfApnsReady` completes an owed deletion only after its
APNs guard, so a cold start never waits on APNs; `startPushService` completes it on its own before
any registration either way. On Android, the sign-out's erasure of the push secret and every adoption
of `pending_push_secret.txt` into the Keystore hold `PushSecretKeystore.handoffLock`, so an adoption
cannot store a secret after the sign-out cleared it.

`push_signed_out` is lifted only once EVERY copy of a new secret is written (`write_push_secret`), and
a secret the app could not store fails the registration (`secret-not-stored`): it is not counted, and
the next attempt registers again. While signed out, the iOS PushKit handler reports any VoIP push to
CallKit - Apple requires it - as a placeholder with no caller and ends it at once.

The native background paths that could re-register a token (`onNewToken`, the boot receiver,
`CanariPersistFcmToken`) need a push context and a secret, so after a sign-out they do nothing; they
now look for the secret only once a context exists, so a signed-out device does not log a Keystore
fault it does not have.

**What no code here can do.** The iOS Notification Service Extension cannot suppress an alert
without the filtering entitlement: a push already in flight is drawn with the server's fallback
text, never decrypted (its context and secret are gone). Proven by compiling on Android
(`compileArm64DebugKotlin`) and by Rust tests of the file half; the iOS half compiles only in CI, and
both halves run only on hardware.

## One row arriving through the push, the pull and the socket (measured 2026-09-08 to 2026-10-06)

**On the phone, the overlap reaches openmls.** NOTIF-7 (backgrounded, push, tap, foreground), 2026-09-08, left six `severe` lines on A1: two frames at one epoch (group 2bd5add9, `msg_epoch=196 group_epoch=196`, generations 7 and 8), each refused with `Ciphertext generation out of bounds` / `SecretReuseError` and `MLS decryption failed at exactly its own epoch, so no redelivery can help`. A same-epoch `SecretReuseError` means the generation was already consumed, so these are duplicates, not losses (the row displayed exactly one message). On the web the same overlap is caught by the queue and files `[QUEUE] delivery ... arrived twice`, a notice; on the phone nothing catches it first, so the same defect costs a `PASS-DIRTY` on the web and severe lines on a handset. Re-measured on `00a86a1a8` (2026-09-23, NOTIF-7b killed): two severe lines instead of six, same shape, 21 ms apart - the count moved, the mechanism did not.

**Who consumes the generation (code read 2026-10-06, after NOTIF-10 went `FAIL` on the Mi 9T twice, `7ab8f1780`).** The push path persists nothing: `background.rs` (`decrypt_push_message_with_key`, "These never persist `mls.bin`") decrypts in memory and discards the manager; only the outbox batch and the Welcome paths call `save_encrypted_with_key`. A push decrypt answering `SecretReuse` was refused because ANOTHER ENGINE persisted that generation first: the JS/WebView engine (socket drain, catch-up pull) or the `MlsBackgroundWorker`. The 2026-09-08 reading, which blamed the Kotlin service writing the state back, was wrong, and the fix it proposed (acknowledge the row at the cache write, or consult the FCM cache by `messageId` + `groupId`) is withdrawn. What survives: the frames ARE the same ids end to end (`queuedMessageId` in `CanariFCM` is `qId` in `[QUEUE]`); `BaseMlsService.deliveries` cannot see a consumer in another layer; and `read_and_clear_fcm_cache` cleared BEFORE the JS had persisted anything, so a crash between that clear and `saveMessage` lost the plaintext for good - closed 2026-10-18 by `take_fcm_cache` + `ack_fcm_cache` (read, persist, THEN clear; see the cache paragraph above).

**The generic banner is a straight line, not a leak.** `RefusedForGood` (`mls-refused-for-good`, kind `SecretReuse`) on a VISIBLE push skips the ladder and the worker (#1394) but falls through `decrypted == null` in `handleMlsFrame` to `buildFallbackText` -> `Fallback notification: Nouveau message de <sender>` -> `showMessageNotification`, suppressed only when `MainActivity.isInForeground` is true at post time. NOTIF-10, 2026-10-05, both runs: four pushes refused `SecretReuse` at one epoch (20, then 26), 0.5-1.4 s apart, four fallback lines, only the last suppressed - three nameless banners posted while the app was not yet foreground. The Mi 9T logcat shows the JS engine's `[QUEUE] Processing` about 1.4 s before the first push refusal and a real banner (`notifyMessageFromWebSocket`) 56 ms BEFORE the push's generic line, which is why the shade showed both.

**Decided and implemented 2026-10-06 (design b, #1550)**: `push/GenericBannerLedger.kt` pairs the real banner and the generic one in either order, and one batched real banner answers every refused push it covers (`covers`). Kotlin-side only; the service cannot be compiled outside the Tauri Android project, so the ledger is JVM-tested. One on-device NOTIF-10 re-read is owed (the batched-banner half was added after the `messages=5` reading); the Mi 9T third pass on `v1.0.4-alpha.5` read NOTIF-10 failing in a new shape (#1555).

**Real banners that no push was waiting for are remembered, bounded (2026-10-09, NOTIF-10 `FAIL` of 2026-10-07).** With the push channel cut, five messages each got their OWN real banner (`covers=1`) while NO push was in flight, so they left no credit; the pushes then arrived ~9 min later, were refused `SecretReuse`, and the shade ended with the summary plus one generic `Nouveau message de ...` nothing would replace. A refusal PROVES the other engine held that generation, so a real banner for the group exists or is being posted: `GenericBannerLedger` now keeps, per group, a count of real posts no push claimed (`unclaimed`, capped at `MAX_UNCLAIMED = 8`), a refused push with no credit consumes one and posts nothing, and `groupCleared` / `allCleared` forget them when the group's notification is cancelled or the app opens (`cancelConversationNotification`, `cancelAllMessageNotifications`) - no clock. The ACK-won-race case the old rule protected now costs at most one swallowed generic line for a message whose real banner the refusal proves. Proven in `GenericBannerLedgerTest` (the 2026-10-07 case is a test; `cd frontend/src-tauri/android-tests && ./gradlew test`); the two cancel call sites are in the service and were NOT compiled from here. Owed: `bun archive/notif.mjs 10` on the Mi 9T, which must end with no generic line in the shade.

**The web-side overlap (HEAL-NEW).** One line on W3 on every HEAL-NEW run with a fresh device pulling while a socket is live: `[QUEUE] delivery ... arrived twice - the pull listed a row the socket had already handed in ...; not decrypting it again`. Nothing is lost or decrypted twice, but it is the visible end of two delivery paths overlapping BY CONSTRUCTION, and a race that heals cleanly is still a defect. Declaring it `ignoringExpectedLog` would demote a real overlap to keep a cell green, so HEAL-NEW-2 stays `PASS-DIRTY` until the overlap goes. **The direction is small**: the duplicate is caught at the DRAIN, by a queue that already holds the row; the pull that lists it again could ask the same question one step earlier (a row already queued for this device is not a row to queue). Both halves are in memory in the same module, so it is a membership test, not a new ledger. **Owed before the change**: the RATE against the population - `notableCount` on the same record was 91, so the counted-not-printed tail holds the real number.

## A salon notice goes when its message is read elsewhere (2026-12-06)

Owner's report: a community message notified on one device and read on another left the first device's notice standing, and it went only when a newer message was read or the owner wrote. **Cause.** A salon read on a device that has the salon open is signalled on arrival (`claimChannelReadSignal`, then `POST /channels/:id/read`, then a silent `channel_read` push). That push carried only the salon, so the phone cancelled the banner and recorded NOTHING. The frame follows the message's own push by tens of milliseconds (measured on a Pixel 6a, 2026-10-09: push .069, `channel_read` .103, banner posted .147), so the cancel found no banner and the post that followed was not refused; the marker `claimChannelReadSignal` keeps per salon then made the read "already signalled", so nothing ever signalled it again. A newer message read, or the owner writing (which moves the mark and brings the socket's `channel.read`), is what finally removed it. The socket's own `channel.read` covers this race only while the WebView is alive; a backgrounded phone has the push alone.

**iOS (same day).** The salon banner keeps `createdAt` in `userInfo` (the APNs payload spreads the push data at its root, and the extension keeps it; the wake path merges the fetched frame into it). If no delivered banner of the thread carries one, the removal falls back to the whole thread and logs it. `canari_push.mm` `channel_read` passes `readAt` to `CanariCancelConversationNotificationUpTo`: a delivered banner of the salon thread is removed only when its `createdAt` (ms, in `userInfo`) is at or below the read; a later or unstamped one is kept; no `readAt` removes the thread as before. The refusal half (a later delivery at or below the mark) cannot exist on iOS yet: an extension cannot withhold an alert push without Apple's filtering entitlement ([N1](../protocols/content-free-push.md)). Written without a compiler: `compile-ios-app` in CI is the gate.

**Fix, at the source of the race and not with a timer.** The read instant travels with the signal: the client sends `{ at }` (the newest message read, a salon row's server `createdAt`) to `/read`, the server puts it on the push as `readAt` (only a positive integer, clamped to its own clock plus a minute with a WARN, so a far-future value cannot silence a salon; "mark all as read" sends none and keeps clearing the whole salon), and `ChannelReadFrame.readOf` turns it into a `ReadElsewhereMarks.Read` on the stamped clock. The service then calls `cancelConversationNotification(..., read)`, the same record-then-weigh path a socket read takes: the mark is recorded, so a post at or below it is refused, and a banner holding a newer line keeps it (a read of a middle message). A frame with no `readAt` (an older web client) is the old plain withdrawal. DMs and groups are unchanged (their read already carries a mark). Pinned by `ChannelReadFrameTest` (JVM), `channel.service.spec.ts` (`readAt` only when a positive integer), `ChannelService.readMark.test.ts` (the body) and `useMessaging.latePost.svelte.test.ts` (the arrival signal carries the instant); each fails without its line. The reading is owed on the Mi 9T: backlog.

## The group summary never alerts (measured on a Pixel 6a, 2026-10-09)

Logcat 12:16:49: a `type=channel` push at .069, a `type=channel_read` at .103 (`cancelConversationNotification` id=1035, which calls `refreshBadgeSummary`), the message banner posted at .147, then Android logged "Muting recently noisy" on the summary id 9999. The summary was rebuilt by every post and cancel with default alert behaviour, so each rebuild counted as a noisy post and tripped the platform's rate limit on the group. `refreshBadgeSummary` now sets `setOnlyAlertOnce(true)` and `GROUP_ALERT_CHILDREN`: only a child line may sound. No change to the message repost: a message already announced and cancelled by a read push is refused by the alerted ledger (`hasAlreadyAlerted`), and one not yet announced is rightly its first alert, so a second `setOnlyAlertOnce` there would only hide a real first sound.

## Back to the top: a re-tap of the open tab, and the iOS status bar (owner, 2026-11-04)

An iPhone user had no quick way back to the top of the feed. Two gestures, NO button (owner), ONE action (`scrollPageToTop`, `lib/navigation/scrollToTop.ts`). Section navigation is a closed chantier ([section-navigation](section-navigation.md)); this adds a gesture, not a menu.

- **Re-tap of the tab the reader is on** (`handlePlaceTap`; native iOS bar, `BottomNav` on web and Android, `AppSidebar` on desktop). The web bars' links only DECLARE themselves place links (`data-app-place`, `PLACE_LINK_ATTRIBUTE`); the decision is made by `handleAppLinkClick` (`openExternal.ts`), the document's capture listener that owns every in-app link click and stops it. The first build put the gate in each anchor's `onclick`, which that listener never let run: on the Mi 9T (`1.6.4-alpha.3`) three re-taps of the open Feed tab logged `[appLink] In-app navigation`, no `[scrollToTop]` line, and the page stayed at 1378 px. The test dispatches a real click on a place link with that listener installed. A re-tap first closes any open history overlay and stops there (the same-URL navigation it replaces used to drain them). Otherwise the first re-tap scrolls the page to the top (smooth, instant under reduced motion); a re-tap while ALREADY at the top refreshes the feed, like Instagram, through the SAME function as pull-to-refresh (`refreshPosts`, registered by the feed with `registerRetapRefresh`), one refresh at a time, a failure warned. `scrollPageToTop` itself never refreshes. A tap from deeper in the place (`/posts/<id>`) still navigates back to it; ctrl/meta/shift/alt and non-primary clicks on the web links are left to the browser. The native bar delivers a re-tap because `UITabBarDelegate.didSelect` fires for the selected item too (owed one reading on an iPhone). Other places get the scroll where they scroll in the layout's box (communities, dashboard); the chat list scrolls in its own panel, so it is not covered, and only the feed registers a refresh.
- **iOS status bar tap**: the app's pages scroll in ONE inner box (`.page-scroll-wrap`, `+layout.svelte`) and the document never moves. **WebKit does not answer the tap for that box (measured)**: on two throwaway bench builds of the iPhone 12 (2026-11-04, dev), with no catcher, the scrolled feed did not move on a tap at (200,20) - neither with the web view's own `scrollsToTop` left at its default (the state before #3013) nor with it switched off, although WebKit gives the box a native scroll view of its own. So the patched plugin mounts a `StatusBarTapCatcher` in the tab bar overlay and switches the web view's `scrollsToTop` off. Since iOS 13 the tap is a scene action (`UIStatusBarTapAction`), not a touch: no hit test runs. The first build's catcher (`1.6.4-alpha.3`) was a 1 pt strip at `alpha` 0.01 and the page did not move; `alpha` 0.01 is stored as a `Float` below UIKit's 0.01 visibility threshold, the most likely single cause. Since `1.6.4-alpha.4` the catcher has `alpha` 1 on a clear background, covers the whole status bar (top edge to the safe area's top, full width, at least 1 pt) and always keeps vertical range, and **the tap scrolls the feed to the top (measured on alpha.4)**. That UIKit picks the scroll view under the tap's x position is inferred from behaviour, not documented. The catcher refuses the native scroll and triggers the `statusBarTap` plugin event; the page runs `scrollPageToTop('status-bar')`, which never refreshes and is skipped while a history overlay is open (the page behind would move unseen). A full-screen modal that is NOT on the history overlay stack is not detected: the tap scrolls the page behind it.
  - **The catcher's log line was there and read as absent.** alpha.4's `NSLog("[pendi-nav][native] status bar tap caught ...")` arrived as `Canari{Foundation} <private>`, 1.8 ms after `Received action(s): UIStatusBarTapAction`, the only such line of that process in the capture: **a Swift `NSLog` is redacted WHOLE on a store build**, literal text included (the Objective-C `[CanariIOS]` lines are not). The plugin's lines now go through one `Logger` (`PendiNav.log`, category `pendi-nav`), whose literal text is public, and `nativeLogContent.test.ts` scans the plugin. Read on a bench build of that change (iPhone 12, dev, 2026-11-04): three taps on a scrolled feed, three `Received action(s): UIStatusBarTapAction` each followed within 2 ms by `Canari{Canari} [pendi-nav][native] status bar tap caught, reported to the page`, and the feed back at its top.
  - **It takes NO touch, and the dead band under the status bar is iOS's, not ours (measured).** `PassthroughView.hitTest` returns nil for everything but the bar and the account button, so the catcher never enters a hit test. On alpha.4 a horizontal swipe STARTING at y 30 did nothing on the feed as on the camera tab, while the same swipe at y 400 changed tab. On the throwaway build with NO catcher (the pre-#3013 native state) a debug probe logging every overlay hit test with y < 100 logged nothing for a swipe at y 30 and did for one at y 90, and the swipe at y 30 changed nothing: **iOS does not deliver to the app a touch that begins in the status bar band (0-47 pt on the iPhone 12) while the status bar is shown**. It is not a `1.6.4` regression and no overlay change can fix it; only hiding the status bar on a screen would give that band back (not decided). Driven over WDA, whose touches are synthesised through the system like a finger's.

## A panel on a phone is the whole screen, and the status bar is padded ONCE (owner, 2026-11-04)

Symptom (iPhone, English): the group's "Group management" panel opened with about 70 pt of blank
above its header, below the clock. Cause: `SidePanel.svelte` left a chat panel IN the page (it had
to be, for the `xl` column), and `.page-scroll-wrap` (`will-change: transform`) is the containing
block of `position: fixed`, so `top: 0` meant "below the status bar" - `.app-shell` already pads
`--safe-area-inset-top`. `.side-panel-header` then added the inset again. Two owners, one inset.

Decided: below `xl` EVERY side panel is a drawer, portalled to `<body>` (`portalWhile`, driven by
`OVERLAY_LAYOUT_QUERY`), laid out against the window, and `.side-panel-header` is the ONE owner of
the top inset. Below 768 px the drawer has no `max-width`, so it is the whole screen; from 768 px it
keeps its 28rem card. Only a column at `xl` stays in the page. Same shell, so it covers the group
panel, the channel members, media and channel settings (`ConversationSidePanel`) and the community
settings (`SidebarCommunityAdminPanel`, already portalled). Pinned by `SidePanel.portal.svelte.test.ts`.

Two consequences, both intended. (1) The aside carries `use:coversScreen` as well as the scrim, because
the minimised call bar redefines `--safe-area-inset-top` only UNDER a `data-covers-screen` node, and the
header lives in the aside. (2) At 768-1279 px the drawer's `top: calc(var(--app-content-top) + 0.75rem)`
now resolves against the window, as the sidebar's panels always did, instead of against
`.page-scroll-wrap` (which already starts below the top bar, so it used to offset twice). The geometry
there therefore CHANGED - it now sits where its own comment says, below the bar; read it once at iPad
width. The `@md` forms also apply to a phone panel wider than 28rem (up to 767 px).

## See also

- [`frontend/architecture.md`](../architecture.md) - SvelteKit architecture, stores, routing
- [`frontend/mls-wasm.md`](mls-wasm.md) - WASM MLS client (Web counterpart)
- [`frontend/modules/calls.md`](modules/calls.md) - CallKit and call signaling
- [`services/chat-delivery.md`](../services/chat-delivery.md) - Push notification backend (FCM, APNs VoIP)
- [`cicd.md`](../cicd.md) - Mobile build workflows

## Back at a root tab goes to the background (owner, 2026-11-14)

Back at a root tab with no history used to reach `super.onBackPressed()`, which finishes `MainActivity`; tao's Android event loop then ends with `std::process::exit`, so the process died about 400 ms later and the next launch was a cold start (read on the Mi 9T, 2026-11-14). The owner chose "Arriere-plan, comme Messenger": `MainActivity.onBackPressed` now calls `moveTaskToBack(true)` on every API level once the page has no overlay left to close, and logs the decision (`Back at the root with no history ... moving the task to the background`). The overlay hand-over to the page and the pre-Android-12 call branch are unchanged. `MainActivity.kt` is compiled by no PR gate: the reading (Back at a root tab, the app listed in Recents, the process alive, a warm reopen) is taken on a phone after the next pre-release.

## An old Android System WebView shows an update screen, not a blank page (owner, 2026-11-21)

The bundle needs Chrome 111 or newer: Vite's default build target, Tailwind 4 and the MLS WASM module. On an older Android System WebView (a Galaxy S8 was reported) the engine cannot parse it, the page stays white and says nothing, and Play vitals never see it because it is not a crash. The owner chose an "update" screen over a silent failure (principle 2 of [principes](../../principes.md): a user must be told what is wrong, not left with a blank page).

**The guard is the second inline script of `src/app.html`**, ES5 only, running before the bundle. It is one more hashed inline script (the CSP hashes it from the file, `cspPolicy.js`; `csp.test.ts` counts five now). It renders a static overlay (inline CSS, DOM built with `createElement`, no inline handler): the title "Mettez à jour Android System WebView", a short explanation, one button to the https Play page of `com.google.android.webview`, and the detected Chrome major. **Only trigger 1 draws, and it needs an engine below `FLOOR`: the screen "update your WebView" is never drawn for an engine that is not old. Trigger 2 is LOG ONLY.** Neither is a timer:

1. **The version floor**: the user agent is an Android WebView (the `; wv)` marker) whose `Chrome/NN` is below `FLOOR` (111, the ONE constant, named in the script with its origin: raise it with the build target). Drawn immediately.
2. **LOG ONLY: a parse failure of the app's own module before mount.** The listeners are registered only when trigger 1 did not fire (the startup code draws and returns first on a WebView below the floor), so this path never sees an engine the floor caught and never draws. `window` `error` (capture) and `unhandledrejection` listeners classify by TYPE and SOURCE, never by message text: a `SyntaxError` whose `filename` (or, for a rejected entry `import()`, whose stack) names a `/_app/` asset. A `JSON.parse` of a captive-portal or 502 page, corrupt stored JSON, an extension or an init script are SyntaxErrors from elsewhere and draw nothing. The failure is logged at error (`[webview-guard]`) and nothing is drawn, whatever the engine (a plain browser such as Samsung Internet, a current or unknown WebView), because "update the WebView" would be wrong advice. The root layout calls `window.__canariWebViewGuard.mounted()` in `onMount`: the signal is an event the app emits, never a delay; it stops the watching AND removes the screen if it was drawn (logged at error: the floor was wrong for that engine). A failed fetch (offline, a deploy replaced the chunks) stays with `vite:preloadError` ([staleBuild](../../../frontend/src/lib/utils/staleBuild.ts)). A runtime `TypeError` from a missing API is not caught, because it cannot be told from an ordinary bug without a guess; the floor covers it. Best effort: whether a rejected module `import()` stack names the asset depends on the engine and may not match on some; trigger 1 is what covers the S8's WebView (and is the only thing that ever draws).

**Scope.** Desktop and iOS (no `Android` in the user agent): the script does nothing. A plain Android browser tab (Chrome, Samsung Internet, no `; wv)`): trigger 1 does not match and trigger 2 only logs.

**The link.** `https`, never `market://`: wry lets the navigation start and the WebView then shows `ERR_UNKNOWN_URL_SCHEME` in place of the app (the reason `PLAY_STORE_URL` in `appVersion.ts` is https; a synchronous throw of the opener call leaves the click alone, so the `href` is followed, and is logged). The bundle's own opener (`openExternal`) is not there when the bundle failed, so in the Tauri shell the click calls the same `plugin:opener|open_url` command through `__TAURI_INTERNALS__` (allowed by `opener:allow-open-url`), and a plain browser follows the `href`.

**Strings.** `app.html` runs before Paraglide exists and the project has no other pre-bundle string mechanism, so the guard carries a two-entry table (`fr`, `en`, chosen from `navigator.language`, English unless it starts with `fr`). Its entries are the Paraglide messages `webview_outdated_title|body|button|version`; `src/lib/security/webviewGuard.test.ts` pins each entry to `messages/fr.json` and `en.json`, so editing one side fails the suite. No source names the keys (the table is a string in `app.html`), so they sit in `frontend/dead-code-allowlist.json` with that reason.

**Tests.** `webviewGuard.test.ts` reads the script out of the real `app.html`, parses it with acorn as ECMAScript 5 (ES2015 syntax fails the test), and runs it in a `vm` context standing in for a page: the floor decision on a table of user agents, the SyntaxError triggers, "nothing once mounted", "nothing on desktop or iOS".

**Native side: log only.** `CanariApplication.logWebViewVersion` logs the WebView package and version at startup, at info level (`adb logcat -s CanariApplication`, whatever `TAG` holds). It is not sent with the device registration: that payload is being changed in another pull request, and the page already knows the version from its user agent.

## How the last process ended is written at the next start

`[APPLOG] the previous session ended while on screen (killed or crashed)` could not say which, and a
death IN FRONT is not an Android background reclaim (the 1.8.2 log of a MiGallery handoff,
[sessions](../sessions.md#one-tap-is-one-open-the-handoff-has-an-in-flight-guard-owners-log-of-2026-11-27-184)).
Android 11+ keeps the reason of each of an app's last deaths. `CanariApplication.reportPreviousProcessExit`
reads them (`ActivityManager.getHistoricalProcessExitReasons`, the newest of the MAIN process among five)
in the storage-backed start-up, after `logWebViewVersion`, and writes ONE line through the push
service's own log (`FcmLog`, the file the page takes into the in-app log as `[NATIVE_PUSH]`):

`[PROCESS_EXIT] the previous process ended at <local time>: reason=<name> importance=<bucket> status=<n>`

- **Pure formatter** `fr.emse.canari.push.ProcessExitLine` (JVM-tested, `ProcessExitLineTest`): the
  reason's name (`low-memory`, `native-crash`, `anr`, `user-stopped`, ... - an unknown code keeps its
  number), the importance bucket the process had when it died (`foreground` ... `cached`), the status
  (the signal for a kill, the exit code for a self-exit) and the instant. No description string - the
  system fills it with free text - and nothing of the app's content, so the line is safe under the
  native log-content rule.
- **Which level.** A WARNING must accuse something. Crash, native crash, ANR, initialisation failure and
  excessive resource usage are `W` whatever the process was doing. A kill by the system (low memory,
  a signal, a dead dependency) is `W` only when the process was one the user could see or hear
  (importance at or below `perceptible`); a CACHED or service process reclaimed is the system working
  as designed and an `I`, recorded on purpose (`FcmLog.iRecorded`). A stop the user, the app or an
  update asked for is an `I`.
- **Once per death, by identity.** The SET of the instants of the deaths reported is durable state
  (`canari_one_time_steps` / `process_exits_reported`), compared for EQUALITY, never ordered: a clock
  corrected backwards cannot silence a later death. Every record read that is not in it is reported,
  oldest first, so several deaths during direct boot are all said. **It was the newest identity only
  until 2026-12-03** (`last_process_exit_reported`, `pid:instant`), and everything in front of it was
  new: once that record was no longer among those read, every record read was reported again - the
  owner's 1.8.4 log of 2026-12-02 carried the same `excessive-resource-usage` death at several later
  starts. The set keeps only the identities still listed (`ProcessExitLine.remember`: the system's list
  only loses its oldest records), and the old marker seeds it once (`ProcessExitLine.seeded`: its record
  and every older one count as reported) and is then removed. The set moves only once the line REACHED the in-app log (`NativePushLog.recordLine` answers
  its success); a refused append is tried again at the next start. Each silent return (before Android
  11, no manager, no main-process record, already reported) leaves a logcat-only `Log.d`. A low-memory
  kill is `W` for a `top-sleeping` process too. The time carries its UTC offset.
- **Never fatal, never noisy.** A failed read is one error line by class (`FcmLog.e`, so it reaches the in-app log); a locked (direct boot) start
  defers with the rest of the storage-backed work.

Tests: `ProcessExitLineTest` (the line, every documented reason named, the importance thresholds, the
level table, once-only whichever records are read beside it, the seed from the old marker). The Kotlin
compiles locally (`:app:compileArm64DebugKotlin`). Reading owed
on the Mi 9T: reading entry.

## The background join says WHY it failed (owner's log of 2026-11-27, 1.8.4)

`nativeProcessWelcomeBackground` used to answer a bare boolean, so the push service logged
`processReceivedWelcomeBackground: join failed group=...` at error with no cause, and the Rust line
that held it was lost in a killed app (no logger yet; one is installed at `JNI_OnLoad` since 1.8.4,
[below](#the-rust-half-of-a-push-in-a-killed-android-app-logs-184)). It answers
a token classified where it is thrown (`BackgroundJoinError`): `joined`, or `failed:<cause>:<prospect>`
with the cause `write-refused` (foreground active, `mls.bin` moved: NOT_YET, warn - the app's own load
joins the group), `welcome-refused` or `state-unreadable` (never from this state: error).
The cause comes from the TYPED `MlsError`, never from the call site (`SendProspect::of_state_load`
for a load or a re-seal, `of_welcome` for a refused Welcome, the send path's own reading: a stale
`mls.bin` with no matching key package is the untyped `OpenMls`, so NOT_YET). The answer is a CLOSED
contract, `libs/contracts/background-join-answer.cases.json`, read by the Rust and the Kotlin tests;
`BackgroundJoinAnswer.kt` reads it, and a token outside it is `Unreadable`, said at error with the raw
text (a null from a failed string build included, which Rust logs instead of panicking across the FFI). A Welcome for a group the state already holds is a
success (`process_welcome` answers it `Ok`), so it never reaches the failure branch. The levels are the same on the send and the join path: NOT_YET is warn, never-from-here is error. The
send path says ONE warn line (`drainOutboxBackground: batch encrypt failed (<prospect>: <cause>) -> N
message(s) stay queued`): an info line reaches logcat only, so the cause would vanish from the exported
log, and NOT_YET also covers untyped OpenMls faults.

### The other push entry points answer a typed cause too (1.12.5)

Seven more `Java_fr_emse_canari_*` entry points answered a bare boolean: the key-group join's
`nativeKeyGroupJoinSettle` and `nativeFinishKeyGroupJoin`, the pending-DB sweep
`nativeProcessBackgroundTasks`, the outbox mirror's `nativeWriteOutboxMirror`,
`nativeAppendOutboxJournal` and `nativeFoldOutboxMirror`, and `nativeAppendPushLog`. Each now answers
ONE token, `ok`, `declined:<cause>` or `failed:<cause>` (`mobile/native_answer.rs`, a closed cause
enum per entry point), and the Kotlin caller logs the cause it gets (`NativePushAnswer.describe`).
The cause is chosen where it is thrown, as a type: `finish_key_group_join` and `cleanup_pending_db`
return a `Failure<Cause>`, and so does the ledger edit under the settle (`with_ledger`: `lock-poisoned`,
`ledger-unreadable`, `ledger-unwritable`); the outbox mirror's and the push log's inner functions fail
only from the file system, so their single `io` cause is named at the shim. A string the shim cannot
build is logged in Rust too (`native_answer::jni_token`), and `NativePushLog` says each distinct
cause once. `declined` is a refusal that is a FACT, never logged as an
error: only the settle has one, `slot-moved` (a switch parked the ledger; the state is elsewhere).
The SAME refusal in the finish is `failed:slot-moved`, because there the server already holds this
device's leaf. A token outside the entry's sets (a newer build, a null, a cause of another kind or
entry) is `Unreadable`, said at error with the raw text. The contract is
`libs/contracts/native-push-answer.cases.json`, read by the Rust test (`native_answer.rs`) and the
Kotlin one (`NativePushAnswerTest`); an entry point added to one side only fails both. The predicates
(`nativeForegroundGuardHolds`, `nativePageRingsInApp`) stay booleans: they answer a fact, not a
success.

## The Rust half of a push in a killed Android app logs (1.8.4)

**The hole.** `tauri_plugin_log` installs the logger when Tauri starts. A push in a dead app calls
Rust through JNI in a process where Tauri never starts, so every `[PushBG]` line of
`mobile/background.rs` went to the `log` crate's no-op logger - exactly the lines a killed-app
notification defect needs.

**One logger for the whole life of the process** (`src-tauri/src/process_logger.rs`):

- `JNI_OnLoad` - the first Rust code any push can run - installs `ProcessLogger` as the global logger,
  before it logs anything. Until the plugin's sink exists, a record goes to logcat through
  `android_logger::log`, the very call the plugin's own stdout target makes, so a line reads the same
  either way; `openmls` is filtered as the plugin's builder does (`level_for("openmls", Off)`), and the
  level is Debug.
- A NORMAL start must not break on it: the plugin's setup returns an error when its own
  `set_boxed_logger` finds the slot taken. So on Android the plugin is no longer registered in the
  builder chain. The first thing `setup` does is `Builder::split` (the same configuration,
  `log_plugin_builder()`, shared with desktop and iOS, which keep the ordinary plugin), hand the sink to
  `ProcessLogger::attach` and register the split plugin. From then on a record goes to the plugin's sink
  (logcat, the log file, the WebView) and NOT also to the fallback: one write per record.
- A second attach is refused and said at error (setup ran twice); a failed `set_logger` at load is
  written to logcat directly, there being no logger to tell.

**What reaches only logcat, stated.** The plugin's sink needs the `AppHandle` (the log directory, the
WebView), which exists only in `setup`, so it cannot be attached earlier: the Rust lines of the other
plugins' initialisation, and EVERY line of a killed-app process (no WebView lives there to carry a line
into the in-app log), go to logcat only, in the plugin's own `[target] message` shape so one grep works on
both phases. The exported in-app log therefore never contains a killed-app push's Rust lines; what that
push says to the in-app log is the Kotlin service's file (`NativePushLog`). The level and the silenced
`openmls` target are one constant each (`process_logger::MAX_LEVEL`, `SILENCED_TARGET`), read by the
plugin builder too. A source test (`android_never_builds_the_plugin_as_a_logger`) fails if
`log_plugin_builder().build()` ever becomes reachable on Android, which is what would bring the second
`set_boxed_logger` back. Dependency: `android_logger` at the version the log plugin already locks.

**Built since.** The other native entry points that answered a bare boolean answer the same typed token ([above](#the-other-push-entry-points-answer-a-typed-cause-too-1125)).

Tests: `process_logger::tests` (a record before the sink reaches the fallback; after it, the sink only;
a second sink is refused; the fallback drops `openmls` and trace as the plugin does, and a module merely
starting with the same letters is kept). Android-only code compiles on CI's Android job. Read on the Mi 9T
(2026-12-01, `1.8.5-alpha.3`; [readings](../device-verification.md)):
a killed-app text push logged `[PushText]` and `[mls_core::state]`, and a re-admission Welcome logged `[BG_JOIN]`.

## sqlx does not log its statements (1.9.0-alpha.5, 2026-12-06)

sqlx 0.9 (#4503) logs EVERY statement at debug under the target `sqlx::query`: about 112 lines per cold
start on the Mi 9T, none of them naming anything a reader could act on (the code's own lines already say what
a statement was for). Two sources, two fixes, both leaving a SLOW statement (past one second) at warn:

- The pools the app opens itself (`mls_pending.db`, in `lib.rs` and `mobile/background.rs`) take their
  options from `state::sqlite_options`: `log_statements(Off)` and `log_slow_statements(Warn, 1 s)`.
  `the_native_pools_do_not_log_each_statement` pins it (mutation-checked: Debug fails it).
- The pool `tauri-plugin-sql` opens for the web side takes no such option, so the logger caps the target at
  warn: `level_for("sqlx::query", Warn)` in `log_plugin_builder`, and the same cap in the Android process
  logger's fallback sink before the plugin attaches (`process_logger::QUIET_STATEMENT_TARGET`).

The reading that proved the cause is in [device-verification](../device-verification.md); the count of `sqlx::query` lines in a cold start's logcat on the next alpha is the check (expected 0).

## An unresolvable host is not a held lock, and a 429 is not retried (1.9.1)

The background Welcome answer (`processWelcomeRequestBackground`) asks the server for the Redis add-lock. `acquireAddLock` used to return `null` for a held lock, an HTTP refusal and a phone that could not resolve the name alike, and the caller logged all three `Redis lock not acquired` and retried three times. It now returns an `AddLockAnswer` (`push/AddLockAnswer.kt`, JVM-tested by `AddLockAnswerTest`), classified where it is thrown: `Acquired`, `Held` (201, not acquired), `Answered(code)`, `Unreachable` (an `IOException`, via `ServerFetch.ofThrowable`), `Unreadable`. Only `Held` is retried; the others abort at once (a timeout or reset is transient, but one attempt is kept on purpose: the foreground path takes over the Welcome, so a clock-driven retry would only add load) with the typed answer in the log. A non-201 body is never read, so the `IOException` of an error stream is not mistaken for a network failure.

The `FCM token registration failed HTTP 429` x3 of the 1.6.8 logs was already closed on the TS side: a 4xx (429 included) is a `refused` answer in `FINAL_FAILURES`, sent once and never laddered (`PushNotificationService.refusal.test.ts`, now with a 429 case). `refreshTokenOnBackend` (native) sends once and does not retry.

## The seven lines of the 1.9.2 log (owner's Mi 9T, 2026-12-09)

Each line was either explained and made one honest line, or fixed where it starts. None was muted.

- **`[MAIL-HTTP] POST /service/soap failed HttpProtocolError: HTTP ended: inside a line`** (51 W,
  about 70 ms after `[MAIL-WATCH] stop`). The watch closes its own channel; the read in flight then
  ends. `ResponseReader.endedError` (`mail/http1.ts`) types that end `closed_by_us` AT the throw,
  from the stream's own `end.kind`, never from a message; `exchange` logs it at debug. `classifyMailFailure` maps it to the `cancelled` kind (never `transport`): the watch loop ends its run, `checkOnce` logs it at info, the outbox treats it as a wait, and no screen offers a retry.
- **`[GROUP_LABEL] ... undated stored name`** repeated at every cold start. The row is erased once
  (`eraseStaleStoredName`, `chat/conversations.ts`), from a microtask because the reader runs inside
  a `$derived` where Svelte 5 forbids a write.
- **`[DELETE] groupDeleted notice ... NOT delivered`**. A 410 is an answer ("already done"): one quiet
  line, no warning; any other failure is one warning, once.
- **`[ConversationMediaPanel.download] media not shown`** x8 for one id. One load rejects every
  waiter with the SAME error object, so `logMediaFailure` reports an error object once.
- **`[nativeGround] no opaque ground at the bottom edge`** (7 W at a cold start). A hit test that
  returns nothing is no evidence about the ground. Hidden document: debug and one re-read on
  `visibilitychange`. Visible with an empty body: a `requestAnimationFrame` re-read until the layout
  mounts a child. Visible with a mounted layout that still hits nothing: a warning, no polling. That a
  notification-launched start is the hidden case is UNMEASURED (inferred from the cold-start log, not
  read from `visibilityState`). A hit element with nothing
  opaque under it still warns.
- **`[download] the provider took N bytes but records 0`** (E). The Downloads provider records the
  size from a close listener on its own thread, so asked right after the close the column can still
  be the 0 it was created with. `write_staged_document` (since replaced by `save_staged_document_as`, which answers the same fields) also answered `onDisk` (a read
  descriptor's own size). Whole file and lagging record: one warning; short file: the error.
  What stays unmeasured: whether the column always catches up. The save dialog is the owner's hand.
- **`[TAURI] Couldn't find callback id`** (20, a different id each time, one page, no reload,
  after entering /mail). NOT established from source: the mail socket's channel and the invoke
  response callbacks both unregister themselves in the runtime (`Channel` on its end marker,
  `invoke` on its first answer), and the warning cannot be reproduced on the bench account
  (no mailbox). `tauriCallbackAudit.ts` stamps each registration in the runtime's exposed registry (the Error is kept unread: its stack is formatted only when the runtime warns),
  and when the runtime warns it adds ONE info line (the runtime's own warning is the accusation) naming the id's age and the frames that registered
  it: seconds old means a stream (channel) whose callback was dropped, milliseconds means a native
  command answered twice. The next log decides the owner; muting the line would hide it.
  (1.10.1: the audit line never reached the log; see the 1.10.0 section below, which holds the mechanism now.)

## The 1.12.4 logs (owner, Android, iOS and web, 2026-12-25 to 31)

Six lines read against `main`. Fixed or made to say more: items 1, 2, 4, 5. Explained, unchanged: 3, 6.

1. **`[LOUDNESS] a video routed and SILENT: ... refused resume() ... AudioContext is closed`**
   (`video/loudnessPlayback.ts`, `LoudnessAudio.playing`). The closer is `released()` itself: the last
   routed element unmounts (a reel swiped past) while the `resume()` a play asked for is still in
   flight, the context is closed by design, and the pending promise rejects. No video was left on it,
   so none was silent. The rejection now accuses only when the context is still the live one AND the
   video still plays through it; otherwise it is one debug line. A video that does play keeps its route.
2. **`[reel-backdrop] N blank reads`** (`ReelBackdrop.svelte`). A genuinely dark video (a fade-in, a night
   shot) reads as all-black on presented frames, but so can a surface-backed decode the canvas cannot read
   (an Android WebView quirk), and nothing tells them apart. The read now tells OPAQUE black (`black`) from
   alpha 0 (`blank`, nothing read: the `blank reads` warning). Both are retried on the same five presented
   frames. A `black` run is warned ONCE per session ("5 opaque-black reads: a dark video or a
   surface-backed decode ..."), later runs are debug lines with the running count.
3. **`[DEVICE_NOTICE] a key of this account this device never kept ... (first-sight | pinned)`**: expected,
   not a defect. It is the 2026-12-24 own-device record ([own-device fingerprints](../protocols/own-device-fingerprints.md))
   doing its job: a key of the owner's own account that the baselined local record does not hold alerts
   once and is then kept, so a second line for the same key never comes. A fresh browser profile or tab
   storage is a NEW device with a new key, hence one alert per web session (two tabs, two days = two
   devices). `pinned` is the same rule for a key this device pinned from another group's tree that the
   baseline did not list (a device idle beyond the list's 30 days, in no tree). Warn is the level the
   decision chose for a security signal. Not changed; if a `pinned` line ever fires for a device the owner
   knows, the baseline's coverage of idle devices is the thing to widen.
4. **`[MAIL-SOCKET] ended {"kind":"failed","detail":"[N chars]"}`** (`mail/tauriSocketTransport.ts`,
   `commands/mail_socket.rs`). The detail is the OS error's prose, redacted by the stored log. The native
   end now also carries `kind`, the `io::ErrorKind` class (`TimedOut` is the keepalive's verdict on a dead
   path, `ConnectionReset` a peer that dropped), and the line reads `ended: read_failed (TimedOut)`. A
   build older than this one sends no `kind` and says so: ONLY NEW NATIVE BUILDS name the OS error, older
   builds still log the redacted line.
5. **`[STUCK_READ] condemned GET ... after 157 ms`** (`utils/trackedFetchCore.ts`). By the 2026-12-26
   decision ([weak network, 14](offline-and-weak-network.md)) the proof is a later request's head, with no
   timer and no age floor, and the page itself names this cost: a heavy GET ahead of faster neighbours is
   cut and replayed once. Three at once on a resume is a dead-pool signature OR three slow reads, and the
   warn alone cannot tell them apart. So the debug line after the re-send now carries the pair that does:
   `answered 200 N ms after its re-send (condemned after M ms)` (tens of ms: a dead socket, the condemnation
   was right; about M: the read was merely slow and was cut for nothing). An age floor would be a clock the
   design refused: it waits for that pair in a next log.
6. **`[TAURI] Couldn't find callback id N`**: not established, unchanged. The audit of #4691 adds the id's age
   and registering frames next to every such line; this log's cause is read from that line, not guessed.

## The six logs members submitted (2026-12-19)

Six production logs (android 1.10.1, 1.10.2, 1.11.1 x2; ios 1.10.1; web 1.11.1), read as aggregated patterns. Changed: the web mail relay token ([mail](../mail-client-transport.md#the-relay-token-is-asked-at-every-open-2026-12-19)); `staleBuild.takeNavigationReload` (a tab behind a deploy loads the new build with its next navigation, once per build, even after the reload prompt was declined; `routes/+layout.svelte` `beforeNavigate`); an untitled attached form with no answer and an FCM registration with no answer are `warn` (a transport failure is no defect); the WebKit stream loudness sentence is said for the session's first stream and counted for the rest (`LoudnessAudio.noteWebKitStream`). Read, not changed: `[QUEUE] ... arrived twice` (`pull:done`) came from clients paging the pull by a ms-truncated date, which #4998 (keyset cursor, in 1.11.2) replaced, so the 1.10.x counts are expected to vanish and the 1.11.1 ones are the reading to take against 1.11.2; the boxless-row line is already once per row (#4866) and its cause is still the open one above; `[GROUP_LABEL] ... undated stored name` repairs the row once per group; `idbConnection.closedBySystem` is WebKit closing a connection, reopened by the next transaction ([offline](offline-and-weak-network.md)); `keystore_empty` is the saved unlock being unusable and lands on the PIN keypad; `[WS] N pings without server response` is the zombie detector. Filed: [mail cut](../mail-client-transport.md#the-web-relay-cut-is-the-school-servers-reset-2026-12-24) (the relay never ties a socket to its token, so the hourly expiry is refuted). **Also fixed (second round, with the PROCESS_EXIT reasons of the same logs: user-requested/cached 102, other/cached 72, low-memory/cached 70, exit-self/foreground-service 12, package-updated 9, exit-self/cached 1; no crash, no ANR):** the 78 "ended while on screen" were all cached or service deaths, so the page's marker was wrong, not the process. `reportPreviousSessionEnd` now takes the native verdict (`window.canariProcessExit.take()`, once per process; `ProcessExitLine.diedInFront` decides: a crash, native crash, ANR, initialisation failure or excessive-resource death, or any death at foreground/visible importance) and says an `I` "ended in the background" line otherwise; only a death in front still accuses. The 12 `exit-self` from a foreground service are tao ending its event loop with `std::process::exit` when the activity is destroyed (see "Back at a root tab goes to the background"): the app does not call exit itself, and the service keeps the process importance at foreground-service until then. The unreadable attached forms are withheld by the server (`PostsService.serveReadableForms`, the rule of `FormsService.readVerdict`), so the client line only remains for an older server (a form made draft or deleted can still show on a cached feed page for its 30 s: form changes do not sweep the feed cache, and the summaries answer is the client's own fallback). **Third round:** a deleted form is absent for managers and admins too (`deletedAt: IsNull()`, as `FormsService.get`); the forced document load of a stale tab is for a link or a goto that changes the page (a hash-only link keeps its guard); the WebKit stream sentences are said again when a later stream's outcome differs; `play() refused` with `NotAllowedError` on a MUTED ambient video is the engine's standing refusal (Low Power Mode, data saving), said for the first of the session and counted (`isStandingAutoplayRefusal`), while `NotSupportedError` and an unexplained `AbortError` stay a warning each; the relay's end line names its cause and lifetime ([entry](../mail-client-transport.md#the-web-relay-cut-is-the-school-servers-reset-2026-12-24)).

## The lines of the 1.10.0 log (owner's Mi 9T, 2026-12-10)

Six recurring lines, read against `main` (the build that wrote the log predates #4691).

- **`[MAIL-HTTP] POST /service/soap failed HttpProtocolError: HTTP ended: inside a line`** (79 W, after
  `[MAIL-WATCH] stop`). Already fixed by #4691 (`closed_by_us` typed at the throw, section above); the 1.10.0 build was cut before it.
  The one real case (`[MAIL-SOCKET] ended {"kind":"failed"}`, then the same error, then `[MAIL-UI] the thread did not open (transport)`)
  is reported properly: `MailThread.load` keeps the failure, draws the retry button and warns once with the kind.
- **`last-visible measure: row N (...) is drawn but has no msg- element`** (107 W). **THE 1.10.1 LOG
  (260 W, five rows, Android) SHOWED THIS NOTE WAS WRONG: it was closed as fixed and was not.** The
  stack members of #4670 are mapped to their lead (`stackLeadOfMembers`, `boxElementId` in
  `utils/chat/mediaBatchGrouping.ts`), and a window cut by an edge is already widened to whole sends
  (`sliceAlignedToBatchRuns`); a sweep of every window over a thread of sends finds no member
  without its lead, and `MessageBubble` gives every row, system or not, one `msg-` element. So the
  cause is NOT established: the remaining candidate is a measure that runs before the DOM holds the
  rows its derived window already names. What the 1.10.1 build did wrong was LOG EVERY PROBE: the same
  row stays boxless through hundreds of scroll measures. Now one line per row per thread
  (`BoxlessLedger`, `utils/chat/visibleRow.ts`), carrying what tells the causes apart: the row's role
  (stack member or plain row), the count drawn and the count of `msg-` elements in the DOM. The next
  log decides; the search itself was never steered by a boxless row.
- **`[TAURI] Couldn't find callback id N`** (73 + 33 W in the 1.10.1 logs). The audit line of #4691
  NEVER appeared beside them, in either log, while other info lines did. The audit used to wrap
  `console.warn` a second time, after the app's own wrapper (`logTruncate.ts`); the exact reason it
  stayed silent in the release build was not reproduced (every order tried, in happy-dom and in a
  minified build, worked). So the audits no longer wrap anything: they register an observer on the ONE
  wrapper that feeds the in-app log (`observeConsoleWarnings`), called synchronously after the line is
  written, with the caller's stack; a warning that reaches the log reaches the audit. A device without
  the runtime's registry now says so (warning under Tauri, debug elsewhere) instead of installing
  nothing. `diagnosticAudits.install.test.ts` runs the real install order and asserts the audit line
  is in the log. That test proves the NEW path, not the field bug: the old audits pass it too when the order
  is the one it builds, and only the held-reference case fails them (the field cause stays unreproduced).
  The caller stack is built lazily, only when an observer reads it. The id age still decides what the callback was (seconds: a stream; milliseconds: a
  command answered twice).
- **Svelte `derived_inert`** (9 W in the 1.10.1 log). Same silence, same mechanism and same fix: the
  `I [SVELTE] derived_inert read by <frames>` line follows the warning through the observer. The fix
  of the read itself follows the next log; the entry stays in `backlog.d/the-1-5-1-pixel-log-...`.
- **`[POSTS] attached form <id> is not readable by this reader - not drawn`** (12 W, iOS, 1.10.1).
  The server ANSWERED (the form is not readable by this viewer), so it is an answer, said once per form
  id per session (`warnedUnreadableForms`, `posts/attachedForms.svelte.ts`), not once per card draw.
  NOT changed server-side: `post.forms` lists forms by the author's attachment, and whether THIS viewer
  may read one is a decision of the forms service, so omitting it in the post read would copy that
  decision into the social service (a second place to disagree). The client keeps asking, once.
- **`[GroupMembers]` bare warn.** A failed roster read used to empty `groupMembers`, `groupMembersWithoutDevice`
  and `groupMembersJoining` for any error, so the list flashed empty on a weak network. Now
  `rosterReadVerdict` (`utils/chat/rosterReadFailure.ts`) classifies by TYPE: no answer keeps the last
  list (warn, the raw rejection's class). The list is replaced ONLY by a definite answer about membership:
  the app's own gateway saying 403, 404 or 410, or the admission wait (`AwaitingAdmissionError`, emptied
  before too). Every other refusal (401 mid-refresh, 429, 5xx, anything the edge answered) keeps the list
  and warns with status, code and origin; an unclassified error keeps it as an error line.
- **`CanariFCM: fetchAvatar: transport failure ... (UnknownHostException) -> initials`** (6 W). One
  request per push, no retry. `UnknownHostException` alone is NOT proof of offline (a wrong baked host,
  a DNS misconfiguration, a private DNS all throw it with a network present): it is info only when the OS
  also reports no active network (`ServerFetch.hasNoNetwork(e, hasActiveNetwork)`, `ConnectivityManager.activeNetwork == null`);
  with a network, or one the OS could not read, and for any other `IOException`, it stays a warning.
- **`refresh x transport ... Failed to fetch`** (37). The one visibility state of PR #4671 (suspension-cut
  refresh opens the no-network spell; the bare `TypeError` is typed and marked suspended) covers the
  class; whether all 37 fall while hidden is read from the next log once it merges.
- **`POST /api/users/mail-senders` had no outcome line.** core-service now logs one `[MAIL_SENDER]` line per
  call (asked DISTINCT addresses, matched, unmatched; never an address, digest or id) and the client's `[MAIL-FACE]` line adds the
  unmatched count (`users.mail-senders.spec.ts`, `mailSenderFaces.svelte.test.ts`).

## The Android safe area comes from the window, not the WebView (2026-12-12)

**Measured** on an Android 15 emulator (System WebView Chrome/124.0.6367.219, dev-debug build, CDP):
`env(safe-area-inset-top)` and `-bottom` both computed to `0px` on an edge-to-edge window, and
`header[data-guide-chrome]` had `top: 0` - the header was drawn under the status bar at every font
scale. The HyperOS reading above (`safe-area-inset-bottom` 0 with the keyboard closed) is the same
class: whether `env()` is non-zero depends on the WebView build, not on the window.

**One source per platform.** `app.css`'s `:root` defines `--safe-area-inset-top/-left/-right` and
`--safe-area-inset-bottom-unpinned` from `env()` (a browser keeps them; iOS publishes all four inline,
`canari_ios.mm`). On Android `MainActivity.publishSafeArea` writes the same four inline on `<html>`
from `WindowInsetsCompat` `systemBars() | displayCutout()`, divided by the density
(`keyboard/SafeAreaInsets.kt`), from the existing insets listener (on change only) and again at
`ImeBridge.pageReady` (a new document has none of the inline values). The bottom goes under the
`-unpinned` name because the keyboard store owns `--safe-area-inset-bottom` (it pins it to 0 under an
overlay keyboard and restores the unpinned value, see [keyboard-and-send-motion](keyboard-and-send-motion.md));
the listener still passes the insets on untouched, so the keyboard mechanism is unchanged. No
"env() is 0" heuristic anywhere: a platform reads its one source. Left and right were read from raw
`env()` in five places (root layout, `CallOverlay`, `ReelSlide`, `sideSafeArea.ts`, one `app.css` rule);
they now read the variable. `safeAreaSingleSource.test.ts` fails on any `env(safe-area-inset-*)` outside
`app.css`'s four definitions; `SafeAreaInsetsTest.kt` and `androidWindowLayout.test.ts` pin the native
contract.

**Read on the Android 15 emulator (WebView 124, the pull request's build, signed in), 2026-12-12:**
`--safe-area-inset-top` 24px (the status bar, 63 px / 2.625), `header[data-guide-chrome]` top 24 (below
the bar); the bottom nav's content ends at 891 = 915 - 24 (the surface runs under the gesture bar by
design); keyboard open, `--safe-area-inset-bottom` 0px and the composer flush on the keyboard top
(578 CSS px), closed again 24px; left and right 0 in portrait. Landscape was NOT taken: the activity is
portrait by design and turns landscape only on a full-screen video, the live viewer and the
broadcaster ([screen-orientation](screen-orientation.md)). The Mi 9T and landscape are one counted
reading, `Reading owed - Mi 9T: the natively published Android insets` (target `1.10.1`, the earliest version, as the rule for readings requires).

**The window before the first publish (known, brief).** The insets listener can run before the
WebView exists, and a published value reaches only the document that holds it, so nothing can be
published before the page: `publishSafeArea` skips those passes (one DEBUG line says so, once) and
the page's ready signal (`ImeBridge.pageReady`, `forget = true`) is the defined first publish. Until
it lands the document paints with the `:root` fallback from `env()`, which is 0 on the old WebViews
that motivated this fix, so the very first paint can have the header at top 0 for the few frames
before hydration. Publishing from `onPageStarted` was rejected: it runs on the outgoing document, so
it would be a second source whose value the new document discards.

## A picked file never crosses into the WebView whole (iOS, 2026-12-14)

**The defect, measured on the bench iPhone 12, 1.10.2.** Picking a 3:36 4K60 HEVC video (about 1.8 GB)
in the post composer lost the page. `PHPickerViewController` returned the ORIGINAL
(`preferredAssetRepresentationMode` was left at `.automatic`) and copying it took about 2m16s with no
Canari screen at all; `take_picked_file` then did one whole-file `std::fs::read` and returned the bytes
in ONE IPC body, `pickNatively` built `new File([bytes])` from them, and the WebContent process died
under 1.8 GB: the page rebooted. The post-pick compression of #4840 never ran, and every pick log line
was `debug`, which the in-app ring drops, so the report had nothing.

**The design (owner: *"architecturalement regle, pas de pansements ... toutes les tailles"*).** One path
for every size, and nothing whole in the page above what the server could take anyway:

- **The copy is a handle** - its path, stateless, re-checked on every call (`commands/picked_files.rs`)
  against an allowlist of PICKER COPIES ONLY, one predicate (`is_picker_copy`) shared with the sweep: a
  file whose parent is a `canari-pick-*` directory DIRECTLY under the canonical cache or temporary
  directory, or a FILE under the share inbox (never a subdirectory). The sweep takes its list of orphan directories when the page starts loading, BEFORE it can pick, and removes only that list in a blocking task (a pick made meanwhile is never in it; a panic of the task is logged). The rest of `Library/Caches` (WebKit caches, the gallery's
  decrypted staging) is out of reach: it was readable and deletable by the page in the first draft, the
  review of #4867 closed that. `inspect_picked_file` says its size and, for an MP4 or MOV,
  its duration (read from the `mvhd` box in Rust, `moov` before or after `mdat`, no decoder), before a
  byte moves. `read_picked_file_range(path, offset, len)` returns one slice, HARD-capped at
  `MAX_RANGE_BYTES` (8 MiB): a longer request is REFUSED (`range-too-large`), never clamped, so a
  caller bug is loud; an offset past the end is `range-out-of-bounds`; the tail is cut like
  `Blob.slice`. `release_picked_file` deletes the copy and its emptied directories, idempotently (a copy already gone is the typed `not-found`, the normal end of a race, not a warning). The
  refusals are typed (`{ "kind": ... }`) and classified in the page at the throw
  (`utils/chat/nativePickedFile.ts`, `PickedFileError`), never by message. `take_picked_file` and
  `discard_picked_file` no longer exist: nothing can read a pick whole.
- **A `PickedMediaSource`** (`utils/pickedMediaSource.ts`: `size`, `type`, `name?`, `slice(start, end)`) is
  the one shape the encoder reads. A web `File` satisfies it as it is; a native copy satisfies it through
  lazy range reads. `prepareVideoForUpload` takes it and feeds mediabunny a `CustomSource`, so the
  demuxer asks for the slices it needs. Only the INPUT of the encoder changed; the plan and profiles did not.
- **What becomes of a pick is decided from its size, known natively** (`pickNatively`,
  `fileFromNativePick`): a VIDEO over `WHOLE_PICK_MAX_BYTES` (50 MiB, whatever the server ceiling is) is ENCODED FROM RANGES at
  pick time and the small result is handed back, recorded in `preparedAtPick` with the byte budget it was encoded for (a conversation that allows less encodes it again), so the post composer
  (`prepareOversizedVideos`) and the chat (`prepareOneChatVideo`) stage it as prepared and never encode
  it twice; any other type over that bound is refused unread (`chat_media_pick_too_large`); the rest is
  assembled into a `File` in 4 MiB range reads (the composers' previews, drafts and chat staging all
  take a `File`, which is why small picks keep one). **THE BOUND IS NOT THE SERVER CEILING** (review of
  #4867 after #4868): the ceiling is a platform setting, 200 MB by default, and a 190 MB pick assembled
  whole costs the WebView about 380 MB at the peak, the crash class of the 1.8 GB video. 50 MiB (about
  100 MB at the peak) is what shipped before the setting; the smaller of the bound and the server
  ceiling applies.
- **`preferredAssetRepresentationMode = .current`** (`DialogPlugin.swift`, `CANARI PATCH`): with
  `.automatic` the system may transcode a movie to a "compatible" representation before it offers it;
  `.current` never does, so the copy is the library's file as it is. **Set only when the picker is
  VIDEO-ONLY** (the `.videos` filter): `.current` also hands a photo back as stored (HEIC), which the
  image consumers refuse (`forms/fileQuestion.ts`). The app's own library menu is MIXED (photos and
  videos, no filter), so it keeps `.automatic` and a mixed pick may still wait for the system's
  transcode; a video-only entry point would get the fix. Not verified on the device: the
  reading below says whether the 2m16s changes. What it must not change is the design above, which does
  not depend on how long the system takes.
- **The member sees it.** `NativePickProgress.svelte` (post composer, chat composer, comment composer,
  CanaReels) shows "Preparation de la selection..." from the tap until the files are ready, then the
  video's own percentage and cancel (`nativePickState.svelte.ts`: one `NativePickFlow` per pick, so the
  share drain and the picker never clobber each other; the line shows the most recent live one).
  A pick a caller can never use (a CanaReel over the longest length) is refused BEFORE any encode
  through `pickNatively`'s `precheck`, from the length Rust reads. The wording is neutral on purpose:
  the same picker picks photos.
- **The cache is swept.** Nothing swept `canari-pick-*` before: a pick whose page died kept its copy
  forever (1.8 GB each). On iOS, every page load (`Builder::on_page_load`, `PageLoadEvent::Started`)
  hands a blocking task (never the page-load path itself) that removes the `canari-pick-*` directories directly under the cache - a fresh page holds no handle, so
  nothing in use can be under them.
- **Logs are INFO** (into the ring), one line per step and none per slice: pick start, paths returned,
  native size and duration, compression start and end, and the typed cause of a failure.
- **Android** picks through a file input (the system grants a `content://` view the page reads in slices
  already, [chat](modules/chat.md)), so `pickNatively` is iOS only. Its native consumer of the same
  commands is the share inbox (`stageSharedFiles`, [sharing](sharing.md)), which now reads each copy by
  ranges too and releases it. The Swift change is verified by compiling in CI only; there is no local
  Swift build on the Windows bench.

**Read on `1.10.3-alpha.3` (iPhone 12, 2026-12-15): PASS.** A 3:42 4K60 HEVC video (335 916 076 bytes) was picked, attached after the compression and published with the WebContent alive. The system copy took about 2 min 18 s, against 2 min 16 s on `1.10.2`: `.current` did not shorten it. The compression-end and upload lines are missing from the pulled ring (the leave-screen write was cut by the iOS suspension, held open since, [the in-app log](#the-in-app-log)); [readings](../device-verification.md).

## Native residuals closed together (2026-12-17)

- **iOS share sheet.** The notification extension's sender `INPerson` carries `suggestionType: .none`
  (as a group's stand-in already did), so a donated message never makes its sender a share-sheet
  contact: a suggestion that outlived every delete (reads of 2026-11-26 and 2026-12-11) is never made.
- **iOS factory wipe.** `wipe_app_group` ends with `wipe_group_remainder`: the App Group STORE
  (`app_group_dir`, not the container root) is emptied but for `graine_seeds.lock`, the seed writers'
  lock; a file an extension starts keeping later is covered without a second list. The store's backup
  flag is an attribute of the directory and the sign-out mark lives in the app data directory, so the
  store opening needs nothing else.
- **iOS wake notice.** A wake whose fetch is refused claims `row:<queuedMessageId>` in the announced
  ledger (`announced::row_key`) ONLY when its notice really alerts (not silent, a sound present). The page sends the row it decrypted as `frameId`; a message whose row
  was claimed is raised QUIETLY (`PageClaim::quiet`, a silent notification): the notice said only "not
  loaded", so the real text still reaches the reader (principle 2) and nothing alerts twice. The
  notice itself stays beside it: the app cannot know the extension's request identifier, and
  replacing it needs the delivered-notification match on `canariAnnounceKey`, a native step not built.
- **Android quick reply.** The native handler records the reply (`InFlightReplyStore`) before the
  enqueue and clears it after its decision. Each record names its writing process and account: the
  start-of-process sweep takes only ANOTHER process's records of the signed-in account
  (`InFlightReplies.plan`, so a reply that starts the process is never swept by its own sweep), drops
  the rest unread, and a sign-out clears them all (`clearAccountNotifications`).
  **When the app's outbox takes the reply over** (2026-12-27): a reply the handler re-posted as pending
  (not seen delivered, its line gone from the mirror because the page adopted it) was "not sent yet" on
  its banner for good - the drain no longer sees the id and a dead handler's sweep drew it again. The
  page now says so: after `adoptOrphanedMirrorEntries` queues a native text line (or finds it already
  sent, or finds it still native in a queue that holds it) it calls `release_native_reply`
  (`outboxMirror.ts`, `push.rs`), which reaches `CanariFirebaseMessagingService.quickReplyTakenByApp`:
  the in-flight record is dropped and the pending line removed BY THE REPLY'S ID (the line carries it,
  `replyDelivered`'s way: a takeover is not a read, only that line goes). **No timer, and the three
  actors are serialised by one lock** (`InFlightSweep.LOCK`; the banner's `READ_ELSEWHERE.lock` always
  comes after it): the page's takeover, the sweep (which re-reads the record under the lock and leaves a
  taken one alone) and the handler's own re-post (`repostThenCheck`: after it ends the spinner, a
  record that is GONE means the page took the reply first, so the line just drawn is cleared). Either
  order ends with the spinner ended and no pending line. A control frame (`silent`) never had a line
  and asks nothing. Tested by `InFlightSweepTest` (JVM) and `outboxMirror.ownership.test.ts`.
  **Does `store_outbox_mirror` need the native outbox lock, or the in-flight ids? Neither - it already
  takes the lock, and the question is the wrong one.** Since 2026-11-21 the page's write is a MERGE
  (`merge_outbox_mirror`: only its own `owner: "page"` lines, every native line kept unless the page
  holds its id) and it runs under `OUTBOX_LOCK` (`under_outbox_lock`); the in-flight record is a
  separate `SharedPreferences` file that no mirror write touches, so there is nothing for the mirror
  write to preserve. What was missing was the page telling the native side it adopted, above.
  **Left for a device reading:** that the shade really drops the line (needs a quick reply typed while
  the page adopts it: not reproducible without killing the handler), in the backlog entry.

#### Android lint runs in CI (2026-12-27)

`./gradlew :app:lintUniversalDebug` crashed in `UastGradleVisitor.visitBuildScript` (`findFirCompiledSymbol
only works on compiled declarations`, AGP 9.0.1, Gradle 9.9): lint reads a `.gradle.kts` script for ANY
enabled check whose scope includes Gradle files, and disabling every GradleDetector id did not stop it.
`app/build.gradle.kts` therefore sets `checkOnly` to the checks that matter on a device (`NewApi`,
`InlinedApi`, `MissingPermission`, exported components, immutable PendingIntents, translations,
`ForegroundServiceType`, ... and the security checks `ExportedContentProvider`, `UnsafeIntentLaunch`,
`SetJavaScriptEnabled`, `AddJavascriptInterface`, `JavascriptInterface`, `TrustAllX509TrustManager`,
`HardcodedDebugMode`, `MutableImplicitPendingIntent`, `MissingSuperCall`, `ProtectedPermissions`), none of which
reads a build script. Each was added alone and the task run (2026-12-27): NONE of those tried crashed; the
only finding was `MissingSuperCall` on `MainActivity.onBackPressed`, which deliberately does not call super
(a root Back backgrounds the app), now an annotated `@SuppressLint`; dependency and plugin-version
checks stay with Dependabot. `abortOnError = true`: an error fails the task. `compile-android-app`
(`ci.yml`, `android-app-compile.sh`) runs it and asserts it executed, about a minute and no native
build. The first run found real false positives, fixed rather than suppressed: lint does not follow
a `SDK_INT` read into a local (`IncomingCallActivity.sendAnswer`) or through a `takeIf` lambda
(`recordShowOutcome`), so the guards are written on the field itself; and `app_name` and
`main_activity_title` are `translatable="false"`. To add a check to `checkOnly`, run the task first:
a check that scopes Gradle files brings the crash back. To reproduce locally, generate the Tauri
Android project first (`cargo check --lib --target aarch64-linux-android` writes `tauri.settings.gradle`).
- **Android shortcut at sign-out.** `ConversationShortcuts.push` reads the signed-in account before and
  after the platform took the shortcut, under the lock the erase takes (`ShortcutPublishGuard`), and
  withdraws what an overtaking sign-out would leave behind.
- **Glass pill.** `renderedAvatarPng` paints every face of an unnamed group, the second ringed by a
  transparent gap, like the header.
