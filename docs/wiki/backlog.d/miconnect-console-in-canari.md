## P2 - The MiConnect console in Canari: groups, people and activation, for people who never signed in

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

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

1. Widen the editor's flow policy and role (`is_active`, group membership, `view_group`), still
   refusing superuser-ancestry groups and the console's own group, proven by a CI test that uses the
   token (owner, 2026-12-09: ONE token, no second service account).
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

**ANSWERED, 2026-12-09 - 1. One write path or two?** The owner chose to WIDEN the editor's token and
flow (against the recommendation of a separate account), accepting the larger blast radius of one
secret; the widened flow policy must still refuse superuser-ancestry groups and the console's own
group, and the token test proves it ([decisions](../decisions/owner-decisions-of-2026-12-09.md),
[the design](../miconnect-console.md#the-token-and-where-it-lives)).
