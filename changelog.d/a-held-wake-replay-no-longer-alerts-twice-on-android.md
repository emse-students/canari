### Fixed - Android: a held wake's replay no longer alerts again after its "could not be loaded" notice alerted

The replay of a wake the network refused drew the real banner without asking which notices had already alerted for its queue row, so one message rang twice. The replay now hands its row to the draw, which posts silently and forgets the row, see [mobile](docs/wiki/frontend/mobile.md). The iOS half stays open in its backlog entry.
