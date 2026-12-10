### Fixed - a group call dialled by the client that is adding a member no longer seals its invite behind that add

A call set up while this client was still building its invitation sealed its invite at the epoch before the add, where the new member is not a member. It now waits for the invitation's end. This is NOT the reproduced peer case (a peer dialling across someone else's add, 8 of 16 on dev), which is its own entry ([calls](docs/wiki/frontend/modules/calls.md#a-call-is-not-sealed-behind-its-own-membership-commit-2026-12-10)).
