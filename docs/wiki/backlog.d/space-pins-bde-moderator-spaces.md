## P3 - a BDE moderator cannot reach the pinned-posts list of the space it governs

target: 1.12.4

The "Epingles" tab of `/admin/moderation` lists a space's pins (`GET /api/posts/space-pins/:spaceId`), but its space
picker reads `listSpaces`, which only the platform admin may call, so the tab is drawn for that tier alone. A holder of
`MODERATE` in a space's BDE may pin there and the route accepts them, yet they have nothing to enumerate the spaces they
govern with. Needs a read of "the spaces the caller may pin in" (the same predicate as `MAY_PIN_IN_SPACE_SQL`), then the
tab for every content moderator. Mechanism: [admin](../frontend/modules/admin.md#moderation).
