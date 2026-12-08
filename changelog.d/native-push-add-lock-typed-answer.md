### Fixed - an unresolvable host is no longer logged as a held add-lock, and is not retried

The Android background Welcome answer now classifies the add-lock request's outcome at the throw (held, answered, unreachable): only a held lock is retried ([mobile](docs/wiki/frontend/mobile.md#an-unresolvable-host-is-not-a-held-lock-and-a-429-is-not-retried-191)).
