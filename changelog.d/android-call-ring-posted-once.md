### Fixed - an incoming call on Android rings again

On a caller whose photo the phone already had, the call notification was posted twice in 20 ms and
Android stopped the ring after under a second: the call screen came, the phone stayed silent. The
ring is now posted once, with the photo if it is already cached
([calls](docs/wiki/frontend/modules/calls.md#the-native-ring-ships-in-152-owner-2026-10-30)).
