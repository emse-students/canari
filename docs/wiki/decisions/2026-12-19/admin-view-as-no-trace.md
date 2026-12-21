# "Voir en tant que": built read-only, with NO trace (owner, 2026-12-19)

**Charter**: principle 1 (your messages are yours) first, then 3, 5 and 7, [principes](../../../principes.md).
Owner decision, recorded so it is not asked again: the lead's proposed journal row of the
[2026-12-17 design](../2026-12-17/admin-view-as-member-design.md) is **refused**. The tool leaves **no
trace**: nothing is recorded or logged naming who was viewed, and the admin cannot act as the member.
This closes the question parked in [open-questions](../../open-questions.md) (the entry is deleted).

## What is built

`/admin/people/<id>/view-as`, linked from the person's page: the five chronological feeds (Tout, Suivis,
Personnalise, Associations, CanaReels) as that member's audience draws them, each row with the doors that
open it to them ("visible because: space shared with the author"). Server side, `GET
/api/posts/admin/view-as` and `GET /api/posts/admin/view-as/post/:postId` in social-service
(`AdminViewAsController`), behind `NginxAuthGuard`, `GlobalAdminGuard` and the per-user throttle.

## Principle check, surface by surface

| Surface | Exposed? | Why this holds the charter |
| --- | --- | --- |
| Chat, groups, mail, calls, any MLS ciphertext | **Never** | The server holds only ciphertext and cannot read it (principle 1). The controller lives in social-service and a spec fails if it imports a chat, media-key, session, notification or mail module. The page says so in its banner. |
| Campus feed tabs, associations, CanaReels (chronological) | Yes | These are posts the member's audience already lets other members read; the tool shows what the member's own feed shows, nothing more. |
| The ranked "Pour toi" and the ranked reels list | **No** | A ranked first page WRITES its snapshot; refused by the query validator AND again in the service. |
| Anonymous posts | Served as the member is served them | The reader is the member with `isAdmin: false`, so the writer's name stays withheld as it is for them: the tool does not unmask. |
| Notifications, drafts, blocks, follows, settings, sessions, devices | **Never** | No route exists. |
| Reactions, comments, seen marks, view counts, presence | **Never written** | The page has no action bar; every route is a GET; the service reads no cache and writes no row. |

## How "no trace" is guaranteed (each point held by a test)

1. **No journal, no table, no migration**: the controller and the DTO contain no `INSERT`, `journal` or
   `.save(` (spec `admin-view-as.controller.spec.ts`).
2. **No application log names a person**: the member's id is a query parameter that no `logger` call in
   the controller or service reads; the admin's own id is not read either (`x-user-id` is never taken,
   the subject is `asUserId`). The frontend logs the feed and the offset, never the id
   (`page.svelte.test.ts`).
3. **No access-log line names the member**: the id travels in the query, so the edge access log drops the
   whole query of `/api/posts/admin/view-as` (case-insensitive, as the service routes), and the page path
   `/admin/people/<id>/view-as` (a reload or a deep link) is logged with `redacted` for the id
   (`$route_redacted_request_uri`, `access-log-redaction.test.mjs`, with negative cases).
   The nginx ERROR log, which prints the raw request line on an upstream failure, is covered for the API
   route by its own `location` at `error_log ... crit`, asserted by the same test.
4. **No cache, no ranking snapshot, no mark**: redis is replaced by a proxy that fails the test on any
   use; every SQL statement of the read path is a `SELECT`.
5. **Not a log-in**: no token, cookie or session is minted for the member, and the member is never
   notified.

**Anonymous posts**: the row is served with the member as reader and the admin flag off, so the writer
is withheld as for the member, and the "doors" shown on it collapse to one neutral `anonymous` (an
"author" or "follower" door would name the writer); pinned by specs on the list and the explain route.

What is NOT removed, stated plainly: the nginx error log of the PAGE path `/admin/people/<id>/view-as`
(a failure of the page's own upstream prints the raw request line with the id; it needs an
nginx-level fault); the database and proxy keep their ordinary operational telemetry (connection
counts, a request's existence and timing), which names no member.

## Authorization and read-only

A platform admin only, checked on the server from the nginx-set `X-Global-Admin` header; a member, a
moderator and a BDE admin receive 403 (spec). The subject is never `x-user-id`. The whole controller has
exactly two handlers, both `GET`.

## Left

The member picker is the person's page (one person at a time). Other surfaces (institutions' own feeds,
the calendar) are not exposed and would each need this same table.

## Read on dev (1.12.1-alpha.1)

Read 2026-12-19 by the lead, as a dev platform admin, against two seed members on different campuses
and formations (Saint-Etienne ICM, Gardanne). PASS on every point:

- The feeds differ as the audience rules say, in Tout, Suivis, Associations and CanaReels, and every
  row names the door that opens it ("audience de l'association", "espace partagé avec l'auteur",
  "auteur du post").
- An anonymous post (one dev-only test post, deleted afterwards) shows only the neutral door, "post
  anonyme : la porte qui l'ouvre n'est pas montrée", with no writer name or avatar, and only to the
  member who can see it.
- The page carries no message and no action control beyond the feed tabs and paging.
- A non-admin account opening `/admin/people/<id>/view-as` is sent to `/dashboard` and sees nothing.
