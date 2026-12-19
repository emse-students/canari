# Seams the compiler does not check: NestJS, Postgres, workers, wire contracts

These are the places where two things must agree and no compiler, type or unit test says whether they do: entity lists, column types, driver return shapes, worker scopes, route paths, event routing tables and error types. A newcomer should know that most of these defects compile, boot and deploy green, and fail only on the first real call, so each rule names the cheap check that closes the class.

## Where the code is

- `apps/core-service/src/entities-registered.spec.ts`, `apps/core-service/src/platform/announcement.controller.ts`.
- `apps/social-service/src/associations/` (`entities/user-id-column.spec.ts`, `dto/admin-association.dto.ts` with `ALL_PERMISSION_FLAGS`, `partnerships.service.ts`), `apps/social-service/src/migrations/`.
- `frontend/src/lib/workers/workerScope.test.ts`, `frontend/src/lib/mls-client/channelEventTypes.ts`.
- `frontend/src/lib/mobile/channelPushFields.test.ts` and `fcmCacheFields.test.ts`, `.github/scripts/tests/line-endings.test.mjs`.

## Rules

### Registration and persistence

- **Register an entity in BOTH lists: `TypeOrmModule.forFeature` and the root DataSource `entities` array.** Because `forFeature` only publishes the repository provider, so a missing metadata entry compiles, boots, deploys and throws `EntityMetadataNotFoundError` on the first query (which, in a pre-check that fails closed, shows up as a gesture that silently does nothing). Check the disagreement by comparing the lists, never by pinning today's missing name. Enforced by: `entities-registered.spec.ts`.
- **A user id is the 64-character hex digest from `x-user-id`, so no user-id-shaped column may be typed `uuid`.** Because every spec mocks its repository and a mock has no types: a `uuid` column made every claim die in Postgres (22P02) and answer 500. The entity metadata is the only place this is checkable without a database. Zero rows in the state a feature exists to produce is a measurement, not a quiet period. Enforced by: `user-id-column.spec.ts`.
- **Mock a raw `UPDATE` or `DELETE` with what the DRIVER returns, and destructure the tuple at the call site.** Because TypeORM's Postgres driver answers those with `[rows, rowCount]` and only a SELECT with the rows, so indexing it as rows reads the array rather than a row and a spec that stubs a SELECT shape is green on the broken call. A response body size is evidence about a payload's shape and is already logged.
- **A query builder's output is unverified until a real Postgres sees it; where a test cannot reach, the deploy log is the test.** Because the builder's types do not model SQL. See [development](development.md#things-that-look-type-safe-and-are-not).
- **Statement is the largest unit of atomicity through a connection pool.** Because `BEGIN` and `COMMIT` can travel on different connections. See [mobile](frontend/mobile.md).
- **Release a unique scope in the SAME write as the tombstone.** Because a plain `deletedAt` column is not a `@DeleteDateColumn`: `findOne` returns the tombstone and a partial unique index does not exclude it, so the next occupant is handed the dead row. See [channel-encryption](protocols/channel-encryption.md#three-more-from-driving-a-real-salon-through-its-whole-lifecycle).
- **A guard that runs deliberately BEFORE a save reads the fact the caller passes, never the row.** Because re-deriving intent from the row refuses exactly the path the step exists for. Same page as above.
- **Adding a second discriminator means re-visiting every predicate that tested the first.** Because `distributionChannelId` beside `distributionWorkspaceId` left the conversation-list exclusion testing half the population. Enumerate the readers of the column, not the writers of the new one. Same page.

### Routes and payloads

- **Derive a bound from the thing it bounds, never as a literal.** Because `@Max(1023)` was a copy of the permission-bit set and silently rejected the admin preset the client itself sends when a bit was added; `ALL_PERMISSION_FLAGS` folds the enum's own values. A validator whose comment has to state a count must be re-read on every addition. See [social-service](services/social-service.md).
- **Never repeat the controller prefix in a handler path, and assert the COMPOSED path from `PATH_METADATA`.** Because `@Controller('channels')` plus `@Get('channels/:id/x')` registers `/channels/channels/:id/x`, which is no type or lint error and leaves every unit test green. Assert the class (no handler repeats the prefix), not the instance. See [channel-encryption](protocols/channel-encryption.md#found-on-production-and-only-there-the-three-routes-were-registered-one-segment-too-deep).
- **A route's reachability is decided by registration order, which is the module import list: do not rely on the list.** Because `users/announcement` in a module imported after `UsersModule` is captured by `users/:id` and answers 404; reordering makes correctness depend on a list nobody reads, while a THIRD path segment cannot collide whatever the order. The evidence is the callee's own `RouterExplorer` log lines, never the caller's status. See [core-service](services/core-service.md#the-admin-announcement-shown-once-per-account).
- **Never return `null` from a Nest handler: wrap the answer.** Because it sends an empty body, so the caller's `res.json()` throws on the ordinary case and a parse error is not the same fact as "nothing to show". Same page.
- **A routing table written as a string prefix at the call site is an undeclared contract: keep the predicate in one module and assert it against the types the server really publishes.** Because `type.startsWith('channel.')` silently dropped the `workspace.*` events. A typed frame that reaches no branch LOGS. Enforced by: `channelEventTypes.ts` and its test. See [chat](frontend/modules/chat.md).
- **Pin a payload field in both directions with a source-reading test.** Because a field with no reader-side check drifts silently. Enforced by: `channelPushFields.test.ts`, twin of `fcmCacheFields.test.ts`. See [channel-encryption](protocols/channel-encryption.md).
- **Pin the PATHS of a cross-process contract, not only the field names.** Because a writer on one OS can fill a directory nothing reads. See [development](development.md#cross-language-boundaries).
- **`Log.d` takes a TAG then a payload.** Because one argument makes the sentence the tag and prints `[[TAG] ...]`, which only an exact-match classifier notices. Same page.
- **A design change falsifies the sentences that described the old one: grep the message catalogue for the removed behaviour in both locales.** Because stale hints survive the change that made them false.

### Environments and builds

- **A worker is proven by bundling it and LOADING it in a worker scope, and a module a worker needs takes its helpers from their dependency-free home.** Because a worker's import graph runs without `window` and one `import type` turned value import dragged `$app/navigation` into every MLS worker. Enforced by: `workerScope.test.ts`. See [mls-wasm](frontend/mls-wasm.md#a-worker-loads-in-a-worker-scope).
- **Never write a repository file in text mode on Windows.** Because `.gitattributes` mandates LF, and a tool rewriting with CRLF normalises to the same blob so git stays clean while ~25 source-reading regex tests fail on anchors that exist. Do not harden the readers: the forbidden state fails by its own name. Enforced by: `line-endings.test.mjs`.
- **A Tauri plugin in `Cargo.toml` is not a plugin the app may call.** Because v2 gates COMMANDS behind `capabilities/` (events are not gated), and an ungranted command ships and rejects on a device. See [mobile](frontend/mobile.md).
- **Never let two frontend builds write `build/` at once.** Because the app cannot boot while every gate is green; `beforeBuildCommand` is `bun run build`. See [development](development.md#scripts).

### Classify at the throw

- **A distinction carried in prose is one exactly ONE call site will make: classify at the throw, as a type.** See [media-service](services/media-service.md).
- **When the throw is on the other side of HTTP, the type is a `code` in the body.** Because a list of substrings hides its own duplicates and which of them this client can produce. See [social-service](services/social-service.md).
- **Carry a status as a field; never parse it back out of a sentence.** See [auth](frontend/modules/auth.md#a-status-parsed-back-out-of-a-sentence-is-a-status-that-was-discarded).
- **A `catch` that has to recognise its OWN throw is too wide: move the check above the `try`.** The branch then disappears. See [backup](frontend/backup.md).
- **Never let a capability probe swallow its own failure, and never branch on an error message.** See [development](development.md#things-that-look-type-safe-and-are-not).
- **One surface handling a case is not "the case is handled": enumerate the consumers of a seam.** Because only the ones that mention it get checked. See [auth](frontend/modules/auth.md#a-status-parsed-back-out-of-a-sentence-is-a-status-that-was-discarded).

## See also

- [development](development.md), [social-service](services/social-service.md), [core-service](services/core-service.md), [channel-encryption](protocols/channel-encryption.md)
