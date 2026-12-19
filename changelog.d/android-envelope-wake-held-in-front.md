### Fixed - an Android push whose fetch failed while the app was in front is no longer lost

With the network cut and the app open, a content-free wake for a comment or a salon text was refused by the hold and never replayed. It is now held and replayed when the app leaves the front
(at most one banner, dropped if the app already shows it) ([reading](docs/wiki/device-readings-wp-w4-2026-12-19.md)).
