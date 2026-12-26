### Changed - the design that makes a conversation's identity come from signed MLS state alone is written down

A two-person group flagged as a DM by the server cannot be told apart from a real DM by its tree; the fix is a signed group-context marker that old clients cannot join, so it is written as a two-phase design waiting on the lead's version floor, together with the pre-join tree check owed to the further-device self-join ([entry](docs/wiki/backlog.d/dm-marker-signed-in-the-group-context.md)). Nothing changes for users yet.
