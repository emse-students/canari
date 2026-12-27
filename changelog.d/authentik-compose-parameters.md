### Changed - MiConnect's compose file takes its project name and domain as parameters

`MICONNECT_PROJECT` and `AUTHENTIK_URL_DOMAIN` default to production's values, so the test stack no longer needs its own copy of the file; production is unchanged ([release deploy](docs/wiki/infrastructure/authentik-release-deploy.md)).
