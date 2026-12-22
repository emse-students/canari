### Changed - the cross-client rig knows a web seat's startup decisions

ADM-11 and ADM-12 passed on dev but read PASS-DIRTY on the member's startup debug lines: the place-seen baselines, the live-list and sibling-call signals, the sibling-in-a-call check, and an unread census that named its badged rooms. Each is an expected decision log, so the rig's classifier now lists them as known at debug level only; the same tags failing at warn stay dirt ([methodology](docs/wiki/testing-methodology.md)).
