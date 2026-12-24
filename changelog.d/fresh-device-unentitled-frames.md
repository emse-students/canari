### Fixed - a fresh device is no longer handed the history frames sealed before its own admission

A device re-registered after a revocation wipe (or any new device of a member, in a 1:1 or a community key group) read the
whole history stream of its person, called every frame sealed before it joined a loss and kept electing peers for ciphertext
nobody can give it, so it never settled (HEAL-REVOKE-5 on dev). The history routes now drop what was sealed at or before the
reader's own device admission ([history-reconciliation](docs/wiki/protocols/history-reconciliation.md#the-device-floor---a-frame-sealed-before-this-devices-admission-is-never-served-2026-12-24)).
