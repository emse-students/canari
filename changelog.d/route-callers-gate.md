### Added - a CI gate: every route the backend serves has a caller in the app, or a declared reason

`route-callers.test.mjs` enumerates the 850 routes of the four NestJS services and the two Axum ones and
fails on any with no caller and no exception, or on a stale exception; three orphans to decide are listed
and dated ([route-callers](docs/wiki/route-callers.md)).
