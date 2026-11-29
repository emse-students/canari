### Fixed - a page opened by a link no longer inherits the previous page's scroll

The app's pages scroll in one box kept across routes, which SvelteKit's window reset never touches; the layout now opens every non-Back page at its top before the page mounts (so a page's own mount-time scroll, like a `?comment=` deep link, still wins), keeps a hash anchor, and a Back with no saved place lands at the top too ([section-navigation](docs/wiki/frontend/section-navigation.md)).
