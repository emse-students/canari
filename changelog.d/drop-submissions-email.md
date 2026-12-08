### Changed - the unused `submissions.email` column is no longer mapped, written or read

Measured empty on every production row (0 of 1566), the code naming it is removed; the column itself is dropped later by its own migration, once this is in production. See [register C8](docs/wiki/compliance/register-of-processing.md).
