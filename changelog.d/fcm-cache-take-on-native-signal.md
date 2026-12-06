### Fixed - the push cache is taken when the native side writes it, not every five seconds

The phones' 5 s timer over `take_fcm_cache` is gone: Android and iOS tell the live page once a cache entry is on disk, and the page takes it then, at each return and at login ([mobile](docs/wiki/frontend/mobile.md#the-on-screen-take-of-the-push-cache-is-signalled-never-polled-190)).
