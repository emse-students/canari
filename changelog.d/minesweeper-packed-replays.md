### Changed - the stored move logs of ranked wins are packed

The replay of a ranked win is stored in the packed form the submit now uses, and migration 204 packs every log already
in the database (the jsonb log stays until a later migration drops it). See
[the stored log](docs/wiki/frontend/modules/minesweeper.md).
