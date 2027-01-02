### Fixed - a release now puts MiConnect's other services on the repository's pins

The gate's nginx followed the host's hand-copied compose file, so a pin moved in the repository never reached it ([release deploy](docs/wiki/infrastructure/authentik-release-deploy.md)).
