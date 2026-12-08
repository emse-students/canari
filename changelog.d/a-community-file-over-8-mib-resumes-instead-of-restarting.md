### Changed - a big file sent in a community resumes after a cut or a restart

A community attachment over 8 MiB went up again from byte 0 after every cut, stall or kill. It now uses a resumable session recorded in its unsent entry, so only the parts the server lacks are sent, the bar never goes back, and a cancel releases the session ([the rule](docs/wiki/frontend/offline-and-weak-network.md#a-salon-attachment-over-one-request-body-resumes-2026-12-07)).
