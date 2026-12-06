### Fixed - a PIN reset no longer purges a device enrolled under the new PIN

The reset now reads the devices to purge inside the transaction that deletes the PIN verifier, so a device that chose the new PIN and published its key package before the purge is never in the list ([auth](docs/wiki/frontend/modules/auth.md#the-attempt-fence-2026-12-02)).
