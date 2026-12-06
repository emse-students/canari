### Added - the browser-wide MLS worker survives a death before its welcome, and proves its build is compiled in

The gate of slice 3, still compiled out: a tab attaches again on its own events (back to visible,
back online, a page restored from the back-forward cache), never on a timer, so a worker killed
before it could answer is replaced; and the build checks that every emitted worker carries its own
build name ([mls-shared-worker](docs/wiki/frontend/mls-shared-worker.md#a-dead-worker-is-proved-dead-a-wedged-one-is-shown-not-guessed)).
