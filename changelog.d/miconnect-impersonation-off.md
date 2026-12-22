### Security - MiConnect impersonation is disabled by blueprint

The instance system settings carry `impersonation: false` (`apply-blueprints.py`, `exact_instance_settings`), read back by `test-system-settings.py` in the blueprint gate, so, once the 1.12.2 stable applies it, an administrator can no longer open a session as another person ([blueprints](docs/wiki/infrastructure/authentik-blueprints.md)).
