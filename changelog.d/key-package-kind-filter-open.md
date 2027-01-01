### Changed - the server stops serving key packages of the old format

The delivery service now passes over one-time key packages that do not list the conversation kind, so each app republishes a current one at its next connection; nothing is deleted. A read-only count of old versus new served packages ships with it ([kind filter](docs/wiki/protocols/key-package-pool-kind-filter.md)).
