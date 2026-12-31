### Fixed - the admin usage page shows a range for every people count, not a false exact figure

The 30-day active figure (a HyperLogLog union, about 1% error, deleted accounts included) could read higher than the exact account total. Every HyperLogLog figure now shows a range of about two standard errors with a muted explanation ([usage-dashboard](docs/wiki/usage-dashboard.md)).
