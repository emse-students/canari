### Fixed - a salon message that arrives while its seed is still being applied is drawn at once, not refused until a refetch

The live path now waits for the community key group's drain before calling a seed missing, like a page
already did, so no false "unreadable" verdict, repair or badge is taken
([channel-encryption](docs/wiki/protocols/channel-encryption.md#45-a-missing-seed-is-requested-and-said-out-loud)).
