### Changed - four gates of the browser-wide MLS worker are closed (switch still off)

A worker never takes a page-only branch (the page-leaving watcher included), retires only after its writing members settled and its service is destroyed (a parked waiter cannot hold the drain), answers a refused state write by giving ownership up, keeps a refused hand-off hold per tab, and mints key packages in yielding, cancellable steps. No behaviour change for the tab model; what stays open is on [mls-shared-worker](docs/wiki/frontend/mls-shared-worker.md).
