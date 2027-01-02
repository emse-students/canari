## P3 - Front-end clean-up: what still waits for a real log

target: 1.12.6

### The 1.5.1 Pixel log - what the catch-up fix left (2026-10-30)

Svelte 5 warns `derived_inert` when a derived whose owner block is `INERT` (outro running) or destroyed is read from OUTSIDE that block (an async continuation, a callback, a parent reading a child's derived). It is not a read inside a teardown. Seen on the Pixel after salon sends (48 lines) and on web Firefox on opening a conversation or a profile (7 lines); not reproduced on desktop Chrome (2026-11-12). The in-app log keeps no stack, so the component is not named; the audit (`utils/svelteWarningAudit.ts`) now observes the in-app log wrapper, so the NEXT log carries the reading frames.

**Waits for (2027-01-02: not nameable from the code):** the line `I [SVELTE] derived_inert read by <frames>`, printed right under the warning. **Capture:** the in-app log export, with its build number, after either sending in a salon and leaving it on the Pixel, or opening a conversation then a profile on web Firefox.

**Build:** name the component from those frames, then fix where it reads (most likely a value captured before an `await` and read after its block went). **Check:** a test that opens the view / sends and unmounts, with no `derived_inert` line.

### P3 - the console lines met during the web readings of 2026-12-04 that are neither expected nor necessary

Each is the visible end of something upstream ("NOISE IS NEVER ACCEPTABLE"). Built 2027-01-02: the in-app log's delete no longer defers on its own write, and the mailbox barrier of a destroyed client asks for no pull ([offline](../frontend/offline-and-weak-network.md#1310-a-connection-the-system-closed-is-reopened-2026-11-30)).

The barrier is the one asker found in the code; the frames behind the 2026-12-04 readings were never captured. **Waits for**, only if it comes back: `[PENDING] pull asked on a DESTROYED MLS client - ... Asked by <frames>` (or `pull issued`) in a web console or in-app log export after a sign-out or a device revocation. Then stop that caller.
