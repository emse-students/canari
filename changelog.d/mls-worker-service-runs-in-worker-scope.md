### Changed - the MLS client no longer reaches the page's stores, so it can run in the browser-wide worker (switch still off)

The toast, reachability and group-label effects the client asked of the page are now asked of a service environment, installed by the page (unchanged behaviour) and, later, by the worker. See [the worker, 4a](docs/wiki/frontend/mls-shared-worker-service-environment.md).
