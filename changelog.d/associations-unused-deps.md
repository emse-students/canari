### Fixed - AssociationsService no longer injects two dependencies it never used

Removed the unused product repository and user-tag service from its constructor (and every spec that built it positionally), clearing two `no-unused-private-class-members` lint warnings. See [durable-rules](docs/wiki/durable-rules.md).
