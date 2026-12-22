# core-service: users, profiles and the admin people list

## Purpose

How core reads and writes `users` rows: public profiles, the name search and directory, the admin people
list, the platform-admin flag, how a write is made, and the (retired) personal notepad. Avatars are on
[core-service-avatars](core-service-avatars.md), sessions and config on [core-service](core-service.md).

## Where it lives

| What | Where |
| --- | --- |
| Routes | `apps/core-service/src/users/users.controller.ts` (`@Controller('users')`), `avatar-choice.controller.ts`, `bio-erasure.controller.ts`, `canaquiz-character.controller.ts` |
| Logic | `users/users.service.ts`, `userSearch.ts`, `admin-people.ts`, `profile-change-history.ts`, `notepad.ts`, `user-id.ts` |
| Column-scoped writes | `users/user-write.ts` (`updateUserColumns`, `UserRowGoneError`, `UserIdTakenError`) |
| Guards | `common/guards/nginx-auth.guard.ts` (`NginxAuthGuard`), `global-admin.guard.ts` |
| Path parameters | `common/route-params.ts`, `route-params.coverage.spec.ts` |
| Client | `frontend/src/lib/stores/user.ts` (`enqueueProfileFetch`) |

## How it works today

### Routes (all behind nginx `auth_request`, so `NginxAuthGuard`)

| Method | Path | Auth | Meaning |
| --- | --- | --- | --- |
| GET | `/api/users/search?q=` | JWT | Autocomplete by id or display name, top 10 |
| GET | `/api/users/directory` | JWT | Paginated directory: name, `promo`, `formation`, association filters; `limit` at most 50 (default 20) |
| GET | `/api/users/batch?ids=a,b,c` | JWT | Public profiles of at most 100 ids in one query |
| GET | `/api/users/:id` | JWT | One public profile (`me` resolves to the caller) |
| POST | `/api/users` | global admin | Create a user; an id that has a row or whose erasure is running is `409` |
| PATCH | `/api/users/me` | JWT | Update the caller's profile |
| DELETE | `/api/users/me` | JWT | Deactivate at once and queue a guaranteed erasure in every service ([account-erasure](../account-erasure.md)) |
| PATCH | `/api/users/:id/admin` | global admin | `{ admin: boolean }` else `400`; never one's own (`403` `ADMIN_SELF_DEMOTE` / `ADMIN_SELF_CHANGE`); a removal ends every session of the person |
| GET | `/api/users/admin/people/:id/suspension` | global admin | `{ suspended, suspendedAt, reason }`: the state the Moderation tab shows |
| POST, DELETE | `/api/users/:id/suspension` | global admin | suspend (`{ reason }`, REQUIRED, at most 500; never one's own `403 SUSPENSION_SELF`, never an admin's `403 SUSPENSION_OF_ADMIN`; ends every session) and lift; journaled in `account_suspensions` ([account-suspension](account-suspension.md)) |
| POST | `/api/users/:id/sessions/end` | global admin | ends every session of the person (S8), no journal row; an admin's own call keeps the calling session |
| GET | `/api/users/admin/service-health` | global admin | `{ services: [{ id, ok, ms }] }` for core, social, chat-delivery and media: a probe made now, each on its own |
| GET | `/api/users/admin/people`, `/admin/people-summary`; POST `/admin/people/names`; GET `/admin/people/:id/profile-changes`; GET `/admin/flag-journal` | global admin | The admin people list (below) and the admin-flag journal |
| GET, PUT, POST | `/api/users/me/notes`, `/me/notepad-held`, `/me/notes-key`, `/me/notes/moved` | JWT | The retired notepad (below) |
| GET/PUT/DELETE, POST | `/api/users/me/avatar-choice`, `/me/avatar-refresh`, GET `/avatar-presence`, `/:id/avatar` | see avatars | [core-service-avatars](core-service-avatars.md) |

Other routes of the same controller (blocks `me/blocks`, `:otherUserId/block-status`, profile
corrections, admin profile edits, alumni duplicate and merge queue, `mail-senders`) are documented with
their features: [profiles-and-access](../profiles-and-access.md), [miconnect-console](../miconnect-console.md),
[moderation-and-blocking](../moderation-and-blocking.md).

### Path parameters are declared

Each controller states its path parameters with `@RouteParams`; a global guard answers `400` naming the
parameter when a `uuid` is not one, before any other guard (the mechanism is social-service's, see
[social-service](social-service.md)); `route-params.coverage.spec.ts` fails on a parameter no declaration
names. A user id is NOT a uuid (`users.id` is the identity provider's subject), so `id`, `userId`,
`otherUserId`, `blockedId`, `sub` are `opaque`; a session, an announcement, a profile-correction request,
an alumni duplicate, an association or a Lydia cashier are `uuid`. A name means one thing in the whole
service (the session route's parameter is `sessionId`, not `id`). An id arriving in a BODY is checked in
its handler with the guard's `isUuidShaped`.

### Profiles in one request

`GET /api/users/batch` answers `{ users, deleted, malformed }`:

- **Declared before `@Get(':id')`**, because Nest matches in declaration order and the other order routes
  `batch` as `id = "batch"` (a 404 that looks like a missing user).
- **An unknown id is named in `deleted`**, never an error and never a name: one deleted account must not
  refuse the nineteen live ones beside it, and the name is kept nowhere once the account is erased (an id
  that never existed answers the same). An id across the review cohort's boundary reads as unknown.
- **`malformed`** names an id that breaks the one mint rule (`user-id.ts`: non-empty, visible ASCII, no
  colon); it is not queried and is logged at warn (count and lengths, never the strings).
- **More than 100 ids (`MAX_PROFILE_BATCH`) is a `400`**, never a truncation.

The client (`enqueueProfileFetch`) coalesces everything asked for in one turn of the event loop into one
request, and keeps a 30 s profile cache; an answer with no `deleted` field is an older server's.

### Name search

`/users/search` and the name query of `/users/directory` share `applyFuzzyNameSearch` (`userSearch.ts`):
accent- and case-insensitive (`unaccent`), word-order-insensitive (whitespace terms ANDed, each matching
anywhere in the display name), typo-tolerant (a term of 3 or more characters matches by substring OR by
trigram `word_similarity >= 0.4` via `pg_trgm`; shorter terms by substring only), ranked by `search_score`
(exact whole-query substring boost plus trigram similarity), then alphabetical; the directory stays
alphabetical when browsing by filters only. `UsersService.onModuleInit` runs `CREATE EXTENSION IF NOT
EXISTS` for both extensions.

### The admin people list

`GET /api/users/admin/people` returns one keyset page ordered by `(COALESCE(displayName, ''), id)`, the
expression of index `IDX_users_name_key_id` (migration 046). The server applies the search (`q`: every
whitespace term, at most 8, is a folded substring of the name OR a prefix of the id), `admins=true` and the
cursor; `limit` is 1 to 200 (default 50). The `next` cursor is opaque (base64url JSON of the last row's id
and its `source`; the sort key is re-read from that row); a cursor this server did not write, or one
written for another source, is a `400` (`decodePeopleCursor`). `PEOPLE_SOURCES` maps a source name to the
narrowing it applies (today only `members`). The unaccented name match is a sequential scan of `users`;
that is fine for a few thousand accounts. `people-summary` answers `{ total, admins }` over every account;
`people/names` resolves at most 100 ids (an erased account is absent); `profile-changes` pages the
`profile_changes` history newest first and names WHICH fields changed (`firstName`, `lastName`, `campus`,
`cursus`, `posts`), never values.

### A user write updates columns

A write to an existing `users` row is ONE column-scoped `UPDATE ... WHERE id` (`updateUserColumns`), and
`affected !== 1` throws `UserRowGoneError` (404): nothing written, nothing inserted. Sites: the notepad
save, the profile `PATCH`, the admin flag (one `UPDATE`, no read), the sign-in's refresh of its claims, an
admin profile edit (inside its audit transaction). The notepad key is minted by `UPDATE ... SET "notesKey" =
COALESCE("notesKey", $key) RETURNING "notesKey"`. The sign-in keeps its insert for a subject with no row;
a row read and gone before the update is answered with the erasure's own refusal
(`ACCOUNT_ERASURE_PENDING` / `_BLOCKED`) and never re-created. An administrator's `create` is
`ON CONFLICT DO NOTHING` (`UserIdTakenError`, `409`). `save` stays for a row the call itself creates. The
platform config follows the same rule on its one row ([core-service](core-service.md#platform-configuration)).

### A role change ends the sessions that carried it

The admin flag travels in each access token (`X-Global-Admin`), so removing it calls
`revokeOthers(id, null)`: every session of the person ends and each token is answered anonymous at
`/api/auth/verify`. The revoke runs on EVERY removal, one of a flag already off included. A sign-in reads
the flag after its session exists (`isUserAdmin`) and signs that value.

### The personal notepad (retired)

Each client moves its notepad into the end-to-end conversation with itself ("Mes notes") and then deletes it
here; no notepad is created any more ([chat](../frontend/modules/chat.md)). While one is held (`heldNotepad`:
the ciphertext, else the legacy plaintext), it is AES-256-GCM ciphertext under `users.notesKey` (generated on
first use, served only to its owner; deliberately not zero-knowledge so a forgotten PIN never costs the
notes). Once none is held every notepad route answers `410 NOTEPAD_MOVED` except `GET /me/notepad-held`
(`{ held }`, always 200). `POST /me/notes/moved { digest }` deletes the notepad whose SHA-256 the client
read: `410` if none, `409 NOTEPAD_CHANGED` if another is held. `GET /me/notes` returns `legacyNotes` while
only plaintext exists.

## Rules in force

- **A write names the columns it changes** because a `save` of a row read earlier writes back every column
  a concurrent writer changed since (a kill switch included) and re-inserts a row deleted in between.
  Proven on PostgreSQL by `users/user-write-gone.integration.spec.ts`; the same rule holds in social-service.
- **A list longer than the cap is refused, not truncated** because a shortened answer is
  indistinguishable from a page of deleted accounts.
- **Only a well-formed id can be a deleted account** because a malformed string is a defect of the asker
  and labelling it `deleted` made a client show "Compte supprime" for a whole session.
- **A role removal ends every session of the person** because the flag is signed into each token.
- **Nobody writes their own admin flag** because a second administrator must decide it (the refusal says so).
- **The people list is a keyset, not a fuzzy ranking** because a ranking by closeness cannot be a keyset.
- **Profile history names fields, never values** because charter principle 1 ([principes](../../principes.md)):
  the values are the person's.
- **A user id is minted under one rule** (visible ASCII, no colon) because it travels in the JWT `sub`,
  every `X-User-Id` and the MLS credential `userId:deviceId`, which is split on its one colon.
- **`NginxAuthGuard` requires a non-empty `x-user-id`, a configured `INTERNAL_SHARED_SECRET` and a valid
  per-minute HMAC token in EVERY environment** because a guard that skipped the HMAC when the secret was
  unset made one forgeable header the whole credential.

## How to verify

- `cd apps/core-service && bun run test users` (`users.batch.spec.ts`, `user-write-gone.integration.spec.ts`
  needs `CORE_IT_DATABASE_URL` and runs in CI step "User writes against PostgreSQL", `route-params.coverage.spec.ts`).
- Frontend: `cd frontend && bun run test user.profileCache`.
- Log lines: `[USERS_BATCH]`, `[ADMIN]`, `[users.create] refused`, `[NOTES]`.

## See also

- [core-service](core-service.md), [core-service-avatars](core-service-avatars.md), [sessions](../sessions.md)
- [profiles-and-access](../profiles-and-access.md), [account-erasure](../account-erasure.md)
