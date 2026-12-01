### Fixed - Android: a message whose push could not be read is no longer announced a second time when the app opens

The generic "nouveau message" notice is now remembered by the server's instant of its message, so the app's own post of that message the next morning replaces it silently, or posts nothing if it was dismissed ([mobile](docs/wiki/frontend/mobile.md#what-the-shade-cannot-remember)).
