### Fixed - the stored external-join base never runs ahead of the group

A base refresh whose epoch is above the group's is refused with a typed answer instead of being stored, and a commit whose own base could not be stored is now said at ERROR rather than ignored ([mls-protocol](docs/wiki/protocols/mls-protocol.md#the-base-travels-inside-every-commit-submission-comm-22)).
