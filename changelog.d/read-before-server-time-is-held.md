### Fixed - a conversation opened before the app has heard from the server no longer gets its badge back

On a first start with no network, reading a conversation cleared its badge on screen only, and the restore then put it back. The reading is now held until the first server time and marked then ([page](docs/wiki/frontend/modules/chat-read-state-held-read.md)).
