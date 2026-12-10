### Fixed - a group call dialled right after adding a member now rings that member

The call invite was sealed at the epoch before the add while the add was still being built, so the new member never received it (8 of 16 rings on dev). A call now waits for this client's own invitation to end ([calls](docs/wiki/frontend/modules/calls.md#a-call-is-not-sealed-behind-its-own-membership-commit-2026-12-10)).
