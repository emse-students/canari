### Changed - the mail relay's request-time name resolution is now asserted

A test holds that nginx and the gateway resolve their upstream names at request time, and the open DNS entry is retargeted to `1.12.5` with the one production reading left ([report](docs/wiki/mail-client-transport.md#the-upstream-name-fails-to-resolve-for-minutes-after-a-deploy-2026-12-24-open)).
