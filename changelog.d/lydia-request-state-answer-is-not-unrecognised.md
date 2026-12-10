### Fixed - a cancelled Lydia checkout no longer logs an "unrecognised answer" warning

A `request/state` answer carrying a `state` is logged once as an outcome; only an unknown shape still warns, redacted ([Lydia API](docs/wiki/lydia-api.md)).
