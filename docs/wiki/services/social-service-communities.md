# social-service - communities, roles, access and membership

## Purpose

A community is a `channel_workspaces` row with salons (`channels`), members (`channel_members`),
roles (`channel_roles`) and invite links (`workspace_invites`). This page is who may do what in it and
which invariants every write keeps. Messages are on [social-service-channels](social-service-channels.md).

**A community is an autonomous group** (owner, 2026-12-24): anyone creates one, for an association as for a
class, a project or friends, and it belongs to its creator and its administrators, never to an association.
No table, route or right joins a community to an association, and a change of an association's board
changes nothing in a community ([decision](../decisions/2026-12-24/communities-are-autonomous.md)).

## Where it lives

| What | Where |
| --- | --- |
| Routes | `apps/social-service/src/channels/channels.controller.ts`, `community-nicknames.controller.ts` |
| Logic | `channels/channel.service.ts` |
| Predicates | `channels/permissions.ts` (`roleGrantsModeration`, `roleGrantsChannelManagement`, `roleGrantsRoleManagement`, `actorMayGrantRole`, `permissionsCover`, `writePolicyAllows`) |
| Limits | `channels/community-limits.ts` |
| Tables | `channel_workspaces`, `channels`, `channel_members`, `channel_roles`, `workspace_invites` |

No foreign key links these tables: a table added to a community's data must be added to
`hardDeleteWorkspace` (attached media are left to the media retention sweep). `channel_members.roleIds`
and `channel_roles.permissions` are `simple-array` text columns. Two communities may share a name;
only the slug is unique.

## How it works today

### Routes (`/api/channels`)

| Route | Meaning |
| --- | --- |
| `POST workspaces` | Create. `name` 1-80 chars, no control char (`validateDisplayName`), `slug` `a-z0-9` groups joined by `-`, at most 48, suffixed `-2`... for uniqueness; `COMMUNITY_NAME_INVALID`, `COMMUNITY_SLUG_INVALID`. Counted from the table: 10 per account per hour (`429 COMMUNITY_CREATION_RATE`), 20 held as creator (`403 COMMUNITY_OWNED_LIMIT`, setting `COMMUNITY_OWNED_MAX`) |
| `GET workspaces/user/me` | The caller's communities with `viewerCanManage`, `viewerCanManageChannels`, `viewerCanModerate`; ordered by the caller's `sortOrder` |
| `PATCH workspaces/reorder`, `PATCH workspaces/:id/channels/reorder` | The caller's own order ([rail order](../frontend/community-rail-order.md)) |
| `GET workspaces/by-slug/:slug` | One community with channels, members, roles. Members only: a slug is in every invite link, so membership is the authorization. Channels are projected field by field and filtered by `canAccessChannel` |
| `GET workspaces/:id/members` | The whole roster, with `isCreator` and `admissionVoucher` |
| `GET\|PUT workspaces/:id/nicknames[/:userId]` | Nicknames (`{ nickname: string \| null }`: a moderator names a member, a member may clear their own); refusals `NICKNAME_REQUIRES_MODERATION`, `NICKNAME_TARGET_NOT_MEMBER`, `USER_BLOCKED` |
| `POST workspaces/:id/invites`, `GET invites/:token`, `POST invites/:token/accept` | Invite link |
| `DELETE workspaces/:id`, `DELETE workspaces/:id/members/:userId`, `POST workspaces/:id/leave` | Delete, kick, leave |
| `PATCH workspaces/:id/members/:userId/role` | Replace a member's role |
| `PATCH roles/:roleId/permissions` | Grant or revoke ONE key `{key, granted}` |
| `PATCH roles/:roleId/label` | Display name `{ label: string \| null }` |
| `POST roles` | Create a role (API only, no UI) |
| `POST /`, `PATCH :id`, `DELETE :id` | Create, rename, delete a salon |
| `GET\|PATCH :id/access` | `isPrivate`, `allowedUsers`, `writePolicy`, `accessRevision` |
| `POST :id/members/invite`, `POST :id/members/leave`, `DELETE :id/members/:userId`, `GET :id/members` | Salon roster (`?scope=workspace` for the community) |
| `POST ...removal-released` | The actor of a removal releases the key-group Remove it claimed; `?actorDevice=` required; `409` while the person is still in scope |

### Roles and permissions

- Every community seeds three roles: `Administrateur` (priority 100, all permissions),
  the moderator role (50), `Membre` (10), keys in `channel_roles.permissions` (`channel.moderate`,
  `channel.manage`, `role.manage`, `member.invite`, `member.kick`, `workspace.manage`...).
  `workspace.manage` grants every permission.
- The permission write is a delta (one key per call) and announces `workspace.role.permissions` to the
  whole membership. A role change is pushed as `workspace.role.changed` to the member concerned with
  the three cached decisions `canManage`, `canManageChannels`, `canModerate` (an absent one means
  unchanged); `announceStandingToHolders` re-sends it to a role's holders when its permissions change.
- A role may carry a display name in `channel_roles."displayLabel"` (migration 150, 40 code points,
  `ROLE_LABEL_INVALID`; the `label` key is required; only `workspace.manage` holders,
  `ROLE_RENAME_REQUIRES_ADMIN`). `name` stays the role's identity; nothing keys on a label. A rename
  rides `workspace.role.permissions` with `label`; a toggle omits it.
- Role-management writes are bounded by the actor: `assertActorManagesRoles` then `actorMayGrantRole`
  (the new role and the target's current roles grant nothing the actor lacks), refusal
  `403 ROLE_CHANGE_EXCEEDS_ACTOR` (member role change, permission edit, role creation; a created
  role ranks just above the base role, `priority` is the server's).
- An invite link grants `baseMemberRole`. A role named `Membre` above the base role is matched by name first; only when no role carries the name does `Membre` mean the base role. A direct invitation (`inviteToChannel`, `roleName`) grants
  the base role unless `actorMayGrantRole` allows the named one; otherwise `403
  INVITE_ROLE_NOT_GRANTABLE`, never a silent downgrade.

### Salon access

- `canAccessChannel`: a public salon is readable by every member; a private one by `allowedUsers`
  plus holders of `workspace.manage`. A public salon has no per-member row, so "leave a public salon"
  is `400` and never touches community membership.
- Write policy (`writePolicy`) is independent of read access (see [channels](social-service-channels.md)). The salon roster of a private salon is the set `canAccessChannel` admits, resolved from the roles already loaded; the caller is refused if they cannot read the salon.
- Making a salon private grants the actor (`updateChannelAccess`, as `createChannel` does).
- An access rewrite names the revision it edited (`accessRevision`, `409 CHANNEL_ACCESS_CHANGED`,
  `409 CHANNEL_GRANTEE_NOT_MEMBER`): [social-service](social-service.md#an-access-rewrite-names-the-revision-it-edited-2026-10-25).
- A salon row is never written from a copy read without a lock: `save` of a stale copy reverts
  concurrent edits. A grant re-reads the salon `FOR UPDATE` (`grantPrivateChannelAccess`).
- Events: `channel.member.kicked` and `channel.member.removed` go to every remaining member as well
  as the target; `kickedUserId` / `removedUserId` and `isPrivate` are the only discriminators, and a
  community-wide kick carries no `channelId`. `channel.member.joined` means "this audience may now
  read this salon", also on creation, always published after the row is saved.

### Deleting

- `DELETE workspaces/:id` (`deleteWorkspace`) is a hard delete through `hardDeleteWorkspace` (one
  transaction over `channel_messages`, `channel_members`, `channel_roles`, `workspace_invites`,
  `channels`, `channel_workspaces`, after the distribution group is deleted in chat-delivery). It
  needs `workspace.manage` only and a body `confirmationName` equal to the community name (trimmed),
  else `WORKSPACE_CONFIRMATION_MISMATCH`, checked after the permission checks. Then `workspace.deleted`
  `{ workspaceId, deletedBy }` goes to the audience snapshotted before.
- `DELETE :channelId` (`deleteChannel`) needs `channel.manage` or `workspace.manage`, no confirmation
  argument. The distribution group is destroyed BEFORE the transaction and may abort it; no
  `channel.deleted` is published on that failure. The event goes to the salon roster
  (`channelAudience`, snapshotted before).

### A community always has an admin, or it has no members

| Operation | Refusal |
| --- | --- |
| `leaveWorkspace`, `kickFromWorkspace`, `updateWorkspaceMemberRole`, `setRoleBasePermission` (revoking `workspace.manage`) | `400` early, `409 WORKSPACE_WOULD_HAVE_NO_ADMIN` under the lock |
| `acceptWorkspaceInvite`, `inviteToChannel` (new member) | `404 WORKSPACE_HAS_NO_MEMBERS` |

- `listWorkspaceAdminIds` is the one definition of admin (a role holding `workspace.manage`).
- Every write that can shrink the admin set runs inside the community removal lock
  (`withCommunityRemovalLock`, `pg_advisory_xact_lock` on `community_removal:<workspace id>`) and
  decides again there, because the early answer cannot see a write that commits after it.
- Lock order: the removal lock, then salon rows (`ORDER BY id`), then member and role rows. A
  departure locks its private salons before its guard reads members.
- Every ending goes through `hardDeleteWorkspace` (last member leaving, last kicked, an erasure that
  empties it, an admin's delete); each caller names who may still be a member, asked under the lock.
- Account erasure is the one path that cannot refuse (`removeAccountFromWorkspaces`,
  `removeAccountFromOneWorkspace`): the account's membership row goes last so a failure is retried;
  the last member closes the community (`closeCommunityOfLastMember`); otherwise
  `promoteSuccessorAdmin` promotes the survivor with the highest priority, then the most distinct
  permissions, then the lowest user id, logged at WARN.
- **Only high ranks make a salon private while an administrator exists**: a member holding only `channel.manage` can neither create a private salon nor make one private while it leaves off someone who outranks them.
- Removals are bounded by the actor: `assertActorMayRemoveMembers` (kick, `removeMemberFromChannel`,
  every member an access rewrite or a private creation takes off the salon) needs `member.kick`,
  `channel.manage` or `workspace.manage` and `permissionsCover` over each target, else `403
  REMOVAL_EXCEEDS_ACTOR`. It is asked early (before any chat-delivery call) and again under the lock
  with rows `FOR SHARE`; a refusal abandons the departure (`cancelled`). A race that outlasts three
  inline retries answers `409 DEPARTURE_SUPERSEDED`; an erasure counts that as transient.
- **The edges of that lock, closed (2026-12-24).** `reorderChannels` locks every salon row of the
  community `ORDER BY id FOR UPDATE` before its first write, so it can no longer cross a departure
  (`40P01`). The retirement of a salon's own group (`retireChannelDistributionGroup`) runs in a
  transaction that locks the salon row, reads it, and deletes the group and clears the column only
  while the salon is still public and names that group. The flip to private mints its group UNDER
  THE SAME ROW LOCK (inside `updateChannelAccess`'s transaction, never before it), so the two
  serialise whichever comes first: a flip that locks first commits a private salon and the
  retirement keeps its group; a retirement that locks first has deleted the group before the flip
  mints a fresh one. A failed delete rolls back with the column still naming the group.
  The mint runs under the workspace removal lock AND the salon row lock, bounded by the 5 s
  delivery timeout (`DELIVERY_TIMEOUT_MS`). A slow group service therefore costs, for at most 5 s per
  flip, every community removal and kick of THAT workspace waiting on the lock, and one pool
  connection held by the flip. A refusal before the mint (stale revision) mints nothing and says so;
  a failure after it leaves the group, inert while the salon is public.
  Roster and membership compares are case-blind
  (`rosterNames`, `indexMembersByLowerId`, which merges the roles of two rows differing by case).
  An invitation always asks the locked row (`grantPrivateChannelAccess`) what the salon IS, so a salon
  read public and flipped private meanwhile is granted and announced private. Both orders of the
  retirement and the flip are driven in `distribution-group.spec.ts`.

### Invite links

`createWorkspaceInvite` returns the community's live token and mints only when there is none;
`rotate: true` is the only way to a new one and revokes the previous. `expiresAt` and `maxUses`
travel back; a dead-on-arrival bound is refused (`INVITE_EXPIRY_INVALID`,
`INVITE_EXPIRY_IN_THE_PAST`, `INVITE_MAX_USES_INVALID`). Use counting is one conditional
`UPDATE workspace_invites SET uses = uses + 1 WHERE ... RETURNING id` in the membership transaction;
no row matched is `404`.

### Member writes

Column-scoped `UPDATE`s, never a `save` of the row read; role writes answer `409 MEMBER_CHANGED_MEANWHILE`
([social-service](social-service.md#a-member-write-updates-columns-never-saves-the-row-it-read)).

### Admission voucher

`channel_members."admissionVoucher"` (migration 107) holds the voucher a member's device signed,
sent with a member add and with an invite accept. The service only checks base64url and at most 4096
characters (`ADMISSION_VOUCHER_INVALID`); the members verify it
([channel-encryption](../protocols/channel-encryption.md)).

## Rules in force

- A destructive control that old clients word as reversible takes an argument they do not send
  (`confirmationName`), because shipping the server half alone would destroy behind a stale warning;
  a delete whose deployed wording is already truthful takes none (a salon: `chat_delete_channel_confirm`).
- A community delete is a hard delete, because an archived community's messages are ciphertext no
  client holds a seed for.
- A permission check that can be raced is asked twice, early and under the lock, and the locked answer
  is the authority.
- A check re-asked under a lock covers what the save ADDS, not only what it removes.
- The client caches exactly three permission-derived flags; any path that inserts a workspace into the
  client (`createWorkspace`) owes all three, and a fourth flag owes a fourth event field.
- Three roles are the product: the grid offers no fourth; `normalizeRoleLabelToCanonical` folds an
  unknown role name to `member`.
- A column that is only the answer to one question is not evidence for another: `name` is identity,
  `displayLabel` is presentation.

## How to verify

In `apps/social-service`: `channel.service.spec.ts`, `role-change-bound.spec.ts`,
`removal-bound.spec.ts`; with `SOCIAL_IT_DATABASE_URL`: `last-admin.integration.spec.ts`,
`removal-bound.integration.spec.ts`, `member-write-gone.integration.spec.ts`,
`workspace-invite.integration.spec.ts`, `role-label.integration.spec.ts`.

## See also

[social-service](social-service.md), [social-service-channels](social-service-channels.md),
[account-erasure](../account-erasure.md), [channel-encryption](../protocols/channel-encryption.md),
[chat module](../frontend/modules/chat.md).
