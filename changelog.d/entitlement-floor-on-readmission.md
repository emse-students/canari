### Fixed - a re-admitted device no longer calls its own exclusion window a loss

A device whose entitlement starts (re-added after a removal, or fresh after a revocation wipe) now writes the server instant of its admission per group, so frames queued before it are not reconciled for, and states the spans it was not entitled to on its state key, so the peers that withhold them agree instead of being asked again on every connection ([the entitlement floor](docs/wiki/protocols/history-reconciliation.md#the-entitlement-floor---a-span-the-device-was-not-entitled-to-is-never-a-loss-2026-12-07)).
