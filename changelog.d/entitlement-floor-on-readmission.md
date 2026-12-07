### Fixed - a re-admitted device no longer calls its own exclusion window a loss

A `past-epoch-application` frame the server queued inside one of the device's own withheld windows no longer raises a reconciliation (a frame from a span it was entitled to still does), and the device states those windows on its state key so the peers that withhold them agree instead of being asked again on every connection ([the entitlement floor](docs/wiki/protocols/history-reconciliation.md#the-entitlement-floor---a-span-the-device-was-not-entitled-to-is-never-a-loss-2026-12-07)).
