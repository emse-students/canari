## Frontend hygiene: storage failures, silent catches, noise, residuals and SvelteKit 3

target: 1.12.5

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area. Readings that carry the `Reading owed - ` title stay separate entries._

### The 1.5.1 Pixel log - what the catch-up fix left (2026-10-30)

Svelte 5 warns `derived_inert` when a derived whose owner block is `INERT` (outro running) or destroyed is read from OUTSIDE that block (an async continuation, a callback, a parent reading a child's derived). It is not a read inside a teardown. Seen on the Pixel after salon sends (48 lines) and on web Firefox on opening a conversation or a profile (7 lines); not reproduced on desktop Chrome (2026-11-12). The in-app log keeps no stack, so the component is not named; the audit (`utils/svelteWarningAudit.ts`) now observes the in-app log wrapper, so the NEXT log carries the reading frames.

**2026-12-20:** no log with the reading frames exists in the repo or the wiki yet, so the component stays unnamed and a test without a reproduction would prove nothing; it waits for the first log of a build carrying the audit.

**Build:** name the component from the first log that carries the frames, then fix where it reads (most likely a value captured before an `await` and read after its block went). **Check:** a test that opens the view / sends and unmounts, with no `derived_inert` line.

### P3 - the console lines met during the web readings of 2026-12-04 that are neither expected nor necessary

Each is the visible end of something upstream ("NOISE IS NEVER ACCEPTABLE"). The revocation-check line is fixed (typed `SessionExpiredError`, info, nothing asked). Open:

1. **`[PENDING] pull ... on a DESTROYED MLS client`** (`BaseMlsService.ts`): a caller holds a destroyed client. The line now carries the asker's frames (`utils/stackFrames.ts`); the next log names it, then stop it pulling. The login's catch-up (`initializeConnection`) and the Welcome pull (`recovery.ts`) were read and are not it.
2. **`[CanariDBLog] is still open elsewhere - delete deferred`** (`utils/indexedDbDelete.ts:35`): NOT explained. Read 2026-12-20: `deviceReset` closes the log connection before the delete, and the log's own connection answers a `versionchange` delete with `end`, so a same-document holder cannot block it; the holder is another document without that handler (a tab or worker on an older build, plausible during a deploy). Closing earlier or awaiting the in-flight flush was tried and did not change a fake-indexeddb delete, so nothing was shipped. Needs a reading that names the other holder (tab count, build) before a fix.

**Check:** a web reading of sign-out and a device revocation shows none of the two lines.

### P3 - the small residuals the 1.8.3 and 1.8.4 reviews left, each with the test that closes it

Each line is deleted when it ships.

1. **A system-server throw while replaying a held frame is settled as FAILED.** `notify` rethrows a binder `RemoteException` (a `DeadSystemException` when the system died); keeping the frame (`STATE_BUSY`, retried by the job) was tried and REFUSED in review of #5173. Conditions to build it: (a) termination needs a durable bounded count or a proof - `RemoteException` also covers `TransactionTooLargeException`, deterministic for one frame, which would be kept for ever and stop its conversation's run (`stopsRun`); (b) the retry must not re-decrypt - the frame was already decrypted before the failed `notify` (`CanariFirebaseMessagingService.kt` ~6457), no decrypt cache exists, and MLS may refuse a second decrypt and DROP the message - so keep the plaintext or the decrypted line across the retry. Test: a throw N times ends settled; a retry after a failed post never decrypts twice.
3. **A landing counted as a gesture - the test half.** The cause half shipped (`advanceSelectionTurn('gesture' | 'landing')`, the skipped selection's line names which one it met). `followPendingChatOpening.svelte.test.ts` still asserts by reading the source of `MainChatPage.svelte` (last case): replace it with a behavioural test once a mounted `MainChatPage` harness exists (no test mounts it today).

### P3 - about a hundred promise rejections in the frontend end in an empty handler: triage owed, no fix yet

`silentCatchRatchet.test.ts` holds the count of the remaining shapes per file and fails on a new one (`git grep -nE '\.catch\(\(\) => (\{\}|undefined|null)\)' -- frontend/src`, tests excluded: 76 on 2026-12-16, 55 on 2026-12-23, **45 after the group-missing recovery of the catch-up sweep, 46 after the native socket's ping, disconnect and typing frames, the TLS closing alert, the ack flush ahead of a pull, the welcome-request member read, the post read of a link, the failed-open wait of `closeCachedStore`, and the login cancelled by a sign-out moved to `swallowed`**). The rule: ask of each handler whether it is the ONLY reader of the rejection. Another reader has it: leave it, with a comment naming that reader when not on the next line. A value the caller branches on: the branch logs. Nobody else reads it: `swallowed(tag, what)` (`utils/swallowed.ts`), or `readJsonBody` for a refusal's body.

**Empty `catch {}` blocks (2026-12-25, second pass):** `emptyCatchRatchet.test.ts` counts the try/catch shape per file like the rejection ratchet above (a syntax tree, a comment is not a statement). Built: storage faults are typed at the throw (`utils/browserStorage.ts`: `BrowserStorageError` quota / unavailable / other, `guardedStorage` logs once per cause, a full origin warns, an absent storage stays at debug) and the tab-leader claim and heartbeat, the reconcile records, the cached server version, the media touch dedup, the persist flag and the deep-link claim use it; a dozen non-storage blocks (notification permission, socket closes and frames, native flags, the form and role-history reads, the orphan group delete, the media cache) now log. Left: 26 files whose empty block is an expected state named by its comment (parsers answering `null`, URL parses, benchmark and metric `console.info` guards, `sessionConnection.ts`' not-initialised reads, `appLog.ts` and `appLogSpill.ts`, which cannot log through the log they feed). A pass from here proves one unreachable or logs it, and lowers the count in the test.

**Storage reads and the third ratchet (2026-12-26):** the READ side is built: `guardedStorageRead` (`utils/browserStorage.ts`) answers the fallback and logs the typed throw once per cause, `sessionStorageOrNull` opens `sessionStorage` the same way, and a `try` mixing a storage read and a `JSON.parse` is split so a malformed record and a refused storage are told apart (the pending acks, the tab-leader promotion and predecessor marks, the history reconcile records, the carried tab-commit requester, the deep-link claim, the media touch record, the personal timetable layer, the stay-signed-in flag, the boot prefetch). `storageCatchRatchet.test.ts` fails a new `try` over `localStorage` / `sessionStorage` whose handler holds no call and no `throw`; three files stay (`appLog.ts` cannot log through its own log, `isLikelyPrivateBrowsing.ts` is a probe, `keyboardHeightMemory.ts` is a test-only reset). The connection lifecycle's three `ensureMls()` catches (pause, resume, watchdog), the key-package reconcile skip, the preview ticket refresh and the settings device count now log; the empty-catch ratchet fell by five.

**2026-12-27, third pass:** the buffered-system-event replay after a Welcome (`setupMessageHandler.ts`) now logs a payload that does not parse, as the live path already did (a test proves it), and the injected SEO payload (`seo/injectedSeo.ts`) warns on a malformed block; the empty-catch ratchet fell by two files. Every remaining empty block was re-read: each is a parser answering `null`, a URL parse, a console guard, or falls through to a log written just below it, so none is a candidate without new evidence. Every remaining rejection handler of the ratchet above is a serialisation tail whose promise the caller still awaits (`run.catch(() => undefined)` after `return run`), re-read 2026-12-27.

**Left (read 2026-12-24, every one has its other reader named in its own comment):** the promise-chain tails (`BaseMlsService.ts` 9, `TauriMlsService.ts`, `callGroupCurrent.ts`, the mail files, the graine chains, `mediaCacheLedger.ts`, `outbox.ts`, `history.ts`, `fcmCache.ts`, `quickReplyDrain.ts`), the `handled up front` marks (`outboxBlob.ts`, `segmentedMediaStream.ts`, `callNoiseSuppression.ts`, `mediaBodyReader.ts`, `callKeyRollover.ts`, `progressDeadline.ts`) and the values with a logging branch (`mlsStatePersister.ts`, the two route preloads). A pass from here either proves a row unreachable with a test (a tail whose promise no one awaits) or leaves it; lower the ratchet count with each.

### P3 - SvelteKit 3 is adopted, only the history-state check after a deploy is left (2026-10-28)

SvelteKit 3 is in (`^3.5.3` in `frontend/package.json`). What the audit of #2613 left open:

1. **The history-state format changed** (`sveltekit:metadata`): one Back after a deploy onto an entry written by the OLD build changes the URL and not the page (read, not reproduced). **Closes** with one reproduction on dev across a pre-release, then nothing or a reload on an entry without the new metadata.

### P3 - WebKit's `UnknownError` "Connection to Indexed Database server lost": the throw is classified, the request path is not (review of #4488, 2026-12-06)

Built: `isClosedConnectionThrow` (`db/idbConnection.ts`) now also names an `UnknownError` carrying that text, raised by `db.transaction()`, and it leaves as the typed `IdbConnectionClosedError` (the next call reopens once); no consumer reads the text. Still open: the same `UnknownError` can also surface on a REQUEST or on a transaction's `error` after it began, which `begin` never sees; the stores' own request wrappers do not classify it. NEVER seen in a log of ours. **Signal that reopens it:** a failure line from an `IndexedDbStorage` method on iOS Safari or the home-screen web app whose cause is that `UnknownError`, after a long suspension (bench iPhone, web app in the background overnight, then a send).

### P3 - Envoyer mon journal a l'equipe: read one log sent from a phone, as an admin

Built (Settings > About, `POST /api/users/me/app-log`, `/admin/app-logs`, 30-day sweep; [app-log-submission](../app-log-submission.md)). Reading: on the bench phone, send a log, read it as an admin, confirm no message text appears in it.
