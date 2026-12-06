### Fixed - the cold start's seeding asks no second pull, and accuses a frame refused inside the hold

The row-seeding hold's release no longer re-fetches the `absent-conversation` work list on top of the whole-mailbox boot pull it issues; a refusal made inside the hold is logged at `error`, and every sign-out and a revoked device drop the leaving account's unacknowledged-frame work list ([the boot order](docs/wiki/frontend/modules/auth.md#and-since-2026-11-06-nothing-is-handled-before-the-conversation-rows-exist)).
