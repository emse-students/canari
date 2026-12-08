### Fixed - an unnamed group restored from an older build is no longer titled by one member's name

Before 1.9.0-alpha.7 a Welcome stored the inviter's id or full name on the group row; a phone that restored such a row kept drawing it (one member's full name instead of "Alice, Bob" for a group of two others). An UNDATED stored name that is a member's is now ignored and the title is drawn from the tree, as on the web. The six `[DISCOVERY] ... awaiting a manual deletion` lines are one. See [chat](docs/wiki/frontend/modules/chat.md#a-stale-member-name-stored-by-an-older-build-2026-12-08).
