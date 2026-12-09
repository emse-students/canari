### Fixed - the section swipe walks exactly the bottom bar (Mail included) and the bar no longer disappears during the slide

The swipe read the four ungated places, so it jumped from Chats to the Dashboard past the Mail tab; it now walks the camera plus `mobileNavPlaces(gates)`, the bar's own list. The bar's old view-transition capture was hidden, so the bar vanished while the destination loaded ([section-navigation](docs/wiki/frontend/section-navigation.md#the-swipe-walks-the-bar-and-the-bar-stays-on-screen-2026-12-10-reading-owed)).
