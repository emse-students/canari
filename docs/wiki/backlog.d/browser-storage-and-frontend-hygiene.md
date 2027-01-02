## P3 - Front-end clean-up: what still waits for a real log

target: 1.12.6

### The 1.5.1 Pixel log - what the catch-up fix left (2026-10-30)

Svelte 5 warns `derived_inert` when a derived whose owner block is `INERT` (outro running) or destroyed is read from OUTSIDE that block (an async continuation, a callback, a parent reading a child's derived). It is not a read inside a teardown. Seen on the Pixel after salon sends (48 lines) and on web Firefox on opening a conversation or a profile (7 lines); not reproduced on desktop Chrome (2026-11-12). The in-app log keeps no stack, so the component is not named; the audit (`utils/svelteWarningAudit.ts`) now observes the in-app log wrapper, so the NEXT log carries the reading frames.

**Waits for (2027-01-02: not nameable from the code):** the line `I [SVELTE] derived_inert read by <frames>`, printed right under the warning. **Capture:** the in-app log export, with its build number, after either sending in a salon and leaving it on the Pixel, or opening a conversation then a profile on web Firefox.

**Build:** name the component from those frames, then fix where it reads (most likely a value captured before an `await` and read after its block went). **Check:** a test that opens the view / sends and unmounts, with no `derived_inert` line.

### P3 - the console lines met during the web readings of 2026-12-04 that are neither expected nor necessary

Each is the visible end of something upstream ("NOISE IS NEVER ACCEPTABLE"). Built 2027-01-02: the in-app log's delete no longer defers on its own write, and the mailbox barrier of a destroyed client asks for no pull ([offline](../frontend/offline-and-weak-network.md#1310-a-connection-the-system-closed-is-reopened-2026-11-30)).

The barrier is the one asker found in the code; the frames behind the 2026-12-04 readings were never captured. **Waits for**, only if it comes back: `[PENDING] pull asked on a DESTROYED MLS client - ... Asked by <frames>` (or `pull issued`) in a web console or in-app log export after a sign-out or a device revocation. Then stop that caller.

### P3 - about a hundred promise rejections in the frontend end in an empty handler: triage owed, no fix yet

`silentCatchRatchet.test.ts` holds the count of the remaining shapes per file and fails on a new one (`git grep -nE '\.catch\(\(\) => (\{\}|undefined|null)\)' -- frontend/src`, tests excluded: 76 on 2026-12-16, 55 on 2026-12-23, **45 after the group-missing recovery of the catch-up sweep, 46 after the native socket's ping, disconnect and typing frames, the TLS closing alert, the ack flush ahead of a pull, the welcome-request member read, the post read of a link, the failed-open wait of `closeCachedStore`, and the login cancelled by a sign-out moved to `swallowed`**). The rule: ask of each handler whether it is the ONLY reader of the rejection. Another reader has it: leave it, with a comment naming that reader when not on the next line. A value the caller branches on: the branch logs. Nobody else reads it: `swallowed(tag, what)` (`utils/swallowed.ts`), or `readJsonBody` for a refusal's body.

**Built and closed (2026-12-25 to 12-27):** typed storage faults (`utils/browserStorage.ts`), guarded storage reads, three ratchets (`silentCatchRatchet`, `emptyCatchRatchet`, `storageCatchRatchet`) and the logging of every non-storage empty block that could be one. Every remaining rejection handler is a serialisation tail whose promise a caller still awaits, and every remaining empty `catch {}` is a parser answering `null`, a URL parse, a console guard, or `appLog.ts` / `appLogSpill.ts` (which cannot log through the log they feed); each names its other reader in its own comment. **Nothing is buildable here without new evidence**: a pass from here either proves a row unreachable with a test or leaves it, lowering the ratchet count.

### P3 - WebKit's `UnknownError` "Connection to Indexed Database server lost": the throw is classified, the request path is not (review of #4488, 2026-12-06)

Built: `isClosedConnectionThrow` (`db/idbConnection.ts`) now also names an `UnknownError` carrying that text, raised by `db.transaction()`, and it leaves as the typed `IdbConnectionClosedError` (the next call reopens once); no consumer reads the text. **Lead decision 2027-01-01: not built speculatively; the whole entry is evidence-only and waits on a first real log** (the `derived_inert` frames, the `[PENDING]` line, and this one). Still open: the same `UnknownError` can also surface on a REQUEST or on a transaction's `error` after it began, which `begin` never sees; the stores' own request wrappers do not classify it. NEVER seen in a log of ours. **Signal that reopens it:** a failure line from an `IndexedDbStorage` method on iOS Safari or the home-screen web app whose cause is that `UnknownError`, after a long suspension (bench iPhone, web app in the background overnight, then a send).
