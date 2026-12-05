## P3 - the console lines met during the web readings of 2026-12-04 that are neither expected nor necessary

target: 1.10.0

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Met on dev, `1.8.7-alpha.1`, desktop Chrome, during the passing-computer, refresh-receipt, Notifications
and back-link readings ([reading](reading-owed-a-passing-computer-sign-in-leaves-nothing.md)): four browser
sessions of two test accounts, every console line recorded over CDP and counted. Each line below is the
visible end of something upstream (the rule: [CLAUDE.md](../../../CLAUDE.md), "NOISE IS NEVER
ACCEPTABLE"); the ones already filed elsewhere are not repeated.

1. **CLOSED 2026-12-05 - `History msg error: Error: Group not found: <group>`, ~500 lines per new
   device.** The line was the visible end of a principle-2 defect: the archive replay walked a group
   the device did not hold and consumed every refused row, including rows a pending join would have
   made readable. The replay of an unheld group now returns at entry, fetching and consuming nothing,
   in one line ([history-reconciliation](../protocols/history-reconciliation.md#a-group-this-device-does-not-hold-is-not-walked-2026-12-05)).
2. **The Content Security Policy blocks an inline script on EVERY page load** (`Executing inline script
   violates ... 'script-src' ...`, 40 lines, at `error`). It is not ours: `/login` as served carries the
   seven inline scripts whose hashes the policy lists, and an eighth -
   `(function(){function c(){var b=a.contentDocument||...` - injected by the edge in front of dev
   (Cloudflare's JavaScript detection), whose content changes per response so no hash can allow it.
   Either the edge stops injecting it on this host, or the policy names its origin; today every page
   load of every web user on that estate logs a CSP error. (Production was not read.)
3. **`GET /api/users/me/notes` answered 410 on every fresh device** (7 lines `Failed to load resource:
   ... 410`). 410 `NOTEPAD_MOVED` is core-service's documented answer once the notepad moved
   (`users.controller.ts`), so each new device learns by failing what a fact could tell it
   ([CLAUDE.md](../../../CLAUDE.md), "NEVER LEARN BY FAILING").
4. **Work still running after a sign-out or a dead session, at `error`:** `Failed to fetch presence
   SessionExpiredError` (17, a presence beat 3 s after a sign-out, on `/login`), `[POSTS] the access
   token could not be read` and `[POSTS] attached form ... could not be read - left as a placeholder`
   (`SignOutInProgressError` / `SessionExpiredError`, 12), `[PENDING] pull asked on a DESTROYED MLS
   client` (1). A sign-out is an outcome; the work it cancels has nothing to report at `error`.
5. **`[MLS] revocation check not answered - treated as NOT revoked: SessionExpiredError`** (2, at `warn`):
   a fallback taken on the device a `device_revoked` frame had just revoked - the check is asked with
   an access token that died with the session, so its answer was already known.
6. **`[RESET] CanariDBLog is still open elsewhere - delete deferred`** (2): the wipe races its own log
   database.
7. **`[callback] error: OidcSignInError: Cet ordinateur garde déjà votre compte Canari ...`** (1, at
   `error`, `1.8.7-alpha.3`, [reading](reading-owed-a-passing-sign-out-ends-the-miconnect-session.md)):
   a passing sign-in refused because the browser keeps the account durably is a designed outcome, already
   said at `warn` by `[VISITOR] passing sign-in refused`; the callback page reports it again as an error.

Also seen, already filed: `[HISTORY_ADDRESSED] REFUSED an addressed history_bundle ... - no-open-ask`
24 times at `error` on the fresh devices
([fixed, none on `1.9.0-alpha.1`](../device-verification.md#the-readings-of-2026-12-05-190-alpha1-on-the-mi-9t-the-iphone-12-and-dev)), and
`[CHANNEL] ... unreadable and not rendered - missing seed ... (repairable)` on each fresh device's first
listing.

**Built 2026-12-05 (branch `fix/web-readings-noise-2026-12-04`):**

- **1, STILL OPEN:** moved to its own work: the replay opens a decrypt session for a group it does not hold (groupWasLocal false) and consumes its rows; see review of #4451.
- **4, fixed:** `isSessionEnded` (verdict carried by the error type) changes the line of the presence poll that fails on a dead session (the request is still sent), the post page's token read and the attached form's read to one `log` line. STILL OPEN: `[PENDING] pull asked on a DESTROYED MLS client` (a caller holding a destroyed client; the caller is not yet found).
- **7, fixed:** the callback page logs a `visitor-refused` outcome at `info` (already said at `warn` by `[VISITOR]`); other `OidcSignInError`s keep `error`.
- **2, owed to the edge:** the injected script is Cloudflare's, not ours; needs the owner to stop the injection on that host (or an origin allow in the policy) - nothing in this repo fixes it.
- **3, not built:** the 410 is a designed answer and a fresh device can only learn it by asking; avoiding the request needs a server-told fact in an already-fetched response (a core-service change), and the browser prints that line for any non-2xx.
- **5, 6, not built:** a fallback taken on a dead session and the wipe racing its own log database each need a design pass.

_2026-12-05, `1.9.0-alpha.1`: item 3 met again, once (`GET /api/users/me/notes -> 410`), on a device freshly minted on W3 ([sitting](../device-verification.md#the-readings-of-2026-12-05-190-alpha1-on-the-mi-9t-the-iphone-12-and-dev))._
