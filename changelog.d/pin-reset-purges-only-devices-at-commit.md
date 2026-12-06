### Fixed - a PIN reset no longer purges a device enrolled under the new PIN

The reset now clears the revocations and deletes every device row it purges inside the transaction that deletes the PIN verifier, so nothing written once it committed - a new device, or the asking device set up again under its own id - is deleted by it; only the Redis routes follow, found off Redis so a failed drop can be retried, and a device-metadata update can no longer write back a device a reset purged ([auth](docs/wiki/frontend/modules/auth.md#the-attempt-fence-2026-12-02)).
