### Fixed - a conversation opened from a share now comes back after a post opened from it

A conversation opened by a share (or any landing that selects it the moment the route is reached) pushed its thread overlay BEFORE the router's arrival was read, so the arrival had no entry key and the open conversation was not carried: Back landed on an empty chat. An overlay's history state now carries the router entry it sits above ([section navigation](docs/wiki/frontend/section-navigation.md#a-back-names-and-reopens-the-place-it-returns-to-2026-12-03)).
