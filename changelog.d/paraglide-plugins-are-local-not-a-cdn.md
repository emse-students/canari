### Fixed - the frontend build no longer downloads the inlang plugins from a CDN

A failed jsdelivr fetch compiled the messages incomplete and broke the iOS build of `v1.10.1-alpha.7` with a misleading `MISSING_EXPORT`. The two plugins are now pinned devDependencies read from `node_modules`, and the compile fails at once if any message of `fr.json` was not emitted ([i18n](docs/wiki/frontend/architecture.md#the-inlang-plugins-are-local-pinned-dependencies-never-a-cdn-2026-12-12)).
