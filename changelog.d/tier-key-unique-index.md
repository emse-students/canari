### Changed - the schema now keeps a membership tier key unique per association

Two partial unique indexes (held migration `271`) close the race between two older-client creates of the same tier key, answered as the existing `TIER_VARIANT_EXISTS` / `TIER_BASE_EXISTS` refusals; both estates held 0 duplicates ([cotisations-tiers](docs/wiki/cotisations-tiers.md)).
