### Changed - the browser-wide MLS worker can host the MLS service, still switched off

The shared worker now serves the `mls` op through the real `WebMlsService` with its three page workers run inline, and a port-backed host fails closed on a rejected hand-off hold. Nothing builds it yet: no behaviour change. See [mls-shared-worker](docs/wiki/frontend/mls-shared-worker.md).
