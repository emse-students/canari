### Fixed - the apt allowlist no longer sets Ubuntu itself aside

The runner's own Ubuntu source names a mirror list, not a host, so the first allowlist moved it and every Rust job failed; it is kept now, and a self-test runs the allowlist over the runner's real source formats ([cicd](docs/wiki/cicd.md#apt-on-a-hosted-runner-reads-ubuntus-archive-only)).
