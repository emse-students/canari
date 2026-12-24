### Changed - a reload no longer re-downloads each community's key-group reference and member list when they have not changed

Those reads now answer `private, no-cache`: the browser asks with the ETag and an unchanged answer is a 304 with no body, a changed one is read in full ([backlog](docs/wiki/backlog.d/boot-render-and-load-performance.md)).
