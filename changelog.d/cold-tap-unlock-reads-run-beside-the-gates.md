### Changed - a killed-app notification tap reads its unlock facts beside the two gates, not after them

On Android the cold start asked the unsettled-reset check, the call-answer check, the biometric flag, the keystore, the prompt cadence and the vault one after the other. The last four now start with the first two and are only consumed afterwards, so every `[UNLOCK_FACTS]` line says how early each answer was ready ([notification-to-conversation-latency](docs/wiki/frontend/notification-to-conversation-latency.md#the-unlock-reads-run-beside-the-gates-2026-12-26-reading-owed)).
