### Added - the conversation list draws from the device before the secure session is up

After a sign-in the list and a stored thread now appear read-only as soon as the local store is open, instead of waiting for the whole session to come up; sending, starting a conversation and the community actions wait for the secure session as before. Design and the readings still owed: [local-ready-boot-design](docs/wiki/frontend/local-ready-boot-design.md).
