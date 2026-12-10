### Fixed - the bottom bar is no longer covered by the page arriving in a swipe

The incoming page's transition layer was stacked above the bar for ~200 ms; the bar's layer now sits above it by an explicit z-index ([section navigation](docs/wiki/frontend/section-navigation.md#the-swipe-walks-the-bar-and-the-bar-stays-on-screen-2026-12-10-reading-owed)).
