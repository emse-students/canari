### Changed - the server no longer reads a reaction's emoji, and sealed sizes are rounded

A private conversation's reaction now rings its author through its own sealed frame (a clear `notifyUserId` names whom to wake, the emoji stays inside), `notify-reaction` ignores the emoji old builds still send, and MLS frames and Graine messages are padded to 256-byte buckets. The "what the server sees" page and the register row C3 are corrected ([decision](docs/wiki/decisions/2026-12-30/owner-server-sees-less.md), [padding](docs/wiki/protocols/message-size-padding.md)).
