### Fixed - a reel take sent to a salon survives a kill right after the tap

The take's file and ledger entry are now written before the poster is read, the bubble drawn or the tone played; a kill 0.3 s after the tap used to lose it ([reels-in-chat](docs/wiki/frontend/modules/reels-in-chat.md#23-what-the-salon-package-rc-8-built-2026-12-24)).
