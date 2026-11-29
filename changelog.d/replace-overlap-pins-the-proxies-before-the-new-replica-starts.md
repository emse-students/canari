### Fixed - a release no longer lets the proxies choose the new replica before it listens

Docker's DNS names a container the moment it starts, so the resting list (the service's DNS name) could send a request to the new replica while it still booted: a refused connect, healed only by nginx's retry (seen as a second error line in the deploy-rolling self-test, main CI run 46232910456). `replace_overlap` now pins the proxies to the running replica by name before starting the new one; the self-test asserts zero refused connects on any replica. See [cicd](docs/wiki/cicd.md).
