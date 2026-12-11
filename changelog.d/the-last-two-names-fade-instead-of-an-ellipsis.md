### Fixed - the revealed author line and the iOS conversation header title fade instead of ending in an ellipsis

Both now follow the one-line fade rule: `text-fade` on the web link, a clipped native title with a trailing gradient mask on iOS, driven by layout and no timer; the native half is not yet read on a device ([design-reference](docs/wiki/frontend/design-reference.md#30-one-line-text-fades-it-is-never-cut-with-an-ellipsis)).
