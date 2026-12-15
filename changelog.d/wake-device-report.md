### Added - Android reports why a wake was not fetched

The Android wake handler now counts the visible wakes it received, those it skipped with the app in front, those held for lack of a network and those recovered, and reports the counts (no ids) on its next wake fetch; the server records them under `wake_device`, so G6's `unfetched` has causes ([chat-delivery](docs/wiki/services/chat-delivery.md#push-delivery-records---daily-totals-and-the-last-delivery-per-device-2026-11-21)).
