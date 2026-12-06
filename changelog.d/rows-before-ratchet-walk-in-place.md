### Fixed - an archive walk decrypting in place stores its rows before any checkpoint claims their advance

On Tauri and the web fallback, a checkpoint taken during a history catch-up could make durable a ratchet advance whose rows were still in memory. Each page is now marked owed, the walk's buffers - its replayed edits, deletions, reactions and read state included - are stored by every checkpoint first, and a write that fails is retried before any checkpoint lands ([chat](docs/wiki/frontend/modules/chat.md#rows-before-ratchet-the-walk-decrypting-in-place-2026-12-06)).
