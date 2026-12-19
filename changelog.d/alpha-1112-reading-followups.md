### Fixed - the guest form's "file still uploading" message clears itself, and a backgrounded app no longer lists the communities into a parked network

On a public form the "un fichier est encore en cours d'envoi" line now disappears as soon as no upload is in flight. A community listing asked by a live event while the app is off screen is held and run once at the return, instead of timing out for 20 s with a warning ([offline-and-weak-network](docs/wiki/frontend/offline-and-weak-network.md)).
