### Changed - the server can stop serving old-format key packages, behind a switch

`KEY_PACKAGE_KIND_FILTER` (a GitHub environment variable, off by default) replaces a compile-time constant; nothing changes until it is set to `1`, and no row is deleted either way ([kind filter](docs/wiki/protocols/key-package-pool-kind-filter.md)).
