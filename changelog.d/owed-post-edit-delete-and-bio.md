### Fixed - a post edit, a post delete and a bio saved without a network are kept and sent when it comes back

They were told "could not save" and lost on a kill; they now ride the durable owed-writes queue like a reaction (a delete is idempotent, an edit is refused by the server if the post changed meanwhile, a refusal keeps your text). Events, associations and the avatar are still to do ([posts](docs/wiki/frontend/modules/posts.md#a-post-edit-and-a-post-delete-are-owed-writes-1126), [offline](docs/wiki/offline.md)).

Also in this change: the push telling a message's author about a reaction is kept when the link is down, a withdrawn unsent message takes its queued edits with it, the push registration of an offline start is retried at the reconnect, and a stale "no network" from the browser no longer holds the session ([offline](docs/wiki/offline.md), [cold start](docs/wiki/frontend/offline-and-weak-network.md#15-an-offline-cold-start-sends-nothing-it-knows-will-fail-2026-10-15)).
