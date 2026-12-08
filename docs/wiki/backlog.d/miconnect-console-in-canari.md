## P2 - The MiConnect console in Canari: groups, people and activation, for people who never signed in

target: 1.10.0

Owner, 2026-12-08: everything MiConnect (authentik) holds must be manageable from Canari, **Canari
admins only**, **MiConnect stays the source of truth** (Canari is an audited console writing through
its API, no second copy). Scope: profile (names, promo, cursus, formation, campus, status), groups
(create, add or remove members, never-signed-in people included), account activation and
deactivation, CAS and Alumni links and merges. Decisions:
[owner-decisions-of-2026-12-08](../decisions/owner-decisions-of-2026-12-08.md). **The design, endpoint
by endpoint, is [miconnect-console](../miconnect-console.md)**; this entry is the work and the open
questions.

Trigger: an alumni account enrolled with a mistyped promo had to be fixed by hand on MiConnect and
Sky (2026-12-08); D9 and D10 of [profiles-and-access](../profiles-and-access.md) promised the
correction and only the Canari-row half exists.

### Build order

1. The console service account, its blueprint and its token (`MICONNECT_CONSOLE_TOKEN`), proven by a
   CI test that uses it; `MIGRATION.md` and `env-manifest.tsv` updated.
2. Reads for a person with no Canari row (listing by uuid), then the profile edit by uuid.
3. Audit table `miconnect_admin_actions`, erasure statements, register row C1.
4. The "end sessions" action first (prerequisite), then groups, then activation with the Canari session end, then the merge mark for never-signed-in
   duplicates.
5. The UI in `/admin/people`, one tab, one navigation bar.

### Open design questions

**Answered by the owner on 2026-12-08** (moved to [decisions](../decisions/owner-decisions-of-2026-12-08.md),
items 9-11): groups are ALL groups except those granting superuser (the policy refuses a superuser
ancestry and the console's own group); deactivation ends the person's Canari sessions in the same
request (the "end sessions" action is a prerequisite); links and merges are the existing Alumni
mark-and-merge only, opened to never-signed-in duplicates.

**STILL OPEN - 1. One write path or two?** Widen the editor's token and flow, or a separate console
account and token. The owner asked whether widening changes anything: yes, the blast radius of one
secret (a leaked or misused editor token would then reach account activation and group membership,
not only a profile). **Recommended: a separate account and token**, at the cost of one more
blueprint and secret. See [the design](../miconnect-console.md#the-token-and-where-it-lives).
