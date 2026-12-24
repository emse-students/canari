### Added - the key store of a referent's PC (not reachable yet)

The device secret of a referent's PC is wrapped under a passkey with PRF and opened with one assertion at every entry, then
zeroed when the route is left, the page is hidden or the tab goes to the background. A browser without PRF gets one sentence
and no weaker fallback. Nothing opens the web yet: the gesture is slice 4
([the key store](docs/wiki/protocols/vss-referent-pc-slices.md#slice-2-built-2026-12-24-the-pc-key-store)).
