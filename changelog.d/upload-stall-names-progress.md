### Changed - an upload stall says how far the request got

A stalled upload part now logs `after N of M` bytes and the error carries `movedBytes`, so the next weak-link log
tells a dead link from a starved one; the 45 s bound is kept
([slow-and-weak-links](docs/wiki/backlog.d/slow-and-weak-links.md)).
