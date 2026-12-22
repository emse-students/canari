"""Proves the instance refuses impersonation after apply-blueprints.py ran (`exact_instance_settings`).

Run through `ak shell` by test-blueprints.sh, after the blueprints applied. Reads only; prints
`SYSTEM-SETTINGS-OK` when every assertion held. The decision it guards: under MiConnect an
administrator cannot open a session as another person (owner, 2026-10-23).
"""
from authentik.admin.utils import get_system_settings

assert get_system_settings().impersonation is False, "the system settings have impersonation disabled"
ak_marker("SYSTEM-SETTINGS-OK")
