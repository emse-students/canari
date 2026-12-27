### Fixed - `make test-ci-scripts` no longer hangs on a machine whose Docker engine cannot start a container

`local-migrations.test.sh` waited forever on `docker run` when Docker Desktop answered `docker info` but could not start a container. Outside CI it now probes the exact operation it needs and prints one `SKIP` line naming what is missing; CI still runs it in full ([development](docs/wiki/development.md)).
