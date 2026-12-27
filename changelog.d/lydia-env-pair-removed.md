### Removed - the Lydia Provider pair is read from the database only

The `LYDIA_PROVIDER_TOKEN` and `LYDIA_PROVIDER_PRIVATE_TOKEN` environment lines (and their one-shot seed into the vault) are gone: Admin > Plateforme is the only place the pair is pasted, and a vault with no public token logs one ERROR at boot. Every `business/addcashier` call now logs its Lydia answer code, to measure a check of the private token ([decision](docs/wiki/decisions/2026-12-23/lydia-credentials-in-platform-admin.md), [entry](docs/wiki/backlog.d/lydia-credentials-follow-up.md)).
