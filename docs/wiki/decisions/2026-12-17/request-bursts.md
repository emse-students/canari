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

## Left (see the backlog entry `request-bursts-what-is-left`)

Role permissions in the community admin panel (one GET per role, admin only), the live card's
association read, and the true file extension on public images.
