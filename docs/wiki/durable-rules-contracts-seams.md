# Contracts the compiler does not check - seams in the product code

A seam is a place where two pieces of code agree on something (a format, a limit, a writer, a version) and no type checker sees the agreement: two services, two languages, a generated binding behind an `any`, a cache and its database. These rules say how to make the agreement a mechanism (a shared data file, a builder, one writer, a test) instead of a comment. Read the matching rule before you change a persisted format, a validator, a cache, a conversation row or a notification type.

## Where the code is

- `apps/social-service/src/push/notification-client-floor.ts` and `.spec.ts` - the client floor of every bell type and push key.
- `apps/chat-delivery-service/src/utils/sanitize.ts`, `sanitize.leaf-identity.spec.ts`, `user-display-name.ts` - validators and the display-name rule.
- `libs/contracts/` - shared data files (for example `user-display-name.cases.json`).
- `apps/social-service/src/associations/vault-markers.util.ts` (reader) and `frontend/src/lib/associations/vaultCrypto.ts` (writer) - the document vault marker.
- `frontend/src/lib/mls-client/keyPackages.ts` (`KeyPackageMinter`), `frontend/mls-core/src/state.rs` (key package pruning).
- `buildConversationRow` in `frontend/src/lib/utils/chat/conversations.ts` - the one builder of a conversation row.
- `frontend/src/lib/utils/chat/historyFrameConsumptionSeam.test.ts` - asserts every consumer of the ratchet ledger.

## Rules

### Persisted formats and readers

- **Before changing the spelling of anything that reaches a database, list every reader of it in every language, and keep the format's implementations one file each with a header naming the other.** Because a cosmetic change (the vault marker moved from square brackets to parentheses on the client only) is a protocol change, and the server parser that did not move made the whole document listing empty. Enforced by: `vault-markers.util.spec.ts` pins the reader against the literal strings the writer emits.
- **A change to the vault marker format lands in both `vaultCrypto.ts` and `vault-markers.util.ts` in the same commit.** Because there is no shared TypeScript package to hold one parser. A third copy of any such format is the signal to reconsider that package (see [libs](libs.md)).
- **When you widen a parser, ask what else reads the format and in which direction each reader fails; move all of them in one commit.** Because two readers can fail in opposite directions (one closed: a document nobody sees; one open: a write guard that stops refusing), and repairing the closed one unmasks the open one. The read side also refuses the dangerous state defensively, and you check production for rows the dead guard may have let through.
- **A listing branch that withholds a row logs the row and the reason; it never skips silently.** Because a silent `continue` shows up as an empty page, not as an error. Enforced by: the reviewer-documents specs, which also pin the seam above the parser so a service that stops calling it is caught.

### Contracts that compile but lie

- **A hand-written copy of a generated contract is derived, never restated: `Pick` the slice from the generated type.** Because where a call site holds the client as `any`, a local interface is the only description of the foreign contract, and a wrong one (a `number` where wasm-bindgen wants a `bigint` for a `u64`) throws at runtime on every call. Enforced by: `KeyPackageMinter` in `keyPackages.ts` is a `Pick` of the generated client, and `keyPackages.test.ts` passes a `bigint`.
- **A unit test that mocks a foreign side must give the mock the generated parameter types.** Because a mock asserting the wrong type re-asserts the lie.
- **A fallback that calls the same helper as the primary path is not a fallback.** Because it can only fail identically (the worker path and its main-thread rescue both minted in one helper).
- **A guard that refuses an operation must be written so the mutation that should defeat it does defeat it.** Because a guard that holds by accident (here, key package pruning selecting entries by a storage prefix and relying on a decode failure to spare group state) passes every test written for it. When a delete is confined by a filter, the filter proves its claim per item: `state.rs` recomputes each candidate's `hash_ref` and requires the storage key to name it. Validate in the negative: break the guard on purpose, and if the tests stay green the mechanism is not the one you described.

### Validators and fixtures

- **Validate a composite value (`userId:deviceId`) as its parts, each under the rule that part is stored under.** Because a generic allowlist sized for one id refused every real value while specs written with `bob:phone-1` stayed green. Enforced by: `sanitize.leaf-identity.spec.ts`, tied to the generator's source so a change there fails here.
- **A validator's bound comes from the generator of the value, and its fixture has the real length and shape.** Because a short fixture passes every bound. For a length bound the test asserts the length before the behaviour (real member keys are 147 to 149 characters; the history exclusion cap once sat at 128 and excluded nobody). Two limits that look alike and count different things (`MAX_HISTORY_EXCLUSIONS` bounds how many keys, the other how long one key is) must be named so they cannot be mixed.
- **A log sanitizer is a validator: one that prints `invalid` for every real value has erased the evidence its line exists for.** Because the line is only useful when it shows the real value shape.
- **A test whose verdict depends on the machine that ran it must pin every input it asserts about.** Because a test people learn to ignore is worse than none. Enforced by: `publicAppUrl.test.ts` stubs `VITE_FRONTEND_URL` with `vi.stubEnv`.

### One rule in two places

- **A rule two estates must agree on is shared as data and asserted by each; it is never described in both.** Because a comment is not a mechanism: the two display-name functions disagreed for months with nobody able to notice. Enforced by: `libs/contracts/user-display-name.cases.json`, read from disk by one test per implementation (`user-display-name.spec.ts` in chat-delivery, `displayName.contract.test.ts` in the frontend). An implementation that does not read the file is one nobody asserts.
- **A divergence nobody has seen is still a divergence.** Because "never wrong in the field" measures the population, not the code; the day one account differs, every surface disagrees at once.
- **A vocabulary shared by two files in one directory has one owner: one frozen list both import, a refusal at the throw for a word outside it, and a self-test that neither side grew a private map.** Because a comment asking a future author to remember is the smell, and the next word walks into the same hole. See [harness README](../../tools/cross-client-harness/README.md).
- **A comment saying "the twin does the same" must be a test, and better, leave one site nothing to agree about.** Because prose about another file is the one assertion nothing executes. Make the destructive decision have exactly one caller and assert that shape. See [mls-graine-state-machine](protocols/mls-graine-state-machine.md#10-triage---what-is-worth-a-pull-request).
- **A docblock that counts "both call sites" is counting its own; assert the set of call sites.** Because other consumers of the primitive (buffered replay after a Welcome, `attemptCommitReplay`) spent a ratchet generation and recorded nothing, so the client reported a displayed message as a permanent loss. Enforced by: `historyFrameConsumptionSeam.test.ts` enumerates every call site that hands bytes to `processIncomingMessage` and fails unless each records or is listed with its reason.

### Writers, builders and caches

- **A stated invariant needs exactly one writer able to break it; the audit of who writes it is the deliverable, not the sentence.** Because `DeviceGroupMembership` documented one writer of `active` while three paths wrote it. Enumerate the writers of the column (grep the literal value written), never the callers of the method that ought to own it. An audit's list of differences is a hypothesis: write down what a sweep refutes (the paths did not disagree on `kickedAt`; each wrote it as that column's definition requires). See [mls-graine-state-machine](protocols/mls-graine-state-machine.md#5-the-servers-per-device-membership---two-values-and-a-marker).
- **When an object has more fields than every site remembers, it gets a builder, and the sites pass only what legitimately differs as data.** Because `Conversation.conversationType` was never written by any of thirteen construction sites, so every `?? 'group'` reader treated a channel as a group. A row being replaced is handed to the builder whole, never picked apart for one field. Enforced by: `buildConversationRow` in `conversations.ts` and `buildConversationRow.onePolicy.test.ts`. See [architecture](frontend/architecture.md#a-conversation-row-has-one-builder-and-the-site-decides-only-the-lifecycle-and-the-identity).
- **A cache repaired in one direction is not repaired: an incomplete cache and an over-full one are both wrong.** Because `group:members:<id>` is reloaded only when empty, so a missing entry made a device unroutable and an extra one left a removed device electable for a task it cannot serve. Make the writers correct rather than the readers forgiving. See [chat-delivery](services/chat-delivery.md).
- **A fix aimed at old clients must ask which build has to be installed for it to run.** Because a client-side repair cannot reach a population defined by not having the client change (a device that runs the new reporting code already sends the date the undated rows lack). The honest disposition may be a drain rate, or the server deriving the fact from bytes it holds. See [key-package-pool](protocols/key-package-pool.md).

### Notifications

- **A notification type has a client floor declared with the type.** Because the server must never send a type to a build too old to draw it (it would show a placeholder no server change can take back). Every bell type and push key has its first-drawing release in `notification-client-floor.ts`; the bell read filters on the `X-Canari-Client-Version` header (a headerless read is treated as `HEADERLESS_CLIENT_VERSION`, a fixed fact about old builds), and every push carries its key's `minAppVersion`. A new type takes a floor above every build that cannot draw it. Enforced by: the compiler for push keys and `createNotification`, and `notification-client-floor.spec.ts` against the frontend's known types. See [legacy-compatibility](legacy-compatibility.md#the-client-floor-of-every-notification-type-owner-2026-11-10).

### Svelte reactivity

- **A derived that needs one entry of a `SvelteMap` reads it with `get(key)`, never by iterating.** Because iteration subscribes to every key, so a message landing in any other conversation recomputed the open thread. See [architecture](frontend/architecture.md#a-derived-that-needs-one-key-reads-the-sveltemap-by-key-never-by-iterating-it-2026-10-12).
- **An effect must not read what it writes; keep the previous keys in a plain array outside the reactive container, and read shared state from the module cache instead of carrying a local copy.** Because an effect that seeds its output from its previous output loops (`effect_update_depth_exceeded`), and the `svelte:boundary` then makes it look like a product fault: every conversation renders the error card while the sidebar still lists them.
- **Test such an effect by counting runs: one change of the input runs it once.** Because `effect_update_depth_exceeded` is a property of the shape that was there, not of the defect, and a re-introduced self-read under a new container converges quietly after one extra run.

## See also

- [development](development.md#contracts-the-compiler-does-not-check) - every other unchecked seam (Tauri command names, plugin ACLs, `push_context.json`, `mlsWorkerProtocol.ts`, `LoginErrorCode`).
- [libs](libs.md), [mls-wasm](frontend/mls-wasm.md#why-it-is-not-committed), [history-reconciliation](protocols/history-reconciliation.md), [social-service-associations](services/social-service-associations.md#the-document-vault), [mls-protocol](protocols/mls-protocol.md#a-revoked-devices-leaf-is-removed-from-every-conversation), [mls-protocol key packages](protocols/mls-protocol.md#the-two-kinds-of-key-package).
