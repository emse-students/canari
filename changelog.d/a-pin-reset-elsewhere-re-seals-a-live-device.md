### Fixed - a PIN reset on another device no longer strands an unlocked web or desktop session's history

The unlocked device is told, asks for the new PIN, and re-seals its history under it; a locked one is told plainly that its history cannot be reopened, instead of being offered an old-PIN recovery that cannot work ([auth](docs/wiki/frontend/modules/auth.md#a-pin-reset-elsewhere-is-re-sealed-never-lost-owner-decision-2026-12-02)).
