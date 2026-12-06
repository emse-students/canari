### Added - the shell of the browser-wide MLS worker, compiled out

The first slice of the `SharedWorker` that will hold the MLS state for every tab of a browser: the
state owner lock taken before anything loads, a lock whose release proves the worker's death, and a
versioned snapshot tabs draw from. Behind `SHARED_WORKER_MLS_COMPILED`, off; the boot only logs which
engine would take it ([mls-shared-worker](docs/wiki/frontend/mls-shared-worker.md)).
