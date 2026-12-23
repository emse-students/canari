## P3 - Give the space pins list a screen (route-callers gate)

target: 1.12.3

The `route-callers` gate ([route-callers](../route-callers.md)) keeps ONE route in `ORPHANS_TO_DECIDE`
(`.github/scripts/lib/route-callers-exceptions.mjs`), dated 2026-12-23: `GET /api/posts/space-pins/:spaceId`,
the governor's list of a space's pins. The pin and unpin routes have a screen; the list never had a caller.
The lead's decision (2026-12-23) is to give it one in the space moderation screen. Delete the entry of
`ORPHANS_TO_DECIDE` in the pull request that adds the screen, then delete this file.
