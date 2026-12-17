## Request bursts: what the first pass left (2026-12-17)

target: 1.11.2

The first pass ([decision](../decisions/2026-12-17/request-bursts.md)) removed the logo and group-row
fan-outs. Left:

- **True names for public images**: serve and emit `/api/media/public/<uuid>.<ext>` from the stored
  content type (static to the host), the old address kept working. Every parser of that path must be
  enumerated first (migration 106 CHECK, push content parser, post-preview parser,
  `association-image-url.ts`, mail and nginx rules). Derive the suffix where the address is emitted;
  one cache entry per image.
- **Role permissions**: `SidebarCommunityAdminPanel` reads `GET /api/channels/roles/:roleId/permissions`
  once per role (5 to 15, admin only, sequential). Return permissions with the workspace read or add a
  batch route.
- **`LiveIdentity`** reads `getAssociation(id)` per live card; the cached directory holds it.
- Shared-post and campus-trend previews are one `GET /api/posts/:id` each, bounded by viewport and
  cache; a posts-by-ids batch would close them.
- **Reads with no body deadline**: the request deadline bounds the response HEAD only, so a body
  that stalls after its head is unbounded. Not proven to be the cause of the blocked screen loading
  for ever (the queue behind stalled requests is the other candidate).
