# The MiConnect console in Canari - the design for 1.10.0 (owner, 2026-12-08)

**Status: DESIGN, nothing built.** Owner, 2026-12-08 (French): *"Il faut que tout ce qui est dans
MiConnect soit gerable via Canari, groupes, edition d'user etc. Meme s'ils ne se sont jamais connectes
sur Canari."* The decisions are in [the record](decisions/owner-decisions-of-2026-12-08.md); the work
item is [its entry](backlog.d/miconnect-console-in-canari.md). The trigger: an alumni account enrolled
with a mistyped promo had to be fixed by hand on MiConnect and Sky, and no correction exists
for a person with no Canari row ([profiles-and-access](profiles-and-access.md): WP4 corrects people who
have a row) - D9 and D10 promised the correction, and only half of it exists.

**Charter** ([principes](../principes.md)): 1 (your messages are yours) - the console reads and writes
IDENTITY, never conversation data, and the no-admin-bypass rule of
[durable-rules](durable-rules.md) stands; 2 (the essential is never lost) - a merge or a deactivation
names what it touches before it runs and nothing is deleted by the console that D48 did not already
decide; 4 (independent) - MiConnect stays the one place that knows who people are, Canari does not
become a second directory; 7 (simple) - one console, one audit, no copy.

## What already exists (read before building)

| Piece | Where | What it does today |
| --- | --- | --- |
| The editor account | `infrastructure/authentik/blueprints/80-profile-editor.yaml`, token `MICONNECT_EDITOR_TOKEN` | Reads users and source connections; WRITES only through the flow `miconnect-profile-write`, whose policy allows `name`, `attributes.profile` and the seven merge-mark keys (`MARK`, 80-profile-editor.yaml), non-superuser targets (since 1.8.1) |
| The client | `apps/core-service/src/users/miconnect-editor.client.ts` | `assertAvailable` (production only, `isDevEstate`), a paginated user listing (uuid, uid, username, email, `is_active`, `last_login`), `writeUser` |
| The audited edit | `PUT /users/:id/profile`, `ProfileEditService`, table `profile_changes` | Validates, reads authentik, writes authentik, then Canari's row and the audit row in one transaction |
| The profile sync | `MiconnectProfileSyncService` (`[MICONNECT_SYNC]`), every 24 h | Re-reads MiConnect into every linked Canari row, never erases a campus or cursus MiConnect lost |
| The Alumni merge | `AlumniMergeService`, `/admin/alumni-duplicates`, push hook `POST /hooks/miconnect/alumni-merge` | The admin MARKS a duplicate; MiConnect merges at the duplicate's next Alumni sign-in; the push completes Canari's side (D48, D52, D54) |
| The admin hub | `/admin/people`, `/admin/people/[id]` (decisions of 2026-12-06) | Directory, person page, corrections queue, duplicates view, platform-admin journal |

**So the console is a widening of the editor, not a new integration.** What is missing: the editor's
write path cannot set `is_active`, cannot touch groups, and every call addresses a person by the
`miconnectUuid` a Canari row holds - a person who never signed in to Canari has no row.
`ProfileEditService` is keyed by the Canari `userId` (it loads the row, then the uuid from it), so
delegation needs a uuid entry point: the design intent is one service method taking the uuid, the
row-keyed one resolving the uuid and calling it.

## Scope item by item

### 1. Profile (names, promo, cursus, formation, campus, status)

- **Carried by**: the existing `PUT /users/:id/profile` and `miconnect-profile.ts` validation,
  unchanged. Promo and formation are derived from the first cursus entry, so "fix the promo" is an
  edit of the cursus entry.
- **New**: a sibling `PUT /admin/miconnect/people/:miconnectUuid/profile` addressed by the MiConnect
  uuid, for a person with no Canari row. It runs the same validation and the same write flow; it
  writes NO Canari row (there is none), and the audit row is keyed by the uuid. When a row exists the
  route delegates to the existing service so there is one implementation.
- **Endpoints** (authentik API v3): `GET /core/users/?search=&is_active=&type=&page=` and
  `GET /core/users/{pk}/` to read; the write goes through the write flow
  (`POST /flows/executor/miconnect-profile-write/`), NOT `PATCH /core/users/{pk}/`, because a PATCH
  needs the global `change_user` that 1.8.1 deliberately removed (authentik has no per-field
  permission).
- Sync interplay: the next 24 h run reads the change into the Canari row; when a row exists the
  request writes it at once (WP4's reason: Canari never re-reads after sign-in).

### 2. Groups (create, add and remove members, never-signed-in people included)

- **Endpoints**: `GET /core/groups/?search=&include_users=false`, `POST /core/groups/`,
  `POST /core/groups/{group_uuid}/add_user/` and `.../remove_user/` (body `{ "pk": <user pk> }`),
  `GET /core/groups/{uuid}/` for the member list.
- **The risk this scope adds**: authentik's `add_user_to_group` is global, so a token holding it can
  put anyone into the superuser group and take the whole estate. The 1.8.1 lesson
  ([authentik](infrastructure/authentik.md#the-profile-editors-one-write-path-181)) applies
  unchanged: **do not grant the permission, route the write through a flow whose policy decides.**
  **Owner, 2026-12-08: ALL groups are manageable EXCEPT those granting superuser** (chosen over the
  allowlist this page first recommended). So the policy is a DENYLIST of two things, and it is the
  policy, not the UI, that enforces them: it refuses (a) any group in a superuser ancestry (the group
  is, or has a parent that is, `is_superuser`) and (b) the console's own group
  (`miconnect-console`, and the editors' group), each with a stable `refused:<code>`. Because a
  denylist fails open on what nobody thought of, the superuser test is computed from authentik's own
  fact (`is_superuser` over the group's ancestry), never from a typed list of names, and the CI token
  test must try a group made superuser AFTER the policy was written. Creation makes a group bound to
  no application: it reaches no one until a blueprint binds it, which keeps access policy as code (WPA).
- **Never-signed-in**: addressed by authentik `pk`/uuid, listed from `/core/users/`.
- A group is also what grants a Canari-side effect (`acces-canari`): changing it changes who may
  sign in, so the confirmation names the application the group opens (D15).

### 3. Account activation and deactivation

- **Endpoint**: `PATCH /core/users/{pk}/` `{ "is_active": false|true }`, again via the write flow
  extended with `is_active` (a boolean, allowed only on non-superuser persons, refused on the acting
  admin's own account).
- **The trap**: deactivation at MiConnect stops the NEXT sign-in; Canari's own session is 7 days idle
  and an active user never passes the callback again
  ([profiles-and-access](profiles-and-access.md), "Canari never re-reads Authentik"). A deactivation
  that leaves Canari open for a week is not a deactivation. **Owner, 2026-12-08: yes, deactivation ends
  the person's Canari sessions in the same request.** It must end the person's Canari sessions
  in the same request - the "end sessions" action the 2026-12-06 decision 5 deferred "when suspension
  arrives" - and this is the dependency of the whole item.
- **Not deletion.** The console never deletes a MiConnect account (the Alumni merge's own deletion
  stays authentik's, at sign-in, D48). Deactivation is reversible, which is why it is the console's
  only way out.

### 4. Links and merges

- **Merge**: Canari ALREADY has a merge machine, and it is the only one: mark, MiConnect merges at the
  duplicate's next Alumni sign-in, completion pushed back, Canari's duplicate erased with its holdings
  named, siblings transferred under D52's allowlist. **The console does not invent a second one.** In
  1.10.0 its merge is that machine, reachable for a duplicate who never signed in to Canari (the
  duplicates list and pickers already read MiConnect, not Canari rows). A merge of two arbitrary
  accounts is out: it would need every sibling site's transfer (D53) and is not asked.
- **Link**: CAS and Alumni links are `UserSourceConnection` rows. Writing one directly through the API
  depends on the source type and on the pinned authentik version; to be MEASURED on the test instance
  before it is promised. The design default is the same shape as the mark: Canari writes an
  allowlisted key, a MiConnect policy does the link under the row lock, with the D51 checks (the name
  the source asserts), so a wrong link cannot be made by an admin's slip. **Owner, 2026-12-08: only the existing Alumni
  mark-and-merge, opened to never-signed-in duplicates** - a direct link write is therefore not in
  1.10.0 (the mark is the link path).

## The token, and where it lives

- **A second service account, `miconnect-canari-console`**, built by a new blueprint next to
  `80-profile-editor.yaml`, with its own token read as `!Env MICONNECT_CONSOLE_TOKEN` (stack `.env`
  AND the GitHub secret of the same name, declared `:?` in the stack's `compose.yml`, listed in
  `env-manifest.tsv` as `warn` on production and `skip` on dev, absent from `docker-compose.dev.yml`
  and asserted by `compose-wiring.test.sh`, exactly as the editor's). The value is never written in
  the repository; `infrastructure/MIGRATION.md` gains the line.
- **Why not widen the editor's token** (STILL OPEN, the owner asked "does widening change anything?").
  It changes one thing: the blast radius of ONE leaked or misused token. The editor's token is held by
  the same core-service code paths as the correction queue and the Alumni mark, and its write flow
  today can only change a profile, a name and a mark. Widened, that SAME token could also deactivate
  accounts and add anyone to (non-superuser) groups, so a flaw in the member-reachable paths, or a
  leak of that one secret, would reach access control, not only a profile. With two accounts, a leak
  of the editor's token still cannot lock anyone out or grant an application, and each account's
  reach is proven by its own `test-*.py` that USES the token and its own `editor-reach.py` check.
  The cost of two is one more blueprint, one secret and one flow to keep. Recommendation unchanged:
  a separate token; widening is acceptable only if the owner prefers one secret to the smaller blast radius.
- **Reads** keep the editor's role (`view_user`, `view_usersourceconnection`) and add `view_group`.
- **Production only**, the same refusal as `assertAvailable`: dev and production share ONE MiConnect,
  so a dev write would change a real person. Consequence: the console cannot be driven on dev; its
  proof is the blueprint CI test against the throwaway authentik, and the first production write is
  the observation (as WP4's was), done on a test account.

## Audit

- **Every write leaves a row, before it leaves the building.** A new table
  `miconnect_admin_actions(id, actorId, action, targetUuid, targetUserId nullable, before, after,
  requestId, at)` - `action` a closed set (`profile`, `group_create`, `group_add`, `group_remove`,
  `activate`, `deactivate`, `merge_mark`, `link`). Keyed by the MiConnect uuid because a never-signed-in
  person has no Canari id. `before` is read from authentik at the moment of the write, never from the
  client (as `profile_changes`). Profile edits keep writing `profile_changes` too when a row exists,
  so the person's history tab is unchanged; the new table is the console's complete journal.
- **A write that fails at authentik writes no success row**; a failure after it is logged at `error`
  as the two sources disagreeing (WP4's rule), and the row records the intent as `failed`.
- **Both sides journal**: MiConnect's own Event log records the flow's execution (the write flow logs
  at info with the keys written), so the journal is checkable against the other side.
- **Erasure and the register**: the new table joins `CORE_ERASURE_STATEMENTS` for the actor and the
  target, and register row C1 ([register](compliance/register-of-processing.md)) gains it. It holds
  no name and no address: uuids and the changed keys only.
- **Logs**: `[MICONNECT_CONSOLE]` at entry, at every decision and every refusal; an address or a name
  is never logged (the account client's rule).

## The guard

- **Canari admins only** (owner): `NginxAuthGuard` + `GlobalAdminGuard`, as every `admin/*` route. No
  BDE-moderator reach (decision 8 of 2026-12-06). The guard trusts the JWT's `admin` claim, which a
  removed admin keeps until the token ends; a destructive console write re-reads the flag from the
  row (the platform-admin journal already exists) and refuses if it is gone. **That DB re-check
  applies to the console routes ONLY**: the existing `admin/*` routes keep the claim behaviour.
- **No step-up exists in Canari today** (searched: none in sessions or durable-rules). The design adds
  none for reads; for the destructive actions (deactivate, merge mark, group changes on an
  access group) it requires a confirmation that names the consequence with outcome-labelled buttons
  (the 2026-12-06 pattern for granting admin) and a rate cap per admin. A fresh
  re-authentication is not in 1.10.0 (recommendation, not asked).
- **Refusals are TYPES with a stable `code`** (`profile-edit.errors.ts` precedent), never prose; the
  UI branches on the code. The write flow's `refused:<code>` is classified at the throw.
- **An admin cannot act on themselves** for deactivation or group removal from an admin group, and
  nothing leaves the platform with no admin (durable-rules: ask what the system is left as).

## What must be tested

1. **A blueprint test that USES the console token** (`test-profile-editor.py`'s shape): the allowed
   group add succeeds; adding to a superuser group, to an unlisted group, deactivating a superuser,
   creating or deleting a user, changing a flow all answer refusal; run in CI after the idempotence
   check, with `editor-reach.py` extended so the account holds nothing beyond its file.
2. **Mutation proofs**: each refusal's test fails when the policy line is removed.
3. **Contract spec** with a fake authentik (`profile-write.contract.spec.ts` precedent) for each route,
   and a typed-refusal spec per code, including the "no Canari row" path.
4. **Audit**: one row per write, none on a refused write, `failed` on an upstream error after the
   write; erasure statements cover the table (the existing `CORE_ERASURE_STATEMENTS` test).
5. **Guards**: the admin-person-page guard spec extended to every new route (non-admin 403, a revoked
   admin refused on a destructive route); `no-admin-bypass.spec.ts` still green.
6. **Deactivation ends Canari sessions** (an integration test: a live session is refused after).
7. **UI**: Paraglide strings in both locales, the confirmation names the consequence, one navigation
   bar (the admin layout rule), both viewports.
8. **Never against dev**: a spec proving every console route answers the dev-estate refusal.

## Open questions

See [the entry](backlog.d/miconnect-console-in-canari.md#open-design-questions): one remains open
(one write path or two); groups, session end and links were answered by the owner on 2026-12-08
([decisions](decisions/owner-decisions-of-2026-12-08.md)).
