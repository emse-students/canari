### Fixed - a removed device's refused commit replay is checked against the server's removal record

A commit replay refused as a non-member is typed (`NotAGroupMemberError`) and, only when the server's own removal record confirms it, retires the conversation (and clears its epoch gap) instead of climbing the gap ladder; a bare 403 is never read as an eviction. The leader-takeover-during-a-key-change, outbox and add-lock entries stay open with their findings, and the worker-port typing of the refusal is a new entry, see [backlog](docs/wiki/backlog.d/README.md).
