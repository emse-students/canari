### Fixed - a group the list showed as a 1:1 is a group again

A row an older build typed as a 1:1 from a push (an unnamed group, titled with its first sender) is re-typed from the server's `isGroup` at the next sync, and the boot merge no longer takes it for a duplicate 1:1 to delete ([chat](docs/wiki/frontend/modules/chat.md#a-group-held-as-a-11-is-re-typed-from-the-servers-isgroup-2026-12-03)).
