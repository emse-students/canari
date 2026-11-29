### Fixed - the post-deploy wasm check waits for the dev estate to answer and names what it received

`deployed-wasm-check.mjs` read the landing page once with a 10 s limit, minutes after the containers were recreated, and `v1.8.4-alpha.2` failed its dev deploy on that single timeout while the same check passed later. It now gives the landing page a bounded 120 s readiness window and, when it still fails, prints each attempt's status, content-type and first bytes (or the no-answer error) ([cicd](docs/wiki/cicd.md)).
