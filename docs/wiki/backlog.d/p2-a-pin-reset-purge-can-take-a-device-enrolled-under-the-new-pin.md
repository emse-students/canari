## P2 - a PIN reset's purge can take a device enrolled under the NEW PIN (2026-12-02)

target: 1.9.2

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

`resetPin` (`security.controller.ts`) deletes the verifier first (its commit point), then reads the
account's devices from `key_package` and purges each footprint. Nothing orders the device read
against a registration: once the verifier is gone, another device can choose the new PIN and publish
its key package BEFORE the read, and the purge then takes that new device too - a device enrolled
under the PIN chosen after the reset, purged by the reset that preceded it. Found in the review of
#4373 (the attempt fence); pre-existing, not introduced by it.

The fix belongs at the read: purge only the devices that existed at the commit point. One shape: read
the device ids INSIDE the verifier-delete transaction (or record them with the attempt) and purge
exactly that list afterwards, so a key package published after the commit is never in it. Owed: that
change and an integration case (a key package inserted between the delete and the purge survives),
in `pin-reset-attempt.integration.spec.ts`.
