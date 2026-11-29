### Fixed - a failed leave still hands the state to the background, and a new login never says "reconnecting" for the last session

A rejected delivery or outbox hand-off at the leave now still releases the MLS state to the background engines and stops the foreground heartbeat, and a sign-out or lost session clears a return the last session owed, so the next login no longer shows "reconnecting" over a working connection ([offline-and-weak-network](docs/wiki/frontend/offline-and-weak-network.md#the-pause-follows-the-screen-not-the-visibility-api-184-alpha1-2026-11-29)).
