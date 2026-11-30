## P3 - the small residuals the 1.8.3 and 1.8.4 reviews left, each with the test that closes it

target: 1.8.5

Non-blocking findings of the adversarial reviews, gathered so none lives only in a chat. Each line is
deleted when it ships; a line that grows becomes its own entry.

1. **Android banner instants (review of #4110).** `SupersededLines.actionInstants` falls back to the
   REPLAYED message's instants when the newest line is a placeholder (`sentAt` 0), so "Marquer comme
   lu" can name an older instant than the newest shown line. Use the max instants across the shown
   lines, or the server instant; extend `SupersededLinesTest`. Also check that a `notify` throw caused
   by the system server (`RemoteException`, `DeadSystemException`) is classified as kept, not FAILED,
   as the shade reads already are.
2. **The minesweeper page (after #4106).** Escape on `/games/play` should follow the Back link (it
   closed the old modal; a desktop keyboard user has lost it), and the page needs a visually hidden
   `h1`. A component test for each.
3. **The post composer and the link preview (review of #4150-#4152).** `CreatePostForm.svelte`: the
   doc comment "The events a post as an association may link to" sits above `eventNotOfAuthorSentence`,
   which needs its own. `unlinkableSelection` (`lib/posts/postEventLink.ts`) logs inside a `$derived`,
   so the line repeats at every recompute (noise rule): log at the change, not in the derivation.
   `LinkPreviewCard.svelte`: the wide-cover probe duplicates the Open Graph picture's probe (one
   helper), and the square-to-wide swap flashes.
4. **The background worker's notice streak (same review).** `MlsBackgroundWorker.kt` reads, increments
   and writes its streak without a lock: two workers can both show the notice (harmless, a double
   notice).
5. **Connectivity (residual of #4171).** The pending pull and the history batch of `mlsDeliveryApi`
   call `notifyServerReachable()` from a raw fetch with no stack, so a WebView answer can still lift a
   verdict the plugin earned ([offline-and-weak-network](../frontend/offline-and-weak-network.md)):
   thread the `Response` through so its stack is known; extend `connectivity.test.ts`.
6. **A size refusal remembered by file name (#4167).** It is never consumed, so a later unrelated
   empty pick of a file with the same name reads "too large". Key it on the pick, consume it once.
7. **A landing counted as a gesture (review of #4224).** A `notifNav` landing that completes selects
   with the tap's cause (`openNotificationTarget` passes `notifNav.from`) and so counts as a reader
   gesture; give landings their own cause, or pass `gesture = false`. A salon press is counted twice
   (harmless). `followPendingChatOpening.svelte.test.ts` asserts by reading the source of
   `MainChatPage.svelte`, a weak test: replace it with a behavioural one.
8. **A chunk-count cap in `scanPng` (review of #4226).** The walk to the first `IDAT` goes "however
   far"; refuse a PNG with more than a few hundred chunks before `IDAT`, with a test on a crafted file.
9. **A `set-caches` run killed between its `.env` write and the recreate (1.8.4).** The `.env` then
   holds `AUTHENTIK_CACHE__TIMEOUT_*=0` lines that no running container carries, and a rerun is REFUSED
   by the "nothing staged by hand rides along" check (fail-safe, the hand step shown;
   [authentik](../infrastructure/authentik.md)). The fix: `set-caches` treats those exact lines at `0`
   as the value it is about to write, not as a staged change, so the rerun completes by itself;
   `authentik-release.test.sh` plants a killed run and asserts the rerun recreates and passes.
10. **Known behaviour, not a defect (review of #4282):** a name removed by hand from both the `.env`
    and the sibling container counts as "sibling" and is carried, which is what the sibling rule
    intends. To be written as such into #4282's wiki section (the `set-caches` paragraph of
    authentik.md) once #4282 merges - it edits that same paragraph, so this pull request does not -
    and this line deleted then.
