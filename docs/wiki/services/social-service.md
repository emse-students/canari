# social-service

## Purpose

The NestJS service (port 3014, `apps/social-service/`) behind every community feature: the news feed,
salons and communities, associations, forms, bookings, lives, cotisations and CanaReels. It stores
ciphertext for salons and never holds a key; it is not the chat relay ([chat-delivery](chat-delivery.md))
nor the account service ([core-service](core-service.md)).

## Where it lives

| Area | Code | Page |
| --- | --- | --- |
| Salons (channel messages, polls, reads, push) | `src/channels/` | [social-service-channels](social-service-channels.md) |
| Communities, roles, access, membership | `src/channels/` | [social-service-communities](social-service-communities.md) |
| Posts, feed, follows, bells | `src/posts/`, `src/follows/`, `src/spaces/` | [social-service-posts](social-service-posts.md) |
| CanaReels | `src/posts/reel-*` | [reels](reels.md) |
| Associations, calendar, forms, vault | `src/associations/`, `src/forms/` | [social-service-associations](social-service-associations.md) |
| Bookings | `src/bookings/` | [bookings-chantier](../bookings-chantier.md) |
| Lives (behind `LIVE_ENABLED`) | `src/lives/` | [lives](lives.md) |
| Cotisations | `src/associations/`, `src/users/` | [cotisations](../cotisations.md) |
| Banners across devices | frontend + native | [notification-banners-read-elsewhere](notification-banners-read-elsewhere.md) |
| Internal routes (other services only, `X-Internal-Secret`) | `src/internal/` | their callers' pages |

Stores: PostgreSQL (everything, posts included; TypeORM entities, SQL migrations in `src/migrations/`)
and Redis (`chat:channel_events` pub/sub, consumed by chat-gateway). Boot: `src/main.ts`
(`ValidationPipe` whitelist, 15 MB JSON body, `PACKED_ROUTES` unpacking, `drainOnSigterm`).

## How it works today

### Redis events published to `chat:channel_events`

| Event | Emitted by |
| --- | --- |
| `channel.member.joined` | creation, join, invite accept, admin join, member added |
| `channel.member.kicked` / `channel.member.removed` | community-wide removal / salon removal |
| `channel.member.removal-released` | release of a claimed key-group Remove (to the scope's remaining members, never the actor) |
| `channel.message.created` / `.deleted` | send, delete |
| `channel.updated` / `.deleted` | rename, access change, delete |
| `workspace.updated` / `.deleted` | cover image, history visibility, nickname, delete |
| `workspace.role.permissions` / `workspace.role.changed` | a role's permission set or label / one member's standing |
| `workspace.state.written` | a sealed state record was confirmed: ids only (community, kind, salon), to the record's audience, never a name ([E2](../protocols/sealed-names-slice-e2.md)) |
| `channel.read`, `channel.unread.cleared`, `channel.typing`, `channel.pin`, `channel.poll.vote` | read marks and live UI signals (typing goes to the audience minus the typist) |

chat-gateway fans them out to every connected device of the affected users. The audience always comes
from `channelAudience` and is derived from access after the row is saved.

### Environment variables

| Variable | Meaning |
| --- | --- |
| `DATABASE_URL`, `REDIS_URL` | PostgreSQL and Redis |
| `INTERNAL_SECRET` | service-to-service calls (`X-Internal-Secret`) |
| `MEDIA_SERVICE_URL`, `USER_SERVICE_URL`, `DELIVERY_INTERNAL_URL` | callees (`internal/service-urls.ts`; internal bases carry no `/api` prefix) |
| `PORT` (3014), `FRONTEND_URL`, `ALLOW_ORIGIN` | listen port and CORS origins (`cors-origins.ts`) |
| `CANAQUIZ_GUEST_TOKEN_SECRET`, `VSS_WORK_SECRET` | the CanaQuiz guest-token key (shared with chat-gateway) and the anonymous-deposit work MAC; each required, the boot refuses without it (`secrets/own-secrets.ts`). Never `JWT_SECRET`, which this service no longer receives |
| `COMMUNITY_OWNED_MAX` | communities one account may create (default 20; set and invalid throws) |
| `LIVE_ENABLED`, `CANAQUIZ_ENABLED`, `LYDIA_RECONCILE_ENABLED` | feature switches |
| `LYDIA_KEY_ENCRYPTION_SECRET`, `AGENDA_SIGNING_KEY`, `LIVE_REPORT_SIGNING_KEY`, `CERCLE_API_KEY` | secrets |
| `SERVICE_ACCOUNT_USER_ID` | review accounts, validated at boot (`assertReviewCohortConfigured`) |
| `TZ` | pinned `UTC` in the image and the compose files (`social-service-tz.test.mjs`), because zone-less `timestamp` columns are read in the process zone; the Postgres session zone is pinned too (`PG_SESSION_OPTIONS`) |

### Path parameters are declared, and one global guard reads the declaration

A controller declares what each path parameter IS with
`@RouteParams({ id: 'uuid', userId: 'opaque', ... })` (`src/common/route-params.ts`), on the class or
one handler (the handler wins). `RouteParamsGuard`, registered through `APP_GUARD`, answers `400`
naming the parameter when a `uuid` is not one; it reads the declaration and the path, never the
database. "A uuid" means the canonical 8-4-4-4-12 text (`isUuidShaped`), whatever its version bits.

- It is a guard, not `ParseUUIDPipe`, because Nest runs guards before pipes and
  `GlobalAdminOrAssociationRoleGuard` reads `:id` first. No path parameter carries a `ParseUUIDPipe`;
  a query parameter may.
- A parameter is declared `opaque` when it is not a row uuid: a user id (the hex digest), a slug, an
  invite token, a follow `kind`, a poll or comment id (keys in a `jsonb` document), and by decision
  `memberId` and `postId` of `PublicController` (their service answers a malformed id with the same
  bodyless `404`).
- The guard runs before `NginxAuthGuard`, so an unsigned request with a malformed id is `400`.
- `src/route-params.coverage.spec.ts` fails on an undeclared path parameter, a declaration naming a
  parameter its routes lack, a `ParseUUIDPipe` on a path parameter, a name declared `uuid` in one
  controller and `opaque` in another, and `AppModule` not providing the guard.
  `common/route-params.spec.ts` holds the guard alone; the `*.route-params.http.spec.ts` files boot
  real controllers (a spec booting a controller by itself provides `ROUTE_PARAMS_GUARD`).
- The file is copied per Nest service (`declared-duplicates.mjs` holds the copies byte-identical,
  `route-params-wired.test.mjs` the wiring). Same guard:
  [core-service](core-service.md), [media-service](media-service.md), [chat-delivery](chat-delivery.md).

### A query at boot runs BEFORE the migration that adds its column (2026-10-02)

`deploy-environment.sh` brings up postgres, runs `apply_migrations`, then replaces services one by one
(`rolling.sh`), so new code does not read a column before its migration. Only a rollback meets older
code on a newer schema, and a failed migration stops the script before any service is replaced.

- **A backfill is a repair, never a precondition of serving**: each pass of
  `PostMediaRetentionService.onModuleInit` (the `archive` and `reel` backfills, which select
  `p.kind` and `p."expiresAt"` from migration 069) runs in its own `try`, logs at ERROR naming the pass
  and the service starts; the next boot repeats it. A pass failing does not skip the other.
- Test: `post-media-retention.reels.spec.ts`.

### A member write updates columns, never saves the row it read

A write to an existing row (`channel_members`, `association_members`, `channel_workspaces`, a moderation
record, a report, a role-history entry) is ONE column-scoped `UPDATE` keyed by the row's `id`, and
`affected !== 1` refuses the call with nothing written, because a TypeORM `save` of a stale entity
re-inserts a deleted row and reverts every column a concurrent writer changed. `save` stays for a row
the call itself creates. Role writes are conditioned on what their bound was judged against
(`AND "roleIds" = :judged`), 0 rows is `409 MEMBER_CHANGED_MEANWHILE`; `setNotificationLevel` merges in
SQL (`notifLevels || jsonb_build_object`); `muteUser` is `INSERT ... ON CONFLICT ("userId") DO UPDATE`;
`updateRoleHistory` is conditioned on the year its range check judged. A tag grant is one statement
([cotisations](../cotisations.md)). Proven by `member-write-gone.integration.spec.ts`,
`association-member-write-gone.integration.spec.ts`, `users/user-grant-write-gone.integration.spec.ts`.

### An access rewrite names the revision it edited (2026-10-25)

The settings panel reads a salon's access once and PATCHes the whole list, so a server-side lock only
protects the server's own read. `channels."accessRevision"` (migration 111) is raised by every writer of
`isPrivate`, `allowedUsers` or `writePolicy`; `GET :id/access`, a successful `PATCH` and the per-member
`DELETE` all answer `channelAccessState` (`isPrivate`, `allowedUsers`, `writePolicy`, `accessRevision`);
`PATCH` takes `baseAccessRevision`, and a stale base is `409 CHANNEL_ACCESS_CHANGED` with `current`,
before anything is minted and again under the row lock. The panel sends the revision it holds, adopts the
answer at exactly `base + 1`, re-reads otherwise, and makes one access write at a time. A request with
no base (an older client) is read as the one gesture it can be (`baselessAllowList`): at most the last
name is added, nobody is removed; a visibility flip carrying a write policy, or going private with a
list, is `409`. Every grantee the save adds is asked to still be a member under the removal lock
(`409 CHANNEL_GRANTEE_NOT_MEMBER`). Tests: `removal-bound.integration.spec.ts`, `removal-bound.spec.ts`.
Shim: [legacy-compatibility](../legacy-compatibility.md).

### Message moderation (`channel.moderate`)

`memberCanModerateMessages` is the single check behind message delete, pin and poll close;
`channel.manage` and `workspace.manage` subsume it through `roleGrantsModeration` (`permissions.ts`), which
is also behind the `viewerCanModerate` listing flag and the `canModerate` field of
`workspace.role.changed`. For delete and poll close the author is allowed unconditionally; **a pin has
no author exemption**: pinning or unpinning ANY salon message needs `channel.moderate`, else `403
PIN_REQUIRES_MODERATION` (logged `[PIN] refused`), because a pin shows on every member's screen. The
client rule is `mayPinMessage` (`frontend/src/lib/utils/chat/pinPermission.ts`). A poll is auto-pinned
only when its author may pin, decided server-side. DMs and groups are untouched (an MLS frame between
equals). The listing flag is a UI hint; the server re-checks every call.

## Rules in force

- A guard that cannot say no is not a gate: check what the DATABASE says, not an edge header
  ([social-service-posts](social-service-posts.md)).
- A declared path parameter is a choice somebody made: `opaque` is written down, never an omission.
- A destructive or racing write names the revision or the condition it judged, never saves a copy read
  earlier.
- A new endpoint that returns an entity projects fields explicitly; nothing strips secrets
  automatically.
- A swallowed branch logs; a batch of jobs catches and logs per job.
- Code comments cite this page's anchors (`#a-query-at-boot-...`, `#message-moderation-channelmoderate`,
  `#path-parameters-are-declared-...`): keep the headings.

## How to verify

`bun test` in `apps/social-service`; PostgreSQL integration specs run with `SOCIAL_IT_DATABASE_URL` (CI
job `test-social-integration`). `src/route-params.coverage.spec.ts`, `app-module.boot-spec.ts`,
`framework-boot.spec.ts` prove the wiring. `bun .github/scripts/tests/social-service-tz.test.mjs`.

## See also

The sub-pages in the table above, [chat-delivery](chat-delivery.md), [core-service](core-service.md),
[media-service](media-service.md), [association-permissions](../association-permissions.md),
[profiles-and-access](../profiles-and-access.md), [durable-rules](../durable-rules.md).

## Where the sections went

Migration files cite sections of this page by their old names and cannot be edited (the ledger checksums the whole file). Each moved:

| Old section | Now in |
| --- | --- |
| Read receipts in a salon | [channels](social-service-channels.md) |
| A community may name its three roles | [communities](social-service-communities.md) |
| A post created twice is the same post; A queued comment or edit is the same write twice | [posts](social-service-posts.md) |
