import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
  Unique,
} from 'typeorm';

/**
 * Lifecycle state of a single device's membership in an MLS group.
 *
 * - `pending` : the device has not yet processed a Welcome for this group.
 * - `active`  : the device has processed its Welcome and is in sync.
 */
export type DeviceGroupStatus = 'pending' | 'active';

/**
 * Tracks one device's membership in one MLS group. One row per (deviceId, groupId) pair.
 *
 * This table has three distinct roles:
 *
 * 1. **Routing cache source** - `messaging.service` queries `status='active'` rows to
 *    repopulate the Redis `group:members:{groupId}` set when the cache is empty (service
 *    restart, TTL expiry). The gateway reads that Redis set to forward messages and
 *    `welcome_request` frames to online devices.
 *
 * 2. **Invitation state machine** - `status` HAS EXACTLY TWO WRITERS, ONE PER DIRECTION, AND EACH
 *    OWNS THE SIDE OF THE REDIS ROUTING SET THAT MATCHES IT: `activateDeviceMembership` writes
 *    `active` and the `sadd`, `deactivateDeviceMembership` writes `pending` and the `srem`. Both
 *    sentences were here as assertions and BOTH WERE FALSE until 2026-09-13. Two other paths wrote
 *    `active` - the foreground status endpoint, which wrote no routing set at all, and group
 *    creation, which asked for no addressability. Four wrote `pending`, and two of those four
 *    called no `srem`, so a demoted device stayed reachable and ELECTABLE to answer a
 *    `welcome_request` for a group it could no longer open - for the fourteen days it takes the
 *    stale-pending cron to delete the row, because nothing reconciles an extra entry away. The
 *    tables of what each set disagreed on are on the two methods themselves.
 *
 *    Two paths still INSERT a `pending` row and are not demotions: `registerDevice` and
 *    `addGroupMember` enrol a device that has never been in this group's tree, so there is nothing
 *    to remove from a routing set it was never in, and `orIgnore` leaves an existing `active` row
 *    alone. `sendWelcome` likewise only guarantees the row exists and never touches an existing
 *    one: it does not promote, it does not clear `kickedAt`, and it must never demote - it wrote `'pending'` unconditionally until 2026-09-12,
 *    which knocked already-active devices out of the fan-out. `invitations.controller` exposes the
 *    pending list to clients.
 *
 * 3. **Device lifecycle cleanup** - When a device is deleted, ALL its rows here are
 *    removed, which removes it from every group's routing set. This is intentional, but
 *    it means a group can end up with zero `active` entries even though users still
 *    belong to it via `dm_group_members` (user-level). Do NOT use this table as the
 *    authoritative source for "who is a member" - use `dm_group_members` for that.
 */
@Entity('dm_device_group_memberships')
@Unique(['deviceId', 'groupId'])
@Index(['userId', 'groupId'])
@Index(['groupId', 'status'])
export class DeviceGroupMembership {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  /** Owner of the device - used for bulk queries across all devices of one user. */
  @Column({ type: 'varchar', length: 255 })
  userId: string;

  /** Opaque client-generated device identifier. */
  @Column()
  deviceId: string;

  /** The MLS group this membership record refers to. */
  @Column({ type: 'uuid' })
  groupId: string;

  /** Current membership state: `pending` until the device processes its Welcome, then `active`. */
  @Column({
    type: 'enum',
    enum: ['pending', 'active'],
    default: 'pending',
  })
  status: DeviceGroupStatus;

  /**
   * When a member reset this row by KICKING the device's leaf out of the MLS tree, or `null` when
   * the row's `pending` state has any other origin.
   *
   * IT IS NOT A SECOND `updatedAt`, AND THAT DISTINCTION IS THE WHOLE POINT. `updatedAt` answers
   * "when did this row last change" - it moves for every write, so inferring a kick from it would
   * read an invitation, a Welcome queue and a demotion as the same event. This column answers
   * exactly one question: *is this row waiting on a re-add that a kick promised?*
   *
   * WHAT IT SEPARATES. A `pending` row with no queued Welcome has two opposite causes with identical
   * footprints: a device `addMembersBulk` skipped for an invalid KeyPackage (never in the tree - the
   * fix is in the inviter), and a device whose stale leaf was removed and whose re-add then threw
   * (it WAS in the tree - the fix is wherever the Add failed, and nothing reported it, the failure
   * being swallowed on a phone). `reportStrandedDeviceMemberships` could name the population and not
   * the cause; this is the evidence it was missing.
   *
   * WRITTEN BY THE EVENTS THAT CHANGE THE ANSWER, and by nothing else. It reaches this column
   * through `deactivateDeviceMembership`'s `removedFromTreeAt`, which every demotion must answer:
   * an instant from the kick endpoint (`kickStaleDevice`), the only thing
   * that resets a live membership, and `null` from the cron and the self-reported demotion, neither
   * of which removed anything. `null` LEAVES THE COLUMN AS IT STANDS rather than clearing it - a
   * demotion is a step towards cleanup and promises no Add, so a row demoted after a kick is still
   * a row a kick left behind. Cleared when an accepted commit ADMITS the device - the proof the
   * re-add landed - and by the one path that marks it `active`. Never by a Welcome (2026-10-22): a
   * Welcome is bytes, not an Add, and a kicked device is refused at the commit gate until answered.
   */
  @Column({ type: 'timestamptz', nullable: true })
  kickedAt: Date | null;

  /**
   * When this row entered `pending`, written by the TRANSITION and by nothing else.
   *
   * **IT IS NOT `updatedAt`, AND THAT IS THE WHOLE POINT** - the same distinction {@link kickedAt}
   * makes one column up, and the same one `detectStaleDevices` carries as a rule: `updatedAt` is a
   * TypeORM `@UpdateDateColumn`, so it answers "when was this row last WRITTEN", and the writers
   * are OTHER people's clients - a Welcome being queued, a peer confirming an invitation, the
   * commit-path activation. WP-GHOST-1 refuted that premise on this very table when nine devices
   * that no longer existed were kept `active` for ever by somebody else's four-second sync burst.
   *
   * **BOTH SEAT CLOCKS READ IT ANYWAY UNTIL 2026-09-14.** `cleanupStalePendingInvitations` and
   * `reportStrandedDeviceMemberships` each asked how long a seat had been waiting and each read
   * `updatedAt` for the answer. Measured on production that day: 91 pending seats, the 14-day purge
   * holding 90 of them inside its window, and ONE created 32 days earlier whose `updatedAt` was two
   * days old. Its grace window had been reset by a write it had no part in, and nothing in the
   * schema could ever let it expire.
   *
   * **WRITTEN IN TWO PLACES, NEITHER OF WHICH A CALL SITE CAN FORGET.** The column defaults to
   * `now()` in the database, so every insert carries it whichever of the five creation paths made
   * the row - or a sixth added later. `deactivateDeviceMembership` sets it explicitly, which is
   * what gives a device demoted from `active` the fresh grace window the purge always intended it
   * to have. Nothing else touches it, so it means one thing.
   *
   * Only read while `status` is `pending`; on an `active` row it is the instant of the last
   * demotion or of the insert, and answers no question anybody asks.
   */
  @Column({ type: 'timestamptz', default: () => 'now()' })
  pendingSince: Date;

  /**
   * Why the inviter's `addMembersBulk` SKIPPED this seat's KeyPackage, as the closed wire name the
   * client classified from the openmls error VARIANT (`SkippedKeyPackageReason`, the allowlist in
   * `utils/skipped-key-package-reason.ts`), or `null` when nothing was reported.
   *
   * `reportStrandedDeviceMemberships` named a seat with no Welcome and could not say why; the cause
   * lived only in the inviter's console. WRITTEN ONLY by `POST mls/invitations/skipped`, and only on
   * a `pending` row; cleared by EVERY writer that moves the seat past the Add it described (the promotion, the
   * commit's admit and its Welcome seat, the activation, and the demotion), because a reason answers the Add
   * that refused it and means nothing about the next. A seat that never had a report stays `null`:
   * the report's `unreported` bucket, which is itself a measurement.
   */
  @Column({ type: 'varchar', length: 40, nullable: true, default: null })
  skippedReason: string | null;

  /**
   * When this seat's device last ASKED for its admission as a FURTHER DEVICE of a member (its served
   * tree holds a leaf of its account and none of its own; the ask carries `selfJoinIfNobody`), or
   * `null` when it never did.
   *
   * `reportStrandedDeviceMemberships` could not tell a further device waiting for a member's device to
   * come online from a stranded one: both are a `pending` seat with no Welcome, no add in flight and no
   * admission. The device knows which it is, so it says so on its ask and the report counts the waiting
   * apart (`furtherDevicesAwaiting`), leaving the remainder readable as defects. WRITTEN ONLY by that
   * ask, on a `pending` row; cleared by every writer that moves the seat past the wait (the promotion,
   * the commit's admit and its Welcome seat, the activation, the demotion). A KICKED seat is never
   * counted apart (`kickedAt` keeps it a defect whatever it asked).
   */
  @Column({ type: 'timestamptz', nullable: true, default: null })
  furtherDeviceAskedAt: Date | null;

  /**
   * When the server last answered this seat's device "join by yourself" (the D1 one-door answer), or
   * `null` when no self-join is pending on the seat. While it is set the seat is in no pending list
   * and the commit gate refuses an Add of it, so a member's Add and the device's external commit are
   * never both built. Cleared by every writer that moves the seat past the wait, and by the
   * device's next ask that takes another door.
   */
  @Column({ type: 'timestamptz', nullable: true, default: null })
  selfJoinClaimedAt: Date | null;

  /**
   * The MLS epoch a queued Welcome admits this device at, while it is still `pending`.
   *
   * **WHY A PENDING DEVICE IS A RECIPIENT AT ALL (user, 2026-09-28).** A device added while its
   * phone was dead stays `pending` until its own join says otherwise, and every frame sent in
   * between used to skip it - a time-windowed replay at activation (DF2) then re-sent what it could
   * find. That replay is deleted: a device holding this column is queued every frame sealed at or
   * after this epoch, at SEND time, like any member, and so is pushed like one. Frames sealed
   * before it are the ones it can never open (a member lagging one commit behind), and the frame's
   * own clear header says which is which (`mlsFrameEpoch`).
   *
   * **WRITTEN BY `sendWelcome` ONLY, and read as the server's `activeEpoch` at that moment.** Both
   * add flows have the adder's commit ACCEPTED before its Welcome is sent (`runCommitTransaction`,
   * `send-welcome-and-commit`), so the counter already names the epoch the Welcome creates. Cleared
   * by every transition - `activateDeviceMembership` (the device is a member; `active` routes it)
   * and `deactivateDeviceMembership` (a demoted device needs a NEW Welcome before it can read).
   */
  @Column({ type: 'integer', nullable: true, default: null })
  admittedAtEpoch: number | null;

  /**
   * The base epoch of the commit that last ADMITTED this device - the floor of what
   * `GET mls/commits/:groupId/accepted-at` answers it (`commitFloorOf`): the time of that commit and
   * of every later one, never of an older one. A member is not handed the group's past (user,
   * 2026-10-21), and the acceptance time of a commit made before they came in is that past.
   *
   * WHY A COLUMN AND NOT A CLOCK (owner, 2026-11-02). The floor was read as "the last commit accepted
   * at or before the arrival", and every arrival record could predate the admission: a group
   * conversation's stretch `joinedAt` is written by the enrolment BEFORE the Add, so the floor landed
   * one commit early; a key-group device kicked and re-added keeps its row and its `createdAt`, so it
   * was answered the commits made while it was out. The commit gate KNOWS the admission - it is the
   * commit it is accepting - so it writes it here, with the advance, on EVERY admission: a member's
   * Add (`admits`, and the target of the Welcome it carries), an external join (the committer's own
   * commit), and the group's creation (0: nothing precedes the creator). Unlike
   * {@link admittedAtEpoch} it is never cleared by a transition: an active member keeps its floor.
   *
   * NULL MEANS NO ADMISSION IS RECORDED, and the floor never reads it as "no floor". A KICK clears
   * it (`deactivateDeviceMembership` with `removedFromTreeAt`): the seat is refused until the Add
   * that answers the kick records a new one. A demotion with no kick (the stale-device cron, a
   * self-report) leaves it, since the leaf stays in the tree. An ACTIVE seat found NULL (admitted by
   * a path that did not record it) is floored at the group's current epoch by its first ask and
   * written once (`commitFloorOf`, {@link admissionInferred}); a PENDING one is never inferred - it
   * may not be admitted yet - and is refused until a commit admits it. Rows from before migration 044
   * were backfilled by it with the same rule (refuse rather than leak).
   */
  @Column({ type: 'integer', nullable: true, default: null })
  admittedByBaseEpoch: number | null;

  /**
   * `true` when {@link admittedByBaseEpoch} is NOT an admission but a floor INFERRED where none was
   * recorded: the group's epoch at migration 044's backfill, or at the first ask that found the seat
   * with none. Read only to say, in a refusal's log line, which floor refused - an inferred floor
   * refuses commits the device may really have been admitted before, and a reader of that line must
   * know it is not the admission. Cleared by every recorded admission.
   */
  @Column({ type: 'boolean', default: false })
  admissionInferred: boolean;

  /**
   * When a commit admitted this device into the group - the evidence `withheldWindows` reads a
   * person's ARRIVAL from (their earliest row), so a newcomer is withheld everything before it.
   *
   * The insert's instant for every row but one kind: an invitation link writes `pending` rows when
   * the person ASKS, before any member admitted them, and the member's Add that answers the ask
   * re-dates them to its own transaction (`dateArrivalAtAdmission`, user 2026-10-21: "added =
   * arrived"). Never written otherwise.
   */
  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
