### Fixed - a route chunk that failed on a transient network error is retried once instead of showing the 500 page

A failed route import on the build still served is classified at the throw, probed, and retried once from `sessionStorage` state; a real 404 is never retried ([wiki](docs/wiki/frontend/architecture.md#the-same-build-and-the-chunk-still-fails-a-transport-failure-retried-once-2026-12-15)).
