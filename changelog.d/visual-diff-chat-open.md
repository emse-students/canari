### Fixed - the visual diff no longer fails at random on `chat-open`

The demo never stated a server time, so a conversation opened while the boot restore still ran was cleared only in memory and the restore put its badge back; the demo session now states its time at sign-in ([visual diff](docs/wiki/frontend/demo-mode.md)).
