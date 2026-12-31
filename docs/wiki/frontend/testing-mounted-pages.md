# Testing a mounted page (the chat page harness)

A source-reading assertion ("the file contains `followPendingChatOpening({`") proves a string, not
a behaviour: it passes when the call is dead code and fails on a harmless rename. The shared
harness `frontend/src/test/mainChatPageHarness.svelte.ts` mounts the real `MainChatPage` so a test
asserts what the page DOES with what it is given. Its first user is
`MainChatPage.pendingOpening.svelte.test.ts`, which replaced the last case of
`followPendingChatOpening.svelte.test.ts` (the composable's own cases stay: they run the effect
directly, the mounted one proves the page wires it).

## How it is built

- The chat singleton (`$lib/stores/globalChatSingleton.svelte`) is mocked at its module seam: the
  page gets `ChatPageFakes` (`session`, `convs`, `messaging`, `channels`, `notifs`). The fields a
  test drives are reactive `$state`; every selection is recorded in `fakes.selections` as
  `[key, cause]`, every other call in `fakes.calls`. A field the fakes do not hold reads
  `undefined`.
- The page's children (sidebar, thread, panels, dialogs) are `src/test/stubs/EmptyStub.svelte`:
  they draw nothing, so their own dependencies need no mock.
- The page is imported dynamically, AFTER the mocks are registered; the caller's file runs under
  `// @vitest-environment happy-dom` and imports the harness first.

## Using it

```ts
import { mountMainChatPage } from '../../test/mainChatPageHarness.svelte';
const page = await mountMainChatPage({ conversations: [[KEY, { id: KEY }]] });
await page.settle(); // effects, then the microtasks an async landing needs
expect(page.fakes.selections).toEqual([[KEY, 'pending-open']]);
page.unmount();
```

A new test that needs a field the fakes lack adds it to `makeChatPageFakes` with the behaviour the
test is about, never a catch-all: an unfaked field reading `undefined` is how a missing seam shows.

## Proving a test of this kind

A wiring test is only worth having if removing the wiring fails it. The pending-opening test was
checked by deleting the `followPendingChatOpening({...})` call from `MainChatPage.svelte` (the
first two cases fail: nothing is selected) and by wiring `isLoggedIn: () => false` (the same two
fail; the signed-out case passes either way, it guards the reverse). Renaming the `lateDraftWriter`
fake fails the salon case with the page's own `TypeError`, which is how the seam-collector was proven.

## Limits

`NOOP_METHODS` (`loadAndRestoreConversations`, `ensureMls`, `attemptReconnect`,
`startHistoryOfferReads`, ...) are SILENT no-ops: a test that passes says nothing about what those
do, only that the page survives their answering `undefined`. An error the page raises and nobody
catches (an effect calling a seam the fakes lack) is collected, and `unmount()` throws it, so the
test that met it fails. A fake whose answer the page iterates or calls (`resumeUnsentSends`,
`lateDraftWriter`) is defined with a real return value, not a no-op.

The harness needs the generated `src/lib/proto/canari.js` and `src/lib/wasm/` (the page's import
graph reaches them): run `bun run generate` first, as CI does. It mocks the singleton, so it says
nothing about `useConversations` itself: that has its own tests.
