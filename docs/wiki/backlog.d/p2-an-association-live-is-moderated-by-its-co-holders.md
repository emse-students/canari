## P2 - a bureau holder who is not a content moderator sees no `live_chat` report of its lives

target: 1.10.1

_2026-12-09: planned `1.10.1`: `1.10.0` holds in-flight work only (was `1.9.2`, shipped)._

_2026-12-09: retargeted from `1.9.2` (shipped 2026-12-09)._

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Owner decisions 7 and 18 of 2026-11-15 ([moderation-authority](../moderation-authority.md), the lead's narrowing of decision 18 on 2026-12-02) are built (#4378, migration 194, `LivesService.speaksFor`; proven in `lives.integration.spec.ts` "co-holders"): the association's other `POST_AS_ASSO` holders end a live, remove a viewer and hide a chat line, and after the end a line is hidden only through the route.

**Left, the last `[LIVE]` cell of the grid:** the bureau's queue. A holder who is not a content moderator still sees no `live_chat` report of its lives (the moderation page's door is `isContentModerator`), so it hides a line after the end only through the route and has no queue to find the line in ([moderation-authority](../moderation-authority.md)).

**Readings owed (lead, bench phones and dev):** a co-holder ends a live and hides a line on a phone; a moderator hides a reported line after the end from the queue.
