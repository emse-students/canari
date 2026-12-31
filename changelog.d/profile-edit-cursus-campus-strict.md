### Fixed - the admin profile edit no longer answers 400 when a cursus entry carries its campus

The 1.12.4 strict body declared only `formation` and `promo`, so a correction request answered from the admin hub was refused. `campus` is declared (bounded) and every other nested strict body was compared with what the client sends: they match ([durable-rules](docs/wiki/durable-rules.md)).
