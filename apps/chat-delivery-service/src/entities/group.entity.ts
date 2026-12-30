import {
  Check,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
} from 'typeorm';

/** `Group.kind` of every group chat and every 1:1 - the column's default. */
export const GROUP_KIND_CONVERSATION = 'conversation';
/** `Group.kind` of "Mes notes", an account's conversation with itself (migration 056). */
export const GROUP_KIND_SELF = 'self';
/** The values `chk_dm_groups_kind` admits. */
export type GroupKind = typeof GROUP_KIND_CONVERSATION | typeof GROUP_KIND_SELF;

/** Whether `group` is an account's conversation with itself ("Mes notes"). */
export function isSelfConversation(group: Pick<Group, 'kind'> | null | undefined): boolean {
  return group?.kind === GROUP_KIND_SELF;
}

/**
 * Server-side metadata for an MLS group (either a 1-to-1 direct message or a
 * multi-member group chat). This record acts as the authoritative source of truth
 * for the group's current MLS epoch and key rotation state. The actual message
 * history and encrypted payloads are stored elsewhere; this table tracks only
 * the structural/crypto metadata needed to coordinate device membership.
 */
@Entity('dm_groups')
// The two constraints of migration 056, named as it names them, so a `TYPEORM_SYNCHRONIZE` stack
// carries the same "one live notes conversation per account" and the same kind values as
// production - the precedent of `GroupMember`'s `IDX_dm_group_members_user`.
@Index('idx_dm_groups_one_live_self_per_account', ['createdBy'], {
  unique: true,
  where: `"kind" = 'self' AND "deletedAt" IS NULL`,
})
@Check(
  'chk_dm_groups_kind',
  `"kind" IN ('conversation', 'self') AND ("kind" <> 'self' OR ("isGroup" = false AND "distributionWorkspaceId" IS NULL AND "distributionChannelId" IS NULL))`
)
export class Group {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  /** Display name for group chats; null for direct messages. */
  @Column({ nullable: true })
  name?: string;

  /** Media-service ID of the group avatar (raw/public blob, like channel images).
   *  Null for direct messages and for groups without a custom photo. */
  @Column({ type: 'varchar', length: 255, nullable: true, default: null })
  imageMediaId?: string | null;

  /**
   * True when {@link imageMediaId} names an ENCRYPTED attachment (the key travels in an MLS frame,
   * never here); false for a public image an older client set, which stays served until the client
   * floor carries the reader (migration 249, `docs/wiki/protocols/sealed-group-pictures.md`).
   */
  @Column({ type: 'boolean', default: false })
  imageSealed?: boolean;

  /**
   * Server time (ms) dating the picture statement the row names: the queue time of the group frame
   * that carries it. Written only after that frame is delivered and only by a NEWER statement
   * (`writeDatedGroupImage`), the rule devices order by, so the row and the members' picture never
   * name different objects. Null for a picture an older client set. `bigint` reads as a string.
   */
  @Column({ type: 'bigint', nullable: true })
  imageAt?: string | null;

  /**
   * The account that created this group - the authenticated `x-user-id` of `POST mls/groups` in
   * canonical form, never a body field. The creation bootstrap enrols the group's recorded creator
   * (`createdBy`) and nobody else; a group with no recorded creator is bootstrapped by nobody
   * (`MembersController.isCreationBootstrap`, re-read under the seat lock by
   * `writePendingSeats(..., 'creator')`). INTERNAL: never returned to a client.
   *
   * NULL - a group written before migration 042, a key-distribution group, a creation with no
   * authenticated caller - means NOBODY may bootstrap it: refused, never admitted. An erased
   * creator's id is replaced by `[deleted]`, which matches no caller either.
   */
  @Column({ type: 'varchar', length: 255, nullable: true, default: null })
  createdBy?: string | null;

  /** True for multi-member group chats; false for 1-to-1 direct messages and for a self group. */
  @Column({ default: false })
  isGroup: boolean;

  /**
   * What this conversation IS, beyond the `isGroup` flag (migration 056):
   * - `conversation` - a group chat or a 1:1 with a peer, every row written before the column;
   * - `self` - "Mes notes", the account's conversation with itself: its creator's devices are its
   *   only members, `isGroup` is false and it names no peer. One LIVE such row per account, said by
   *   the unique partial index `idx_dm_groups_one_live_self_per_account` on `createdBy`.
   *
   * Returned to the client (the group read and `GET mls/users/:id/groups`), which keys its
   * `conversationType: 'self'` on it and never resolves a peer for such a row.
   */
  @Column({ type: 'varchar', length: 16, default: GROUP_KIND_CONVERSATION })
  kind: GroupKind;

  /**
   * Set when this group is a community's Graine key-distribution group, to the id of that
   * community. Null - overwhelmingly the common case - means an ordinary conversation.
   *
   * Such a group carries SEED material and never a message body, so it must never be presented as
   * a conversation. The single place that decides this is `GET /mls/users/:userId/groups`
   * (`members.controller`), which every client surface is fed from; see
   * `docs/wiki/protocols/channel-encryption.md` for why the exclusion lives there and nowhere else.
   */
  @Column({ type: 'uuid', nullable: true, default: null })
  distributionWorkspaceId?: string | null;

  /**
   * Set when this group is a PRIVATE SALON's Graine key-distribution group, to that salon's id.
   *
   * The sibling of {@link distributionWorkspaceId}, and **exactly one of the two may be set** - a
   * database CHECK says so (migration 018), because a row reachable from two scopes would be served
   * to two different rosters, which is the defect this scope exists to remove. Everything said
   * above about a community's group holds for this one: seeds only, never a conversation, entered
   * by external commit, no `dm_group_members` row.
   *
   * A public salon has none. Its audience is the community, so the community's group already is the
   * right roster and a second group would be the same set of people at a higher commit rate.
   */
  @Column({ type: 'uuid', nullable: true, default: null })
  distributionChannelId?: string | null;

  /** Current MLS epoch number for this group; incremented by every Commit message.
   *  Used by `validateCommit` to gate commits against the expected base epoch. */
  @Column({ default: 0 })
  activeEpoch: number;

  /** Moved by every eviction of anyone from this group, under its seat lock; a seat claim compares
   *  it, so a claim any eviction overtook is refused (`utils/seat-eviction.ts`, migration 036). */
  @Column({ type: 'integer', default: 0 })
  seatGeneration: number;

  /** The `seatGeneration` the current `activeEpoch` began at - written by the advance that created
   *  it, under the seat lock. A departure recorded at a LATER generation happened after every commit
   *  that can still land at this epoch was built on it, so such a commit enrols nobody who departed
   *  (`enrolAdmittedPeople`, migration 039). 0 for an epoch that began before the column existed. */
  @Column({ type: 'integer', default: 0 })
  epochSeatGeneration: number;

  /** Soft-delete timestamp. Null = active. Set on explicit deletion.
   *  The row is intentionally kept as a tombstone so devices can detect the transition. */
  @Column({ type: 'timestamp', nullable: true, default: null })
  deletedAt?: Date | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
