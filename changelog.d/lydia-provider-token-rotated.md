### Incident - Lydia rotated the platform's Provider token, production payments refused (2026-12-23)

Lydia replaced the Provider public token without notice; production payment requests answered "Provider inconnu" (code 104) until the new token was stored in the production secrets and the v1.12.2 production deploy job was re-run with the owner's approval (same images, a restart written here as the rules ask). The private token was unchanged; a platform-admin screen for these credentials is in another pull request. See [lydia-api](docs/wiki/lydia-api.md#1-the-four-credentials-and-what-each-is-for).

### Fixed - a blueprint that fails to apply now says why

`apply-blueprints.py` printed only "Blueprint validation failed" (two production deploys, 2026-12-23, passing 15 minutes later); it now prints one reason per entry and the leading hypothesis is written down ([authentik-blueprints](docs/wiki/infrastructure/authentik-blueprints.md)).
