### Changed - the MLS client is reached through an in-page host, with no behaviour change

`createMlsService` returns a host that forwards every `IMlsService` member to the page's client, enumerated in a table the compiler holds equal to the interface, so the browser-wide worker can later take its place without a caller changing ([mls-shared-worker](docs/wiki/frontend/mls-shared-worker.md#the-slices), slice 3, pull request 1).
