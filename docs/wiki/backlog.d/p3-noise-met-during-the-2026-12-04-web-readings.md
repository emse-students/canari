## P3 - the console lines met during the web readings of 2026-12-04 that are neither expected nor necessary

target: 1.9.0

Met on dev, `1.8.7-alpha.1`, desktop Chrome, during the passing-computer, refresh-receipt, Notifications
and back-link readings ([reading](reading-owed-a-passing-computer-sign-in-leaves-nothing.md)): four browser
sessions of two test accounts, every console line recorded over CDP and counted. Each line below is the
visible end of something upstream (the rule: [CLAUDE.md](../../../CLAUDE.md), "NOISE IS NEVER
ACCEPTABLE"); the ones already filed elsewhere are not repeated.

1. **`History msg error: Error: Group not found: <group>` - about 500 lines per new device, 2180 in all.**
   Each fresh web device's history import (three passing sign-ins, of both accounts) logged ~500 of them
   for ONE group the device holds no state for yet (the same group for both accounts, which share it),
   plus a few dozen for five other groups - at `warn`, from the catch-all arm of the history replay
   (`frontend/src/lib/utils/chat/history.ts`, the replay's last `console.warn`). A frame of a
   group this device is not (yet) a member of is a known state, not an error: it belongs with the
   retry/unreadable classification beside it, counted once per page, and the burst says the replay
   re-reads the same group's frames hundreds of times in one pass.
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
([entry](p2-a-new-device-refuses-the-join-push-of-groups-it-was-admitted-to-unsolicited.md)), and
`[CHANNEL] ... unreadable and not rendered - missing seed ... (repairable)` on each fresh device's first
listing.

**Built 2026-12-05 (branch `fix/web-readings-noise-2026-12-04`):**

- **1, fixed at the classifier:** `Group not found` is now `group-unknown` (`mlsDecryptError.ts`), counted per page by the replay and said once at `info`; the row is consumed as before. STILL OPEN: why one group's frames are re-read hundreds of times in one pass.
- **4, fixed:** `isSessionEnded` (verdict carried by the error type) stops the presence beat, the post page's token read and the attached form's read at one `log` line. STILL OPEN: `[PENDING] pull asked on a DESTROYED MLS client` (a caller holding a destroyed client; the caller is not yet found).
- **7, fixed:** the callback page logs a `visitor-refused` outcome at `info` (already said at `warn` by `[VISITOR]`); other `OidcSignInError`s keep `error`.
- **2, owed to the edge:** the injected script is Cloudflare's, not ours; needs the owner to stop the injection on that host (or an origin allow in the policy) - nothing in this repo fixes it.
- **3, not built:** the 410 is a designed answer and a fresh device can only learn it by asking; avoiding the request needs a server-told fact in an already-fetched response (a core-service change), and the browser prints that line for any non-2xx.
- **5, 6, not built:** a fallback taken on a dead session and the wipe racing its own log database each need a design pass.
