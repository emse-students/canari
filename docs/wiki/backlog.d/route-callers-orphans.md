## P3 - Decide the served routes nobody calls (route-callers gate)

target: 1.12.3

The `route-callers` gate ([route-callers](../route-callers.md)) landed green with six routes in
`ORPHANS_TO_DECIDE` (`.github/scripts/lib/route-callers-exceptions.mjs`), dated 2026-12-23; the others the
first run found were removed or declared. Decide each (owner's rule: a route nobody calls is a missing
screen or an attack surface to remove) and delete its entry in the same pull request:

- `POST /api/mls/kick-stale-user` - remove, reviewed as MLS membership code.
- `POST /api/channels/roles` - remove with `ChannelService.createRole`; keep the specs the other role routes need.
- `GET /api/posts/space-pins/:spaceId` - add it to the space moderation screen, or remove.
- `POST /api/media/internal/promote-public` - remove, the repair is done.
- `GET /api/forms/:id/submission` - remove with `getSubmission`, close its legacy row.
- `GET /api/associations/categories` - remove, with the held drop of `association_categories`.

When the list is empty, delete this file.
