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
4. Groups, then activation with the Canari session end, then the merge mark for never-signed-in
   duplicates.
5. The UI in `/admin/people`, one tab, one navigation bar.

### Open design questions

1. **One write path or two?** Widen the editor's flow, or a second account and flow for the console.
   **Recommended: a second account**: the editor is reachable from member-initiated paths, the console
   is wider, and each blast radius is proven by its own token test.
2. **Which groups may an admin touch?** **Recommended: an allowlist derived from the blueprints** (the
   `acces-<app>` family and the groups they declare as operator-managed); never a superuser-ancestry
   group, never the console's own; creating a group binds it to nothing.
3. **Does deactivation end the person's Canari sessions?** **Recommended: yes, in the same request**,
   which makes the "end sessions" action deferred by the 2026-12-06 decision 5 a prerequisite;
   without it a deactivated person keeps Canari for up to 7 idle days.
4. **Links and merges: how far in 1.10.0?** **Recommended: the existing Alumni mark-and-merge only**,
   reachable for never-signed-in duplicates; a direct CAS or Alumni link is measured on the test
   instance first and ships only if it can carry the D51 name check; no merge of two arbitrary accounts.
