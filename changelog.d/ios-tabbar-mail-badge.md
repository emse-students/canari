### Fixed - the iPhone no longer logs `unknown tab id: mail` at every start

The native tab bar sent the Mail tab's unread dot before the plugin held that tab (the Mail gate opens while the bar is still being reconfigured); the dot is now sent only for tabs the plugin has been configured with ([mobile](docs/wiki/frontend/mobile.md)).
