### Fixed - an Alumni duplicate's owed top-ups are closed, not left live, when the account they move to is being erased

The move and the target's own erasure now take one lock in social's transaction, and the move reads the erasure itself, so every ordering ends closed or live-correct ([account-erasure](docs/wiki/account-erasure.md)).
