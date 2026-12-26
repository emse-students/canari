### Fixed - a key package a Welcome consumed no longer comes back from the saved state

openmls deletes the one-time private bundle a Welcome was addressed to while staging it, but a Welcome refused afterwards (a parallel one for a group already held) left the saved snapshot untouched, so a reload put the dead bundle back for 84 days. The load line now also states the key package count ([key-package-pool](docs/wiki/protocols/key-package-pool.md#a-consumed-bundle-reaches-the-saved-state-and-the-pile-is-now-a-number-2026-12-26)).
