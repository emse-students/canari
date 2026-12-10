## The MiConnect profile reform - WP5 is next (decided 2026-09-29, re-read 2026-11-11)

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

**Owner, 2026-11-19:** WP5 is built in `1.9.0`, behind the lives and the security work, with an adversarial review ([decisions](../decisions/owner-decisions-of-2026-11-19.md)).

Thirty-two decisions and the eleven-package plan are on [profiles-and-access](../profiles-and-access.md),
the only copy. WP0, WPA, WP1, WP4 and WP6a-6b are in production (the spaces since `v1.2.0`).

**WP5, PARTLY BUILT (2026-12-07, pure code, [as built](../infrastructure/authentik.md#wp5-the-per-application-gates-written-disabled-2026-12-07)):**
the policies `profile-valid` and `cursus-icm`, the groups `acces-<app>` and Sky's, Canari's and Jeu BDE's bindings are in
the blueprint, DISABLED, and the handoff gate answers Sky's enabled shape; CI runs `libs/contracts/app-access.json` on both
sides. **Left, in order:** (1) the lead fills `acces-sky` from Sky's admin list, then enables Sky's two bindings
(production); (2) Sky deletes its ICM gate (callback and `hooks.server.ts`, `SKY_ADMIN_SUBS`); (3) the Cercle drops `promo`
and `formation` from `requiredClaims` (nullable columns, a rebuild migration); (4) WP7's grants table; (5) WP9. WP7-WP9 follow ([dependencies](../profiles-and-access.md)). **WP8 is unblocked (2026-11-23)**: the
Alumni SAML source is enabled, not promoted, and linked one real alumni identity onto a CAS account
([authentik](../infrastructure/authentik.md#the-alumni-saml-source-enabled-not-promoted-measured-2026-11-23)).
