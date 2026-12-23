## P3 - Decide the served routes nobody calls (route-callers gate)

target: 1.12.3

The `route-callers` gate ([route-callers](../route-callers.md)) landed green with three routes in
`ORPHANS_TO_DECIDE` (`.github/scripts/lib/route-callers-exceptions.mjs`), dated 2026-12-23. Decide each
(owner's rule: a route nobody calls is a missing screen or an attack surface to remove) and delete its
entry in the same pull request:

- `PUT /api/calls/sfu/tracks/close` - remove, or wire the Cloudflare leg to close a track mid-call.
- `GET /api/associations/me/push-mutes` - legacy condition met (floor `1.12.0`): remove, with the
  `:id/push-mute` routes if they have no caller either, and plan the held drop of `association_push_mutes`.
- `GET /api/posts/me/suggested-posts` - legacy condition met (floor `1.12.0` against `1.6.9`): remove with
  `PostsService.listSuggestedPosts`; update [legacy-compatibility](../legacy-compatibility.md).

When the list is empty, delete this file.
