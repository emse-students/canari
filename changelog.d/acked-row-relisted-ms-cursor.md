### Fixed - a row the phone had already acknowledged is no longer listed again by the pull

The pull cursor carries milliseconds while the queue's `createdAt` holds microseconds, so the last row of each capped page came back at the head of the next ([wiki](docs/wiki/frontend/modules/chat.md#the-pull-cursor-is-milliseconds-the-column-is-microseconds-2026-12-14)).
