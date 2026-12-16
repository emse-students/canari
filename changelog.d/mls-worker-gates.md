### Changed - the browser-wide MLS worker's four gates are closed (switch still off)

A worker never takes a page-only branch, retires only after its running member settled and its service is destroyed, keeps a refused hand-off hold per tab, and mints key packages in yielding, cancellable steps. No behaviour change for the tab model: [mls-shared-worker](docs/wiki/frontend/mls-shared-worker.md).
