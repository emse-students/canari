### Fixed - a PIN reset no longer purges a device enrolled under the new PIN

The reset now clears the revocations and deletes every device row it purges inside the transaction that deletes the PIN verifier, so nothing written once it committed - a new device, or the asking device set up again under its own id - is deleted by it; only the Redis routes follow, under each group's seat lock ([auth](docs/wiki/frontend/modules/auth.md#the-attempt-fence-2026-12-02)).
