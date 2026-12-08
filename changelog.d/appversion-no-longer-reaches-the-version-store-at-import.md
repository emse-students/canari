### Fixed - the cached server info is read after the version module exists

A reload with a cached `/api/version` answer evaluated the version store before the module holding its mode lists, so the cache silently failed to hydrate; the import cycle is cut and an unreadable cache is now logged. [mail-client](docs/wiki/mail-client.md)
