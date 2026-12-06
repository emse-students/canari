### Security - the app's SQLite is 3.54.1 (RUSTSEC-2026-0459 lifted), through one sqlx 0.9

tauri-plugin-sql 2.7.0 moved to sqlx 0.9, so the app's own sqlx followed (one driver on the database files, not two) and the bundled SQLite went from 3.46 to 3.54.1, which fixes the crafted `-wal` advisory; its ignore and the now-dead `rsa` one are gone ([cicd](docs/wiki/cicd.md#the-rust-ignores-live-in-cargoaudittoml-and-retire-themselves-too-2026-10-24)).
