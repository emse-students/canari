### Fixed - a reaction or a poll vote tapped with no network is kept and sent when it is back

It used to be rolled back and thrown away. It now joins the durable owed-writes base and survives a kill; a replay the server refuses is told. See [offline and weak network](docs/wiki/frontend/offline-and-weak-network.md#post-reactions-and-poll-votes-are-owed-2026-12-08).
