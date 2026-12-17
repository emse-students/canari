### Fixed - the message pull can no longer skip or repeat a message

The pull resumes after a row (`createdAt` at full resolution and id) instead of a millisecond date and an OFFSET, so no message is lost or served twice at any conversation size, whatever shares a timestamp or changes between two pages. Apps already installed keep working ([chat](docs/wiki/frontend/modules/chat.md#the-pull-cursor-is-a-keyset-2026-12-17)).
