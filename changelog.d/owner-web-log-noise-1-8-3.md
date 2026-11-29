### Fixed - the owner's web log of 1.8.3: eight noisy or misclassified lines put right

A follower tab no longer attempts a checkpoint it would be refused; a page's own reload is no longer
reported as the server being unreachable ([offline](docs/wiki/frontend/offline-and-weak-network.md#a-request-the-page-cancelled-by-leaving-is-not-a-transport-failure-2026-11-28));
the inbound-queue STUCK alarm counts on-screen time only; a history reconciliation waiting for a peer
waits on its own group's members ([history-reconciliation](docs/wiki/protocols/history-reconciliation.md));
"Mes notes" no longer asks for its group id as a user, and warns about its title only when the own
profile answers with no name; the media cap says its state once per change
([media-service](docs/wiki/services/media-service.md#why-a-device-stays-over-its-cap-and-what-the-log-says-about-it-2026-11-28));
the restore says how long the history replay took.
