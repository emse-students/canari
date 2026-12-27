# The MiConnect profile pipeline: enrolment, claims, Canari's copy, edits, sync

**Purpose.** How a person's profile gets from enrolment to authentik, to the claims every application
receives, to Canari's columns, and how it is corrected. Not covered: what the profile opens
([model](profiles-and-access-model.md)), the alumni link ([alumni](miconnect-alumni-link.md)).

## Where it lives

| Piece | Where |
| --- | --- |
| Blueprints (flows, prompts, policies, mappings, providers, brand) | `infrastructure/authentik/blueprints/` (`10-mappings.yaml`, `20-enrollment.yaml`, `50-providers.yaml`, `60-applications.yaml`, `80-profile-editor.yaml`), applied by every stable release (`apply-blueprints.sh`) |
| Profile parse, columns | core-service `users/miconnect-profile.ts` (`parseProfileClaims`, `profileChanges`), migration `008_user_miconnect_profile.sql` |
| Edit, audit, correction requests | core-service `ProfileEditService`, `ProfileCorrectionService`, tables `profile_changes` (009), `profile_correction_requests` (010) |
| Sync | core-service `MiconnectProfileSyncService`, `MiconnectAccountClient` |
| Directory | `GET /users/directory`, frontend `routes/directory`, `lib/directory/` |

## How it works today

- **The profile** is `attributes.profile = {version: 1, campus, cursus: [{formation, promo}], posts,
  firstName?, lastName?}` in authentik. Mappings on scope `profile` emit `campus`, `cursus`, `posts`
  (`miconnect-claim-profile`, every provider) and `miconnect_uuid` (`miconnect-claim-uuid`, Canari's
  providers). `Promotion`, `Formation` and `First + Last Names` are derived from `cursus[0]` and the
  explicit names (a shim, [legacy-compatibility](legacy-compatibility.md)).
- **Enrolment** is ONE flow, `miconnect-enrollment`, bound to both sources. Page 1: campus (the
  person's own choice, never deduced), "Je suis ou j'ai ete eleve", three checkboxes EMSE / ME / Alumni
  (`required: false`, otherwise authentik demands they be ticked); `miconnect-enrollment-validate-affiliation`
  refuses a page with no box ticked, with a French message (D12). Page 2 (formation + entry year) is
  bound to `miconnect-enrollment-is-student`. `miconnect-enrollment-merge-status` writes the profile and
  keeps writing `school_status`, `formation`, `promo` for the legacy claims.
- **Canari reads it at every sign-in.** `parseProfileClaims`: an absent or malformed claim is the EMPTY
  value; an unknown campus/post or a malformed cursus entry is dropped with a warning; a well-formed
  entry whose formation no space names is KEPT and logged `[UNKNOWN_FORMATION]` (it opens no space but
  keeps the person a student: a campus and an EMPTY cursus is staff). A sign-in that removes the campus
  or empties the cursus logs `[OIDC_PROFILE_SHRANK]` at WARN. `findOrCreateFromOidc` REPLACES the
  columns, derives `promo`/`formation` from `cursus[0]` and writes only when something changed. The
  legacy claims are not read (one source per fact). `alumni_linked` is stored the same way
  (`users."alumniLinked"`, migration 028) and served on the reader's OWN profile only.
  `miconnectUuid` is never public.
- **The profile editor account** (`80-profile-editor.yaml`): service account `miconnect-canari-editor`,
  role `miconnect-profile-editor` (`view_user`, `view_usersourceconnection`, and ONE write path, the
  flow `miconnect-profile-write`, which merges only the profile key, the name and the merge mark under
  the account's row lock; [authentik](infrastructure/authentik-blueprints.md#the-profile-editors-one-write-path)).
  Its token is `MICONNECT_EDITOR_TOKEN` ([MIGRATION](../../infrastructure/MIGRATION.md)). The applier makes
  a blueprint role's global permissions EXACTLY its list (`exact_role_permissions`), because authentik's
  own apply only adds. **Production only**: dev and production share ONE MiConnect, so on dev the
  endpoint refuses and dev holds no token.
- **`PUT /users/:id/profile`** (global admin, `ProfileEditService`): validates the whole profile
  (campus, cursus entries of ICM / ISMIN / FISA / PDIS / Autre with a plausible year, posts, both names;
  D11), reads the authentik user by `miconnectUuid`, writes `attributes.profile` through the write flow
  plus the user's `name`, then in ONE transaction Canari's row (the four columns, `promo`/`formation`,
  names, `displayName`) and the audit row `profile_changes(userId, actorId, before, after, at)`
  (`before` is what authentik held). An edit that changes nothing writes nothing. A failure at authentik
  stops everything; a failure after it is logged at `error` as the two sources disagreeing until the
  next sign-in. When campus or cursus moved it drops THAT reader's feed pages (`ReaderFeedPagesClient`,
  `POST internal/users/:userId/feed-pages/invalidate`, `[FEED_PAGES]`).
- **Refusals are TYPES with a stable `code`** (`profile-edit.errors.ts`): `PROFILE_EDIT_DEV_ESTATE` (403),
  `PROFILE_EDIT_NOT_CONFIGURED` (503), `PROFILE_EDIT_NOT_LINKED` (409), `PROFILE_EDIT_UPSTREAM` (502),
  `PROFILE_EDIT_INVALID` (400, problems per field). Dev is recognised by `DEPLOY_BUILD`
  (`platform/deploy-build.ts`, `isDevEstate`), used only to REFUSE and never alone: dev also holds no token.
- **The correction request (D10).** A person with no open request asks from their profile
  (`POST /users/me/profile-correction`, message required); ONE OPEN REQUEST per person is a partial
  unique index over `pending`/`applying`. `/admin/profile-corrections` (global admin, oldest first)
  applies it through the edit above with the request id (`ProfileCorrectionService.apply`): the request
  is CLAIMED (`pending` -> `applying`) BEFORE authentik is written and released if the edit fails, so two
  admins never both write. Refuse is `POST /users/admin/profile-corrections/:id/refuse` with an optional
  note. The requester is told in-app (`profile_correction_applied` / `_refused`, actor = the platform);
  every global admin but the requester gets a bell row and a content-free push when one is filed
  (`admin_profile_correction`, served only while `pending`); a failed announcement logs at `error` and
  never undoes the filing ([admin](frontend/modules/admin.md#pending-counts-and-the-admin-notices-owner-2026-11-18)).

## The 24-hour sync

MiConnect is the single truth for every field it holds (names, promo/formation, campus, cursus, posts,
the Alumni link, the school-address class and digest, [mail-client D13](mail-client.md)). A sign-in
replaces them; an account that does not sign in kept a stale copy. `MiconnectProfileSyncService` runs at
boot and then every 24 h of process life (no workflow, no new secret), reads each account with a
`miconnectUuid` and **overwrites Canari's copy when it differs. MiConnect wins; there is no conflict
rule**, because a validated correction already writes INTO MiConnect.

- One implementation with the sign-in: `MiconnectAccountClient` reads the account and its CAS and Alumni
  connections, `claimsOfAccount` rebuilds the claims authentik would send, `parseProfileClaims` and
  `profileChanges` diff them; `findOrCreateFromOidc` runs the same two functions.
- Token: the handoff reader's `MICONNECT_READER_TOKEN` (read-only, production only). Dev holds none: the
  job says so once at warn and does nothing.
- **It never erases.** A value MiConnect does not hold never clears a stored one (names, campus,
  cursus, posts; only a POSITIVE differing value is written), `schoolMailDigest` is never erased for a
  missing address, `mailClass` changes only from a positively stated address and never to `none`,
  because an account with no positive value says nothing (charter principle 2). MiConnect has no "left
  the school" signal and none is invented: an account no longer found is counted and left. A campus or
  cursus a wholesale replace would remove is COUNTED and logged `[MICONNECT_SYNC_SHRANK]`, nothing written.
- One `[MICONNECT_SYNC]` line per run (scanned, unchanged, changed per field, not found, shrank, row gone,
  raced, errors; warn when anything failed), accounts named by their first 8 characters, never an
  address or a name. The write is ONE guarded `UPDATE ... WHERE` the columns still hold the values read;
  0 rows with the row present is `raced` (the next run retries), never an overwrite of a sign-in. Three
  consecutive transport or auth failures (network, 401/403/429, 5xx) stop the run; a deterministic answer
  about one account is counted and skipped, so bad accounts never starve the rest. About 3 authentik
  calls per account, one after the next.
- Idempotent from durable state: a row that already agrees writes nothing. The same sync for Sky,
  MiGallery, Portail-etu and Le Cercle is
  [its own entry](backlog.d/miconnect-reform-sync-and-console.md#the-miconnect-sync-in-every-service).

## The directory

`GET /users/directory` takes `campus`, `post`, promo, formation, status, association filters (either
alone is valid) and `sort=name`. `miconnectUuid` and admin fields are never in it.

- **Sort**: `NAME_SORT_KEY` is `unaccent(lower(name))` without leading white space, compared in BYTE
  order (`COLLATE "C"`, never the database's locale), names not starting with A-Z last (the client's `#`
  section; `letterOf` mirrors the fold, `grouping.test.ts` lists the exceptions, the two cannot share one
  table across packages). `id` breaks ties.
- **Page**: one search field, a view toggle (A-Z list with a sticky letter bar, or photo grid, remembered
  per account in `ACCOUNT_KEY.directoryView`), ONE row of same-size filter chips (`DirectoryFilterChip`,
  each opens the shared `Picker`; formation is a closed list over `FORMATIONS`; the association picker
  reads `listAssociationDirectory` (D37), never `scope=all`), a contact card (Message, Voir le profil).
  **No "Appel" button, ever**: calls belong to a conversation (`CallService.startCall(groupId)`).
- **A letter not loaded yet** loads on (50 per page, at most `MAX_JUMP_PAGES` = 6, then the jump stops
  and says so) until it appears or is passed; a deterministic cap, chosen over a server letter count.
- **Typing** is paced: the name search leaves after `SERVER_PACE_MS` = 400 ms of pause
  (`lib/search/pacing.ts`); Enter or a picked chip asks at once. Which answer is shown never depends on the
  clock: each request takes a ticket (`createLatest`) and a non-latest answer is dropped. A name under 2
  characters is not sent. The same helper paces the chat list's member rows and the universal search
  ([universal-search](frontend/universal-search.md#pacing-and-which-answer-wins)).
- Blocked accounts are hidden both ways; a review account is found by its cohort only
  ([review-cohort](review-cohort.md)); an account in an open alumni merge is hidden
  ([alumni-merge](alumni-merge.md)).

## The own profile

`/profile` and `/profile/<id>` draw ONE body, `ProfileView.svelte` (about, associations, career,
sponsorship, information, publications). The own page passes `editHrefs` (`lib/profile/ownProfileView.ts`):
a pencil beside a card heading links to `/profile/me/<section>`; without `editHrefs` no pencil is drawn,
so someone else's profile cannot offer an edit. About, associations and career are always drawn on one's
own page (empty line plus pencil). Campus, cursus and posts show as ONE muted line
(`ProfileSummaryLine.svelte`, reading `cursus` only). Publications use `GET /api/posts/published-by`;
an own anonymous, scheduled or moderation-hidden post is not listed there by design
(`personalPostsOfSql`).

## Rules in force

- The profile editor token is digest-compared, never printed (`SECRETS`), and `test-profile-editor.py`
  USES it in CI: it must be refused creating or deleting a user, any PATCH outside the allowlist, a mark
  on a non-`alumni-` account, any flow change, any group or role assignment, because permissions are proved
  by using the token, not by listing them.
- Enrolment is proved by DRIVING the flow (`test-enrollment-flow.py` posts through authentik's executor:
  a student, an ISMIN student on Saint-Etienne, staff on two posts, a page with no box, an impossible
  year), and was seen to FAIL with the D12 guard removed. authentik's session cookie is a signed JWT:
  a bare session key silently plans anew.
- The blueprints reach production with the RELEASE pipeline; ONE authentik instance serves dev and
  production, so a flow change is proven by the CI instance (fresh, then upgraded) and a dry run
  (`apply-blueprints.sh dry-run`) on production.
- The profile backfill (`infrastructure/authentik/backfill-canari-profiles.sh dry-run|apply`) writes a
  profile ONLY where there is none and runs ONE transaction against `auth_db`; apply it after the
  migration has run.
- Internal names are English with a `miconnect-` prefix; displayed text is French in the "tu" register.
- The MiGallery avatar URL carries no secret: `/api/users/<id>/avatar?sig=<base64url HMAC-SHA256(key, id)>`
  from `MIGRATION`'s `AVATAR_SIGNING_KEY`, one signature opens ONE avatar. A client probing it needs a
  browser user agent (the edge blocks `Python-urllib`).

## How to verify

`bun test` in core-service for `users/miconnect-profile`, `profile-edit`, `profile-correction` and
`miconnect-profile-sync` specs; `directory/page.svelte.test.ts`, `lib/directory/*.test.ts`,
`lib/search/pacing.test.ts` in the frontend; `test-enrollment-flow.py` and `test-profile-editor.py` in CI.

## See also

[Model](profiles-and-access-model.md), [authentik](infrastructure/authentik.md),
[authentik-blueprints](infrastructure/authentik-blueprints.md), the MiConnect console and sync entry
[backlog](backlog.d/miconnect-reform-sync-and-console.md).
