## P3 - the console lines met during the web readings of 2026-12-04 that are neither expected nor necessary

target: 1.10.0

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Met on dev, `1.8.7-alpha.1`, desktop Chrome, during the passing-computer, refresh-receipt, Notifications
and back-link readings ([reading](reading-owed-a-passing-computer-sign-in-leaves-nothing.md)): four browser
sessions of two test accounts, every console line recorded over CDP and counted. Each line below is the
visible end of something upstream (the rule: [CLAUDE.md](../../../CLAUDE.md), "NOISE IS NEVER
ACCEPTABLE"). Two items of the first pass are closed and gone: the `Group not found` replay lines (fixed
2026-12-05, [history-reconciliation](../protocols/history-reconciliation.md#a-group-this-device-does-not-hold-is-not-walked-2026-12-05))
and the passing sign-in refusal logged as an error (fixed, now `info`).

2. **The Content Security Policy blocks an inline script on EVERY page load of dev** (`Executing inline
   script violates ... 'script-src' ...`, 40 lines, at `error`; first seen 2026-11-17, still on `1.7.2-alpha.4`).
   It is not ours: `/login` as served carries the seven inline scripts whose hashes the policy lists, and
   an eighth - `(function(){function c(){var b=a.contentDocument||...` - is injected by the edge in front
   of dev (Cloudflare's JavaScript detection), whose content changes per response so no hash can allow it.
   Owed to the edge (owner side): stop the injection on that host, or let the policy name its origin;
   nothing in this repo fixes it. (Production was not read.)
3. **`GET /api/users/me/notes` answered 410 on every fresh device** (7 lines `Failed to load resource:
   ... 410`). 410 `NOTEPAD_MOVED` is core-service's documented answer once the notepad moved
   (`users.controller.ts`), so each new device learns by failing what a fact could tell it
   ([CLAUDE.md](../../../CLAUDE.md), "NEVER LEARN BY FAILING"). Not built: the 410 is a designed answer and a
   fresh device can only learn it by asking; avoiding the request needs a server-told fact in an
   already-fetched response (a core-service change), and the browser prints that line for any non-2xx.
4. **Still open: `[PENDING] pull asked on a DESTROYED MLS client`** (1, a caller holding a destroyed client;
   the caller is not yet found). The other lines of the first pass (the presence poll, the post page's token
   read and the attached form's read on a dead session) are fixed: `isSessionEnded` turns them into one `log` line.
5. **`[MLS] revocation check not answered - treated as NOT revoked: SessionExpiredError`** (2, at `warn`):
   a fallback taken on the device a `device_revoked` frame had just revoked - the check is asked with
   an access token that died with the session, so its answer was already known. Needs a design pass.
6. **`[RESET] CanariDBLog is still open elsewhere - delete deferred`** (2): the wipe races its own log
   database. Needs a design pass.

_2026-12-05, `1.9.0-alpha.1`: item 3 met again, once (`GET /api/users/me/notes -> 410`), on a device freshly minted on W3 ([sitting](../device-verification.md#the-readings-of-2026-12-05-190-alpha1-on-the-mi-9t-the-iphone-12-and-dev))._
