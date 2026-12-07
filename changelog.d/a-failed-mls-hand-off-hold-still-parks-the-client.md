### Fixed - a leave whose MLS hand-off hold fails no longer leaves the page advancing the ratchet

A failed `holdForHandOff` used to release nothing and only postpone the background race by the native guard's 30 s. The hold now finishes from facts that cannot fail (mutex, hold, gate, sends), and a failed leaving delivery no longer skips it ([the rule](docs/wiki/frontend/offline-and-weak-network.md#the-pause-follows-the-screen-not-the-visibility-api-184-alpha1-2026-11-29)).
