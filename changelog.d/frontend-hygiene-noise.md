### Fixed - two console lines of the web readings explained, and a flaky paging test made deterministic

A revocation check on an already ended session no longer warns "not answered": nothing was asked, the auth layer signs out, and it says so once at info. A pull asked of a destroyed MLS client now names its asker in the line. The `loadOlder` test closed its store under a background settle read ([entry](docs/wiki/backlog.d/browser-storage-and-frontend-hygiene.md)).
