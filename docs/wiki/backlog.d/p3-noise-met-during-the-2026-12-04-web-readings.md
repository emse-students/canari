## P3 - the console lines met during the web readings of 2026-12-04 that are neither expected nor necessary

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Met on dev, `1.8.7-alpha.1`, desktop Chrome, during the passing-computer, refresh-receipt, Notifications
and back-link readings ([reading](reading-owed-a-passing-computer-sign-in-leaves-nothing.md)): four browser
sessions of two test accounts, every console line recorded over CDP and counted. Each line below is the
visible end of something upstream (the rule: [CLAUDE.md](../../../CLAUDE.md), "NOISE IS NEVER
ACCEPTABLE"). Three items of the first pass are closed and gone (the edge-injected CSP inline script was forgiven by owner decision 2026-12-07; it is the owner's and Cloudflare's side): the `Group not found` replay lines (fixed
2026-12-05, [history-reconciliation](../protocols/history-reconciliation.md#a-group-this-device-does-not-hold-is-not-walked-2026-12-05))
and the passing sign-in refusal logged as an error (fixed, now `info`).

1. **`GET /api/users/me/notes` answered 410 on every fresh device** (7 lines `Failed to load resource:
   ... 410`). 410 `NOTEPAD_MOVED` is core-service's documented answer once the notepad moved
   (`users.controller.ts`), so each new device learns by failing what a fact could tell it
   ([CLAUDE.md](../../../CLAUDE.md), "NEVER LEARN BY FAILING"). Not built: the 410 is a designed answer and a
   fresh device can only learn it by asking; avoiding the request needs a server-told fact in an
   already-fetched response (a core-service change), and the browser prints that line for any non-2xx.
2. **Still open: `[PENDING] pull asked on a DESTROYED MLS client`** (1, a caller holding a destroyed client;
   the caller is not yet found). The other lines of the first pass (the presence poll, the post page's token
   read and the attached form's read on a dead session) are fixed: `isSessionEnded` turns them into one `log` line.
3. **`[MLS] revocation check not answered - treated as NOT revoked: SessionExpiredError`** (2, at `warn`):
   a fallback taken on the device a `device_revoked` frame had just revoked - the check is asked with
   an access token that died with the session, so its answer was already known. Needs a design pass.
4. **`[RESET] CanariDBLog is still open elsewhere - delete deferred`** (2): the wipe races its own log
   database. Needs a design pass.

_2026-12-05, `1.9.0-alpha.1`: item 1 met again, once (`GET /api/users/me/notes -> 410`), on a device freshly minted on W3 ([sitting](../device-verification.md#the-readings-of-2026-12-05-190-alpha1-on-the-mi-9t-the-iphone-12-and-dev))._
