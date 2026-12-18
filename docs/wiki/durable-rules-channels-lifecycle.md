# Community channels: creation, listings and governance rules

A community is a group of people with channels (called salons in the code and UI). A salon is encrypted
with a per-community key-distribution group (see [channel-encryption](protocols/channel-encryption.md));
the server `social-service` owns communities, roles and access, and the client prepares and reconciles
the local copies. Read this page before changing how a community, a salon or a role is created, listed,
announced or deleted. Deep links, system events and rosters are on the [chat](frontend/modules/chat.md)
and [social-service](services/social-service.md) pages; the key-group rules are on the sibling page of
this area.

## Where the code is

- Client reconcile and prune: `frontend/src/lib/composables/useChannelWorkspaces.svelte.ts` (the
  `ledger.tick`, `addChannelToWorkspace`, `ensureDistributionGroup` calls).
- Client MLS sweeps: `frontend/src/lib/composables/session/sessionConnection.ts`, `discoverMissingGroups`
  in `frontend/src/lib/utils/chat/actions.ts`, `frontend/src/lib/utils/chat/groupSweep.ts`.
- Client creation state: `unsettledDistributionGroups` in `frontend/src/lib/services/BaseMlsService.ts`.
- Server: `apps/social-service/src/channels/channel.service.ts`, `channels.controller.ts`,
  `permissions.ts` (`writePolicyAllows`); the first-publish write is `putGroupInfo` in
  `apps/chat-delivery-service/src/services/messaging.service.ts`.

## Rules

### Data loss and reconciliation

- **A server listing has no authority over anything created after its request went out; date the snapshot
  with a monotonic tick, never a clock.** Because a workspace load spends seconds between asking and
  pruning, and a community created in that window was absent from an answer already in flight and was
  deleted for it. Absent and not-yet-born are different facts. The tick is `ledger.tick`, read before the
  request goes out.
- **Every site that prunes local state captures the local set BEFORE it asks the server.** Because
  capturing early can only spare something (a group that really went away is swept on the next pass),
  while capturing after the await destroys a group created during the fetch, which only the creating
  device holds and cannot be re-fetched. This covers the MLS purge in `discoverMissingGroups` and the sweep
  in `initializeConnection`. Audit the code, not the comment that claims both reads are one instant.
- **Where a fact must be visible before a thing is observable, establish it in that order at the WRITE.**
  Because every reader of a window is then safe, present and future, whereas a discriminating extra
  read in each reader cannot help when the fact it would consult is written by the call that has not run
  yet. In `createNewGroup` (`frontend/src/lib/utils/chat/groupCreation.ts`) the membership is registered BEFORE the local MLS group exists, and the sweeps skip a group named in `frontend/src/lib/utils/chat/groupsInCreation.ts` until the creation finishes.
- **A path that tolerates a partial failure must still refuse to announce the whole as a success.**
  Because the tolerance (one device's Welcome failing is survivable) also swallowed the group's own
  disappearance and the log said `[OK] Group created.` over state that no longer existed. Before
  announcing, assert the claimed thing as a fact (`getLocalGroups().includes(id)`), never as the absence
  of an exception.
- **A refresh that reuses an add-if-absent function must UPDATE, and the update MERGES.** Because
  `addChannelToWorkspace` ignoring a channel already listed kept whatever it was created with (a joined
  administrator saw "join" for ever), while a plain overwrite erases fields the reload does not carry
  (`unreadCount`).
- **"A refresh ran" and "the list is current" are different facts.** Because a loader that conflates them
  empties the sidebar on one dropped request. Fail loudly in state, never by returning stale truth.

### Creating and granting

- **Whatever creates a thing prepares it, because the creator is the first to use it.** Because creating a
  community drops you into its first salon with the composer ready, a public salon seals to the
  community's key group, and a preparation deferred to the next workspace load is missing exactly while
  the object is newest (and it heals, which hides it).
- **A creation is a grant, and every grant announces itself.** Accepting an invite, an admin join, adding
  a member and creating a private salon all write `allowedUsers`, and each publishes `channel.member.joined`
  to the audience after the write (`announceSalonJoined`), so the new member and the creator's other
  devices join the key group. When several paths write one field, the announcement belongs to the field:
  enumerate the writers, not the ones that already announce.
- **Holding a thing is not being allowed to use it: a provisional state is its own state.** Because between
  creating a distribution group and the server's verdict on its first publish the group is in
  `getLocalGroups()` but may be discarded, and `distributionEpochFor` answered "usable". The set
  `unsettledDistributionGroups` names that window and is cleared on every exit; an invariant only a
  comment asserts is disproved by the next concurrent caller.
- **A first-publish election must be decided at every guard, and each guard reports what it MATCHED.**
  Because `ON CONFLICT DO NOTHING` decides only when two INSERTs collide; serialized, the second writer
  reached an UPDATE and was told it won. `putGroupInfo` reads, then guards the write with the same strict
  predicate (`baseEpoch` must be newer) and returns `stored: false` for an equal epoch. An equality accepted
  "just in case" is a claim about who else writes: enumerate the republishers and prove each carries a
  strictly newer value. Enforced by: `apps/chat-delivery-service/src/services/messaging.group-info.spec.ts`
  (equal and stale epochs).

### Governance and controls that destroy

- **Send the DECISION, never the policy.** Because a client holds none of the inputs (roles, permissions)
  a rule needs, handing it the policy buys a second copy with half its arguments missing. `writePolicyAllows`
  is the only definition, read by `writeStandingIn` and by the workspace listing; the client
  reads `viewerCanWrite`. A server rule the client never hears of reads as a broken app (a bare 403).
- **A rule that can change while somebody is looking owes an announcement carrying the DECISION.** Because a
  decision sent only in a listing reaches only whoever loads the community afterwards. One payload cannot
  carry a per-viewer answer, so the audience is split by the answer and each half gets its own verdict;
  absent means UNCHANGED on the receiving side (a rename reuses the event and must not silence a composer).
- **Two edits that commute are sent as the operations they are, never as the state they produce.** Because
  a permission-grid cell is a delta and sending the role's whole list lets the second of two administrators
  toggling different keys erase the first. A whole-state write is honest only when the writer owns the whole
  state; optimistic concurrency would turn two compatible edits into a conflict.
- **Every operation checks what the ACTOR may do, and also what the SYSTEM would be left as.** Because five
  paths removed the last admin, one missing postcondition seen from five sides. Enumerate the sides by asking
  what else writes the table. Enforce it as a REFUSAL wherever possible and add no repair route; where
  refusal is impossible the repair is deterministic, never a heuristic or a clock (see
  [communities](services/social-service-communities.md#a-community-always-has-an-admin-or-it-has-no-members)).
- **A delete is real, and the same at every scope that shares the mechanism.** Because a soft delete that
  keeps ciphertext rows but destroys the key in the same call is a hard delete that lies, and a fix made
  for a community is owed to the salon one level down. Community and salon deletes are both hard (see
  [communities](services/social-service-communities.md#deleting)).
- **Turning a reversible control irreversible means reading what every deployed client says.** Because where
  their wording promised the old meaning the gate is a new argument they do not send (`deleteWorkspace`
  needs `confirmationName`), and where it already promised the new meaning (`deleteChannel`, whose dialog
  says it is definitive) an added argument breaks working clients. A confirmation only the dialog enforces
  is decoration.
- **A link nobody can enumerate is not revocable.** Because one live invite, rotation as the only way to
  mint, and the bounds shown beside the token are what make revocation visible (see
  [invite links](services/social-service-communities.md#invite-links)).
- **A membership write is a column update keyed by the row, never a `save` of the row that was read.** See
  [the rule and its reason](services/social-service.md#a-member-write-updates-columns-never-saves-the-row-it-read).
- **An action mutates state only at its OWN scope.** Because an operation the model cannot express must be
  REFUSED, not approximated with the neighbouring scope's write; `{ success: true }` that removed nothing is
  a lie, and unmanageable is worse than gone.

### Small ones that keep costing

- **Never return a `Channel` entity to a client; project the fields explicitly.** Because the entity carries
  a private salon's roster (`allowedUsers`) and every column the contract does not name (the server-held
  `masterSecret` was one until migration `041_drop_server_channel_keys.sql` dropped it).
- **A conversation opens by publishing to `notifNav` (`frontend/src/lib/stores/notifNav.svelte.ts`).** Because
  `/c/<groupId>` and `/chat/<groupId>` are not routes: `/c/` holds only `join/[token]` and `/chat` is one page.

## See also

- [chat](frontend/modules/chat.md), [chat-channels-and-membership](frontend/modules/chat-channels-and-membership.md)
- [social-service](services/social-service.md), [communities](services/social-service-communities.md)
- [channel-encryption](protocols/channel-encryption.md) (key distribution, Graine)
