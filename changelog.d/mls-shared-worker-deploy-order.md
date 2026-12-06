### Added - the browser-wide MLS worker hands over to the build the server serves, one worker per account

Slice 2, still compiled out: across a deploy or a rollback, ownership moves to the worker of the
build `/_app/version.json` names, a stale build never even queues for it, and each account gets its
own worker so a tab is never served another account's state ([mls-shared-worker](docs/wiki/frontend/mls-shared-worker.md#one-owner-proved-by-a-lock)).
