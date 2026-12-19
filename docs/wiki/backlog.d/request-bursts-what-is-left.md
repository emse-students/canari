## Request bursts: what the first pass left (2026-12-17)

target: 1.12.0

The first pass ([decision](../decisions/2026-12-17/request-bursts.md)) removed the logo and group-row
fan-outs. Left:

- **True names for public images**: built in its own pull request (the address emitted as `<id>.webp`, the old address kept). Delete this line when it merges.
- **Role permissions**: `SidebarCommunityAdminPanel` reads `GET /api/channels/roles/:roleId/permissions`
  once per role (5 to 15, admin only, sequential). Return permissions with the workspace read or add a
  batch route.
- **`LiveIdentity`** reads `getAssociation(id)` per live card; the cached directory holds it.
- Shared-post and campus-trend previews are one `GET /api/posts/:id` each, bounded by viewport and
  cache; a posts-by-ids batch would close them.
- **Reads with no body deadline**: the request deadline bounds the response HEAD only, so a body
  that stalls after its head is unbounded. Not proven to be the cause of the blocked screen loading
  for ever (the queue behind stalled requests is the other candidate).
- **Server-emitted bare cover images**: the SEO head, push images and any server-built `<img>` address
  still use the bare `/api/media/public/<id>`; one distinct dynamic address each until they take the
  true name at emission.
- **Per-opening budgets** are asserted for the connection sync, discovery, the directory, the
  conversation list and the agenda (`SCREEN_OF_IMAGES_CEILING` = 30 for a screen of images, `OPENING_CEILING`
  = 10 for data reads, `utils/crawlBudget.ts`); the feed, community open and settings have no budget test yet.
