### Added - the wake counters are split by the device's app version band and notification state

`push_wake_daily` (chat-delivery migration 065) counts the `woken` sends and the `wake_fetch` answers per `major.minor` app version and notification state, aggregate only, so the unfetched rate of production's `wake` mode can be read per band and tell old or muted devices from the rest ([chat-delivery](docs/wiki/services/chat-delivery.md#push-delivery-records---daily-totals-and-the-last-delivery-per-device-2026-11-21)). Push behaviour is unchanged.
