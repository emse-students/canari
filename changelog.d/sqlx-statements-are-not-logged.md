### Fixed - the phone no longer logs every SQL statement (about 112 lines per cold start)

sqlx 0.9 logged each statement at debug; the app's own pools turn it off and the log plugin caps the SQL plugin's pool at warn, so only a slow statement shows ([mobile](docs/wiki/frontend/mobile.md#sqlx-does-not-log-its-statements-190-alpha5-2026-12-06)).
