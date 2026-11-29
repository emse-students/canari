### Fixed - the post-deploy wasm check names what it received when it cannot find the wasm

`v1.8.4-alpha.2` failed its dev deploy on one 10 s read of the landing page that left no trace behind the host proxy. The check still makes one attempt (30 s for the landing page) and now prints, per URL, the `server`, `cf-ray` and `cf-cache-status` headers, status, title or first bytes, or the error with its elapsed time, so the next stall names its hop ([backlog](docs/wiki/backlog.d/p2-dev-public-path-stalls-after-a-deploy.md)).
