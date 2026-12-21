### Fixed - the dev deploy of 1.12.1-alpha.7 could not finish: the nginx image carried a file capability

The non-root nginx of #5100 got port 80 through `setcap`, which made every worker hold a capability the rolling pairing read (a bare uid) is refused by the kernel, so it read `?` for ever. The image now carries none and the compose files lower the container's unprivileged port floor instead; the rolling fixture runs a non-root nginx so the test meets it ([backlog](docs/wiki/backlog.d/infrastructure-images-pins-and-dated-drift.md)).
