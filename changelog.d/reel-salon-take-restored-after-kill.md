### Fixed - a reel take sent to a salon survives a kill in the seconds after the tap

The take's ledger entry is now also committed with its file in one strict IndexedDB transaction and put back at the next start; `localStorage` alone lost it to a kill inside its commit delay ([reels-in-chat](docs/wiki/frontend/modules/reels-in-chat.md#23-what-the-salon-package-rc-8-built-2026-12-24)).
