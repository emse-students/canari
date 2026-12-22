# Request bursts: fewer distinct addresses (2026-12-17)

**Fact.** The host's crawl protection blocks an address that asks for many DIFFERENT non-static GET
addresses in a short time. A GET counts by its last path segment unless the path ends in an image or
script extension or sits under `/api/users`. People behind one address add up. Two people were blocked
using the app normally. Charter: principle 2 (the essential is never lost) and 7 (simplicity); fixed
in how Canari asks, never by delaying or varying requests.

## What changed

| Opening | Distinct non-static addresses before | After |
| --- | --- | --- |
| `/lists` with a 200-tile directory | ~103 logos in one second | only the tiles near the screen (about a dozen) |
| Conversation list with many group images | one per group, left to the browser | only rows near the screen |
| Sweep over absent local groups (170 communities and salons, every connection) | 170 (`GET /api/mls/groups/:id`) | 1 to 2 (`POST /api/mls/group-rows`, 100 per request) |

- Logos and group images: `AssociationAvatar` and `GroupAvatar` keep the placeholder (same box, no
  layout shift) until `nearViewport` says the tile is near; a logo already held in memory shows at
  once (`isAssociationLogoHeld`). One mechanism, in the shared avatar and placeholder
  (`nearViewportWhen`). Card icons (`CardTile`) are native `loading="lazy"`.
- Group rows: server `POST /api/mls/group-rows` (cap `GROUP_ROWS_MAX_GROUPS` = 100, the single read's
  shape and guard); client `primeGroupRows` hands each row to the next single reader of that id, which
  then sends nothing. A server older than the route answers 404: warned once, readers keep their
  single read (compatible with installed clients, which never call the new route).
- Ceilings (`utils/crawlBudget.ts`): `OPENING_CEILING` = 10 distinct non-static addresses for a DATA
  opening (a tenth of the ~100 capacity), asserted by driving the REAL sweeps (`groupSweep.requestBudget.test.ts`:
  170 and 340 without the batch); `SCREEN_OF_IMAGES_CEILING` = 30 for one screen of images (three people
  behind one address stay under 100), asserted for the directory, the conversation list and the agenda
  (`openingRequestBudget.svelte.test.ts`).
- The batch route is remembered missing per session after one 404; a 5xx is held for the groups, not
  answered by one read per group.

## Second pass (2026-12-20)

| Opening | Distinct addresses before | After |
| --- | --- | --- |
| Community admin panel, roles tab | 1 + one `GET /api/channels/roles/:id/permissions` per role (5 to 15) | 1: the workspace read already carries each role's `permissions` (`rolePermissionsOf`); a role without its list fails the load out loud, never drawn as granting nothing |
| A feed of live cards (association lives) | one `GET /api/associations/:id` per card | 1: the cached catalogue (`getAssociationFromCatalogue`, the `listAssociations` cache) |
| Shared-post bubbles and campus-trend rows of one screen | one `GET /api/posts/:id` each | 1: `POST /api/posts/by-ids` (cap `POSTS_BY_IDS_MAX` = 50) |

- `POST /api/posts/by-ids` answers `{ results: { <id>: { post } | { status } } }`: each id goes through
  the single read (`PostsService.getById`), so a post the reader may not see is the SAME verdict (404,
  403), now per id, and no second copy of the visibility rule exists. Same guards as the single read.
- Client: `readPostCoalesced` joins the reads of one turn of the event loop (the cards that became near
  in one observer callback) into one request; a lone read stays the single `GET`. Coalescing is an
  optimisation only: a read that misses the window costs one more request. A batch failure fails each
  card (`failed`, not cached), never one read per post; a server older than the route answers 404, warned
  once, and each card reads its own post (a shim, [legacy-compatibility](../../legacy-compatibility.md)).
- The old per-role route stays on the server for builds up to `1.12.0`; the client method is deleted.

## Third pass (2026-12-21)

- Push images: the native halves ask for a public image by its true name (`.webp`), as the web does
  (`withTrueImageName`): Android through `SocialPushIcon.publicMediaPath`, iOS in the notification
  extension; `publicImageTrueName.guard.test.ts` pins both (the native halves are verified by
  compiling). An older image that kept another format is redirected by media-service, which the
  native clients follow.
- Per-opening budgets now also cover the feed (`feedOpening.requestBudget.test.ts`: shared-post
  previews and live cards), the community open (`communityOpening.requestBudget.test.ts`: members and
  role grid over one workspace read) and the settings sections that list people
  (`settingsOpening.requestBudget.svelte.test.ts`: blocked people, reduced bells).
- Built 2026-12-21 earlier: a READ body silent for 30 s is abandoned (typed `BodyStalledError`), and
  the SEO head names a cover image by its true name.

Nothing is left on this chantier.
