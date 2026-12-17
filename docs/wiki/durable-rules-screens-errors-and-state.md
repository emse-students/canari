# Errors, effects and derived state in the frontend

How the Svelte 5 frontend turns failures into what a person reads, and how it keeps reactive state (effects, derived values, caches, chat badges) from going stale. A newcomer must know that an uncaught error in the reactive graph is permanent until a reload, and that errors here are classified at the point they are thrown, never by reading their text.

## Where the code is

- `frontend/src/lib/utils/localizedError.ts` (`LocalizedError`, `localizedMessage`), `utils/apiRefusal.ts` (`describeApiRefusal`), `utils/mediaErrors.ts` (`MediaUploadError`).
- `frontend/src/lib/composables/session/loginErrors.ts` (`isExpectedLoginOutcome`), `session/sessionAuth.ts` (`changePinImpl`).
- `frontend/src/lib/stores/auth.ts` (`_refreshCredentialProvenDead`), `stores/user.ts` (`isAbsentUserError`).
- `frontend/src/lib/utils/chat/groupLifecycle.ts` (`decideAbsentGroupFate`, `decideAbsentLocalGroupFate`), `utils/chat/messageUtils.ts` (`SYSTEM_SENDER_ID`, `isSystemSender`).
- `frontend/src/lib/utils/textFold.ts` (`fold`, `foldWithIndex`, `slugify`), `lib/seo/pageTitle.svelte.ts`, `components/auth/LoginForm.svelte`, `LoginPage.svelte`.

## Rules

### Classifying and showing errors

- **Wrap the whole fetch call, not only the `!res.ok` branch, and throw a type, never the sentence.** Because a bad answer arrives as a `Response` and an unreachable server as a rejection; the rejection otherwise reaches the outer catch and a person unlocking with no network reads the browser's `Failed to fetch`, which sounds like "wrong PIN". A thrown bare `Error` carrying translated text also destroys the reason.
- **Log level follows who is at fault.** Because a mistyped PIN is the most ordinary login outcome and must not log the line a failed WASM load logs. Split with `isExpectedLoginOutcome`, name the code in the line, and pin the union with an exhaustive test. Enforced by: `frontend/src/lib/composables/session/loginErrors.test.ts`.
- **An error whose message is already the reader's sentence is a `LocalizedError`, classified at the throw.** Because nothing in `Error` says which kind it is, and screens that did `e instanceof Error ? e.message : ...` showed English fetch failures in a PIN modal while the usual cure (a declared fallback) would erase precise sentences. A screen calls `localizedMessage(e, <declared line>)`. Enforced by: `frontend/src/lib/utils/localizedError.test.ts`.
- **A special case nothing reads back is a string, not a distinction.** Because a 413 branch that only wrote a different message left the refusal indistinguishable from a 500. Carry a fact as a type (`MediaUploadError(status, ...)`, a 413 arm in `describeApiRefusal`) or delete it. Test: name the consumer of every `if` inside a `throw`; if it is only a human reading a log, delete it. A function named "user-friendly" whose callers only log is the same defect.
- **Never decide from an exception's words.** Compare against a shared constant, which is a marker, not a sentence. Enforced by: `frontend/src/lib/utils/apiRefusal.test.ts`.
- **A refusal that answers the question may be cached; a failure to ask may not.** Because a 404 for a deleted member never changes, while a network failure does. Classify at the throw (`isAbsentUserError`), keep the answer for as long as it is true (the session), and keep "not known yet" distinct from "known to have none". Enforced by: `frontend/src/lib/stores/user.absentUser.test.ts`.
- **A prompt is declined from a fact, never from a refusal.** Because the PIN keypad mounted after the session was already known dead (`_refreshCredentialProvenDead`), took a correct PIN and closed onto the login gate. Export the discriminator to where the decision is made, enumerate every decision site (the re-prompt path counts), and comment a site deliberately left ungated. See [auth](frontend/modules/auth.md).
- **A busy flag goes up on the first line of the handler and down on every early return.** Because the awaited version check (with a retry ladder) ran with the button enabled and no spinner; do not blame a hydration gap, since under `ssr = false` the button is painted by the bundle that wires it. Await the async OIDC start in both login handlers. Enforced by: `frontend/src/lib/components/auth/LoginForm.storeBadges.svelte.test.ts`.
- **A control must not show a value it has not obtained.** Because the server's default is not this side's answer: show nothing until the answer arrives, log a failed read, and let the control's presence mean the question was answered (a seeded `all` hid a stored `mentions`).
- **A deadline stamped by one clock is never compared with another, and the decision is carried, not its input.** Because sub-second skew suffices to show "0 minutes left" while the server refuses votes, and `Date.now()` in a `$derived` is not reactive. The side owning the clock says `closed`; a component takes it as a prop. See [social-service channels](services/social-service-channels.md).

### Svelte lifetimes and effects

- **A nullable `$derived` passed as a prop takes `?.` and a default.** Because an `{#if}` is a visual guard, not a temporal one: child prop getters are re-read during teardown after the derived went `null`. See [architecture](frontend/architecture.md).
- **A `svelte:boundary` is placed by blast radius.** Global service: a logging `onerror`. Visible feature: a `failed` snippet with a reset. Light component or whole page: nothing (SvelteKit wraps each route; a page crash is `+error.svelte` and `handleClientError`). Because an uncaught error corrupts the subtree's signal graph until reload. See [architecture](frontend/architecture.md).
- **A teardown reads only locals captured in the effect body, never a prop, `$state` or `$derived`.** Because a `$state` there is stale (so "did the selection move?" always answers no) and a `$derived` read there is re-run with stale values and keeps those dependencies (a conversation stayed listening to the DM just left). Ask about current state at the start of the next run. See [architecture](frontend/architecture.md).
- **A bare call inside an effect inherits the callee's reads.** Declare the triggers and `untrack` the call, because otherwise the dependency list is whatever the callee reads today.
- **A function that writes state its own caller reads is a loop.** Because a `set` mints a new object even when contents are equal. Write on change, and never let a reader write what re-invokes it.
- **A cleanup that releases something acquired asynchronously releases inside the pending promise's `finally`.** Because a release before the acquisition decrements nothing and the resource is then held by nobody. See [architecture](frontend/architecture.md).
- **A promise that rejected stays rejected, so state a retry writes is read from outside the failed thing.** See [posts](frontend/modules/posts.md).
- **Clamp an index into an array you do not own on the read side; `slice` past the end is silent.** Never recompute it on the write side.
- **A synchronous "unknown" placeholder is indistinguishable from an answer once stored: return the absence, never the label.** Pass a fallback the caller would be content to keep, never the id (`splitTextWithMentions` once did, and mentions rendered ids on a cold cache); where the answer is in hand at the action, seed it. See [architecture](frontend/architecture.md).
- **A shared piece of the DOM has one writer and its value is rendered, never edited.** Because save-and-restore (`document.title` blinked for a call) captures another writer's prefix. Render the whole value from `(base, unread, bell)` on every change, and adopt the base from the DOM; `frontend/src/lib/stores/tabIndicator.ts` is the writer (`setTabUnread`, `setTabRinging`), over the route title from `frontend/src/lib/seo/pageTitle.svelte.ts`. See [chat thread gestures](frontend/modules/chat-thread-gestures.md).
- **A conditional signal is not a signal.** Because a browser `Notification` returns early without permission, so the first message buys the prompt. Add a second unconditional surface (title, favicon) rather than relying on a refusable one. See [chat thread gestures](frontend/modules/chat-thread-gestures.md).

### Chat-state derivation

- **A UI flag with no column is derived on every read path.** Because `ChatMessage.isSystem` exists only in memory (neither `StoredMessage` nor a history bundle holds it): one exported constant and predicate (`SYSTEM_SENDER_ID`, `isSystemSender`) and a test pinning what crosses the wire. Enforced by: `frontend/src/lib/utils/chat/history.systemRow.test.ts`.
- **A replayed event is not a live one: derive the badge from the durable watermark, not a running tally.** Because applying frames in arrival order flashes read and unread during a replay. See [history reconciliation](protocols/history-reconciliation.md).
- **A destructive branch's reason string may name only what the branch read, and is pinned by tests as a string.** Because `decideAbsentLocalGroupFate` reads a `dm_groups` row and one local predicate, so a reason claiming "no membership left" sends the next reader to the wrong table. One reason must not cover two server states. Enforced by: `frontend/src/lib/utils/chat/groupLifecycle.test.ts`. See [chat group lifecycle](frontend/modules/chat-group-lifecycle.md).
- **A filter compares what the row displays, not what it is keyed by.** Because a DM's `name` is `userId::peerId`; resolve once so filter and render read one value. See [chat](frontend/modules/chat.md).
- **A test hook publishes a fact, not a style or a translated word.** Because `ConversationTile` attributes (`data-ready`, `data-conversation-tile`, `data-selected`) exist so a count never reads a Paraglide badge or a Tailwind class; the failure direction ("nothing is syncing") lets checks pass over a broken app. Enforced by: `frontend/src/lib/components/chat/ConversationTile.row.svelte.test.ts`.

### Comparing text

- **Fold both sides of a comparison, and test on the real corpus.** Because case-only folding passes every ASCII test while French "reunion" cannot find an accent. Use `foldForSearch` in `frontend/src/lib/utils/textFold.ts`. Enforced by: `frontend/src/lib/utils/textFold.test.ts`. See [chat search](frontend/modules/chat-search.md).
- **An offset found in a folded string is meaningless in the original.** Because folding drops characters before it (base plus combining mark folds two to one): carry a map back (`foldWithIndex`) or do not fold, and walk code points.
- **One function owns a rule, and it takes the variation as a parameter.** Because seven hand-written accent strippers used three character sets and slugged the same name differently; use `slugify(label, maxLength?)`, trimming after the cut.

## See also

- [Frontend architecture](frontend/architecture.md), [chat module](frontend/modules/chat.md), [auth module](frontend/modules/auth.md), [chat search](frontend/modules/chat-search.md), [chat group lifecycle](frontend/modules/chat-group-lifecycle.md), [chat thread gestures](frontend/modules/chat-thread-gestures.md), [posts module](frontend/modules/posts.md), [history reconciliation](protocols/history-reconciliation.md), [social-service channels](services/social-service-channels.md), [cross-client campaign](cross-client-campaign.md).
