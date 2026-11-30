### Fixed - MiConnect's in-app-browser gate logged `/interstitial.html` as the route of every page it served

The log's route was mapped from `$uri`, which the internal redirect to the interstitial rewrites; it now comes from `$request_uri` (first segment, no query) ([leaving-in-app-browsers](docs/wiki/frontend/leaving-in-app-browsers.md#miconnect---the-gate-service)).
