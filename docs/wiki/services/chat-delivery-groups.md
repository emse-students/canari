# chat-delivery-service: what a group owns, how it ends, how residue is collected

## Purpose

The lifecycle of a group's server-side footprint: the single list of what a group owns, the single
way a group ends, the reaper of tombstones and the sweep of orphans. It does not cover roster,
commit or Welcome logic (see the [index](chat-delivery.md)).

## Where it lives

| What | Where |
| --- | --- |
| The lists, the end, the sweep helpers | `apps/chat-delivery-service/src/utils/group-purge.ts` |
| Tombstone reaper, orphan sweep cron | `src/app.controller.ts` (`cleanupSoftDeletedGroups`, `cleanupOrphanGroups`) |
| Request-driven repair | `MessagingService.purgeOrphanGroups` (`src/services/messaging.service.ts`) |
| Routes that end a group | `DELETE mls/groups/:groupId` (`groups.controller.ts`), `DELETE internal/users/:userId` (DM branch) and `DELETE internal/mls/distribution-groups/:scope/:scopeId` (`internal.controller.ts`); the self-conversation `replaceUnheld` path in `groups.controller.ts` also ends a group through `tombstoneGroupsIf` |
| Dismissal markers | entity `dm_user_dismissed_groups`; routes `GET/POST mls/users/:userId/dismissed-groups`, `DELETE mls/users/:userId/dismissed-groups/:dismissedGroupId` (`members.controller.ts`) |
| Specs | `groupEnds.onePolicy.spec.ts`, `orphanGroups.onePolicy.spec.ts`, `app.controller.group-reaper.spec.ts`, `src/migrations/016_group_owned_orphans.sql` (one-shot collection of old residue) |

## How it works today

### What a group owns

`GROUP_OWNED_TABLES` is the only definition of what a group owns in PostgreSQL, in delete order:
`dm_group_members`, `queued_message`, `queued_payload`, `dm_device_group_memberships`,
`mls_commit_log`, `mls_group_info`, `group_invites`, `dm_group_membership_intervals`,
`dm_seat_evictions`, `dm_join_ask_pushes`, `dm_revoked_device_groups`, `dm_sent_frame_receipt`,
`uninvited_entries`, `dm_group_last_message`. `dm_user_dismissed_groups` is deleted too, but only on
a hard delete (`groupRowSurvives` false). The Redis side is `GROUP_REDIS_KEY_PREFIXES`:
`history:`, `group:members:`, `pending_welcome:`. `pending_welcome_notify:` is keyed by user, not by
group, so it is not in the list. The MLS locks (`mls:addlock:`, `mls:commitlock:`) are not in it:
they are written with a TTL and collect themselves.

The same two lists serve four functions: `deleteGroupOwnedRows` and `deleteGroupRedisKeys` delete,
`findOrphanGroupIds` and `scanGroupRedisKeyOwners` discover. A table added to the array is swept and
discovered, or it is in neither.

### How a group ends: `tombstoneGroups`

`tombstoneGroups(manager, redis, groupIds, { releaseDistributionScope })` is the one soft delete:

1. In one transaction: set `dm_groups.deletedAt`, null `imageMediaId` (so the avatar can be
   reclaimed) and optionally the distribution scope columns, then `deleteGroupOwnedRows` with
   `groupRowSurvives: true` (dismissal markers stay).
2. After the commit: `deleteGroupRedisKeys`.

`tombstoneGroupsIf` is the same for an end decided on a read: groups are locked in sorted id order
with `takeSeatLock` and each is ended only if `confirm` still holds under its lock. The three routes
above all go through one of the two; `groupEnds.onePolicy.spec.ts` drives all routes over one table.

### Tombstone reaper

`cleanupSoftDeletedGroups` (daily) finds `dm_groups` rows with `deletedAt` older than 90 days. In one
transaction it locks the `dm_groups` rows first (the order `utils/seat-eviction.ts` also uses),
deletes the owned rows (hard: dismissals included) and then the `dm_groups` rows; Redis keys follow
after the commit.

### Orphan sweep: two discoveries, one repair

An orphan is a group with no `dm_groups` row that still owns rows or Redis keys. `purgeOrphanGroups`
is the only repair. Three paths reach it: a frame fetch and a history read repair the ids in front of
them, and `cleanupOrphanGroups` (every 6 h) goes looking: `findOrphanGroupIds` (one `SELECT` per
owned table, nullable `queued_message.groupId` excluded) plus `scanGroupRedisKeyOwners` (owners, not
orphans: presence is decided by `purgeOrphanGroups`), handed over in chunks of 500. It logs
`[CRON] cleanupOrphanGroups: N candidate(s) (A by row, B by key), C absent and purged`. Tombstones
are never orphans: their residue is the reaper's, and a queued row for a tombstone is accused in the
fetch path ([queue](chat-delivery-queue.md#a-group-that-cannot-receive-frames)).
`orphanGroups.onePolicy.spec.ts` drives all three paths over one table.

### Dismissal markers

`dm_user_dismissed_groups` records that a person asked for a conversation to be gone from all their
devices. It is a fact about a person, stored with a text `groupId` and no foreign key, so it can
outlive the group row; discovery reads it to tell "I dismissed this" from "somebody deleted it".
`POST dismissed-groups` upserts (`ON CONFLICT DO NOTHING`), `DELETE` means "ensure not dismissed" and
is called on every Welcome; both log the affected row count (`[DISMISS] ... recorded=N`,
`[UNDISMISS] ... lifted=N`), not the intention.

## Rules in force

- `GROUP_OWNED_TABLES` plus `GROUP_REDIS_KEY_PREFIXES` is the only definition of what a group owns,
  because separate delete and discovery lists drifted and left residue no sweep could see.
- A group ends only through `tombstoneGroups` or `tombstoneGroupsIf`, never by a route's own
  statements, because routes that kept their own pair of statements swept nothing.
- Owned rows and the `dm_groups` row go in one transaction; Redis keys go after the commit, because
  Redis cannot join the transaction and a rollback must not strip a live group's history.
- A soft delete keeps `dm_user_dismissed_groups`; only a hard delete takes it, because the marker is
  a fact about a person that is still asked about while a tombstone exists.
- No foreign key (and no `ON DELETE CASCADE`) on `dm_user_dismissed_groups`, because it must outlive
  the group.
- The sweep finds by the shared lists and never by a wider predicate on a recurring job, because
  asking "which rows have no group" would race the reaper that is mid-way through the same deletes.
- A tombstone is not a destination: frames addressed to it are dropped and not swept from the fetch
  path, because a second collector would hide the delete route that leaked.
- The "already accused" set of tombstones is in-process, never durable, because it answers "have I
  said this here", not "is this still broken".
- Releasing a distribution scope is explicit (`releaseDistributionScope`), because the scope's
  partial unique index does not exclude tombstones.

## How to verify

- `cd apps/chat-delivery-service && node --run test -- group-purge groupEnds orphanGroups group-reaper`
  (jest accepts name patterns after `--`).
- Logs: `[ORPHAN_PURGE]` (warn, should be rare), `[CRON] cleanupSoftDeletedGroups: purged ...`,
  `[CRON] cleanupOrphanGroups: ...`.

## See also

- [chat-delivery index](chat-delivery.md), [queue](chat-delivery-queue.md),
  [background jobs](chat-delivery-jobs.md)
- [mls-protocol](../protocols/mls-protocol.md)
