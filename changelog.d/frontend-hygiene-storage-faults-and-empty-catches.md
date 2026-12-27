### Fixed - a refused browser storage write and some fifty empty catch blocks now leave a line

A full or blocked `localStorage` (the tab-leader claim and heartbeat, the reconcile records, the cached server version, the media touch dedup, ...) was swallowed in silence; it is now classified at the throw (`BrowserStorageError`: quota, unavailable, other) and logged once per cause, a full origin as a warning and an absent storage at debug. A second ratchet holds every remaining empty `catch { }` to its triaged count ([backlog entry](docs/wiki/backlog.d/browser-storage-and-frontend-hygiene.md)).
