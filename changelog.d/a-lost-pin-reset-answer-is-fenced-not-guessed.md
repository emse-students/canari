### Fixed - a "forgot PIN" reset whose answer was lost can no longer land after it was put back

Each reset is now an attempt the server applies once, only against the PIN it was asked for, and a settle fences it before reading the salt: a late request is refused, and a salt changed by another device's reset is said as such ([auth](docs/wiki/frontend/modules/auth.md#the-attempt-fence-2026-12-02)).
