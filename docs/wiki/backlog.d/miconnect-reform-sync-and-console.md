## P2 - MiConnect: profile reform, sync in every service and the console

target: 1.11.3

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

### The MiConnect profile reform - WP5 is next (decided 2026-09-29, re-read 2026-11-11)

Thirty-two decisions and the eleven-package plan are on [profiles-and-access](../profiles-and-access.md), the only
copy. WP0, WPA, WP1, WP4 and WP6a-6b are in production. Owner, 2026-11-19: WP5 is built behind the lives and the
security work, with an adversarial review ([decisions](../decisions/owner-decisions-of-2026-11-19.md)).

**WP5 is partly built** ([as built](../infrastructure/authentik.md#wp5-the-per-application-gates-written-disabled-2026-12-07)):
the policies `profile-valid` and `cursus-icm`, the groups `acces-<app>` and Sky's, Canari's and Jeu BDE's bindings
are in the blueprint, DISABLED; CI runs `libs/contracts/app-access.json` on both sides. **Left, in order:**
(1) the lead fills `acces-sky` from Sky's admin list, then enables Sky's two bindings (production); (2) Sky deletes
its ICM gate (callback and `hooks.server.ts`, `SKY_ADMIN_SUBS`); (3) the Cercle drops `promo` and `formation` from
`requiredClaims` (nullable columns, a rebuild migration); (4) WP7's grants table; (5) WP9. WP8 is unblocked (the
Alumni SAML source is enabled, not promoted,
[authentik](../infrastructure/authentik.md#the-alumni-saml-source-enabled-not-promoted-measured-2026-11-23)).

### The MiConnect sync in every service

Canari refreshes every field MiConnect holds every 24 h from MiConnect itself (#4605,
[profiles-and-access](../profiles-and-access.md#the-miconnect-profile-sync-every-24-h-from-boot-owner-2026-12-08)):
MiConnect is the single truth and wins on any difference. **Left:** Sky, MiGallery, Portail-etu and Le Cercle each
keep their own copy and refresh it only at a sign-in, so an account that does not sign in drifts. Do the same in
each (its own repo, its own pull request): a job at boot then every 24 h reading the account from MiConnect with a
read-only account, overwriting the local copy when it differs, never inventing a "left the school" signal, logging
counts only (scanned, changed per field, unchanged, not found, errors; never an address or a name). Delete this
entry when the last of the four ships.

### P2 - The MiConnect console in Canari: groups, people and activation, for people who never signed in

Owner, 2026-12-08: everything MiConnect (authentik) holds must be manageable from Canari, **Canari admins only**,
**MiConnect stays the source of truth** (an audited console writing through its API, no second copy). Scope:
profile (names, promo, cursus, formation, campus, status), groups (create, add or remove members,
never-signed-in people included), account activation and deactivation, CAS and Alumni links and merges.
Decisions: [owner-decisions-of-2026-12-08](../decisions/owner-decisions-of-2026-12-08.md) (groups are all but
superuser-granting ones; deactivation ends the person's Canari sessions in the same request; links and merges are
the existing Alumni mark-and-merge, opened to never-signed-in duplicates) and
[of 2026-12-09](../decisions/owner-decisions-of-2026-12-09.md) (ONE widened editor token, no second account). The
endpoint-by-endpoint design is [miconnect-console](../miconnect-console.md). Trigger: an alumni account enrolled
with a mistyped promo had to be fixed by hand on MiConnect and Sky; D9 and D10 of
[profiles-and-access](../profiles-and-access.md) promised the correction and only the Canari-row half exists.

#### Build order

1. Widen the editor's flow policy and role (`is_active`, group membership, `view_group`), still refusing
   superuser-ancestry groups and the console's own group, proven by a CI test that uses the token.
2. Reads for a person with no Canari row (listing by uuid), then the profile edit by uuid.
3. Audit table `miconnect_admin_actions` (not yet in `apps/`), erasure statements, register row C1.
4. The "end sessions" action first (prerequisite), then groups, then activation with the Canari session end, then
   the merge mark for never-signed-in duplicates.
5. The UI in `/admin/people`, one tab, one navigation bar.

#### Open design questions

All answered by the owner (2026-12-08 and 2026-12-09, linked above); none left.
