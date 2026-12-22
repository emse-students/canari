import { ConflictException, ForbiddenException, Logger } from '@nestjs/common';
import { RefusalCode, refusalBody } from './refusal-codes';
import { In, IsNull, Not, type EntityManager, type Repository } from 'typeorm';
import { DeviceGroupMembership } from '../entities/device-group-membership.entity';
import { GroupMember, isGroupUuid } from '../entities/group-member.entity';
import { GroupMembershipInterval } from '../entities/group-membership-interval.entity';
import { QueuedMessage } from '../entities/queued-message.entity';
import { Group } from '../entities/group.entity';
import { canonicalUserId } from './sanitize';
import { recordSeatRemoval } from './group-endings';
import { selfConversationUnawareDevices } from './self-conversation';
import { RepeatCounter, cutUserId } from './log-repeat';
import {
  bumpSeatGeneration,
  heldKeyPackages,
  recordSeatEviction,
  takeSeatLock,
  takeSharedSeatLock,
  withSeatLock,
} from './seat-eviction';

const seatsLogger = new Logger('GroupMembership');

const logger = new Logger('GroupMembership');

/**
 * Enrols a user into a group at the user level, and leaves an enrolment that already exists
 * EXACTLY as it is.
 *
 * Two endpoints put rows into `dm_group_members` - `POST mls/groups/:groupId/members` and the
 * invitation-link join - and until 2026-09-16 they disagreed about what a second call means. The
 * invitation path ignored the conflict; the add path rewrote `joinedAt` on every call. That column
 * is a `@CreateDateColumn`, so the disagreement was not cosmetic: it decided whether the table can
 * answer "when did this person arrive" at all.
 *
 * It could not. `processBulkAddition` calls `registerMember` for the CALLER before adding anybody,
 * so every invitation a member sent moved their own arrival forward. Measured on the production
 * group of 2026-09-16: the group was created at 14:17 and NOT ONE of its 31 rows was dated 14:17,
 * while the account that ran the invitations carried 14:25:12 - six seconds before the batch of six
 * it was in the middle of adding. An investigation read that as the adder having no membership for
 * the first five minutes of a group it was committing adds to, which never happened.
 *
 * So the conflict is ignored here, for both callers, and `joinedAt` means the one thing its type
 * says it means. A re-admitted member starts again because `removeGroupMember` DELETES the row -
 * the arrival is re-created, never refreshed in place.
 *
 * **IT ALSO OPENS THE MEMBERSHIP INTERVAL** (user, 2026-10-14: a Remove holds against a later
 * re-add). The partial unique index allows one open interval per person and group, so the insert
 * ignores a conflict exactly as the membership row does: a second enrolment changes nothing, and an
 * enrolment that finds its row but no open interval - a crash between the two statements on a
 * caller with no transaction - opens one now rather than leaving the person outside every interval.
 *
 * **BOTH INSTANTS OF AN INTERVAL COME FROM THIS PROCESS'S CLOCK** (`new Date()`), because that is
 * the clock `sendMessage` stamps `queued_message.createdAt` with - the server time a window is
 * compared against. The database's `now()` is a different clock; the two agree only by accident.
 * Every column is `timestamp WITHOUT time zone`, so the stated invariant is that this container
 * runs in UTC (measured on production 2026-10-14, as is Postgres) - see history-reconciliation. It
 * is ASSERTED at every boot, at ERROR, by `checkDatabaseClockAgreement` (`utils/clock-agreement.ts`):
 * this function, which compares a `new Date()` against a `now()`-dated device row, is the other
 * instance it guards.
 *
 * **AND IT RECORDS AN ADMISSION THAT PRECEDED IT** (review of #2226). When a device row of this
 * person in this group is older than the enrolment - a commit admitted an invitee who came online
 * later - its instant goes on the interval as `admittedAt`, so the arrival no longer lives only in
 * a row that revoking the device deletes. It is read BEFORE the insert and written with it, so an
 * interval that already exists is left alone with whatever it recorded. A device revoked between
 * its admission and the enrolment is not recorded: the arrival is then the enrolment, later, which
 * costs that person history and hands nobody anything.
 *
 * **ONLY A ROW YOUNGER THAN THE PERSON'S LAST DEPARTURE COUNTS** (review of #2254). A removal deletes
 * the device rows, then closes the interval in a separate transaction, and a `registerDevice`
 * running in between can leave a pending row from the PREVIOUS membership. Taken as the re-add's
 * admission, it would date the new stretch from before the removal, and `for` would again answer
 * for people added while the person was out. So the read is bounded by the latest `leftAt`.
 *
 * **TWO CLOCKS AGAIN.** The device row's instant is the database's, `joinedAt` and `leftAt` are this
 * process's. A database clock running AHEAD makes a genuine earlier admission look no earlier than
 * the enrolment, and nothing is recorded - the arrival is then the enrolment, later: history lost,
 * nothing handed out. The same skew can make a row written just after a departure read as before
 * it, with the same outcome.
 *
 * @param manager Entity manager to run on - pass the transaction's manager where one is open, so
 *                the enrolment commits with the device memberships beside it.
 * @param groupId Group being joined.
 * @param userId Person joining. A row already present is left untouched.
 * @param opts.awaitingAdmission the seat waits for a member's Add (`GroupMember.awaitingAdmission`):
 *        the invitation link's acceptance alone passes it. Written on a NEW row only - an existing
 *        enrolment keeps what it said, like every other column.
 */
export async function ensureGroupMember(
  manager: EntityManager,
  groupId: string,
  userId: string,
  opts: { awaitingAdmission?: boolean } = {}
): Promise<void> {
  await manager
    .createQueryBuilder()
    .insert()
    .into(GroupMember)
    .values({
      groupId,
      userId,
      awaitingAdmission: opts.awaitingAdmission === true,
    })
    .orIgnore()
    .execute();
  const joinedAt = new Date();
  // Only a row of THIS stretch may stand for its admission: one older than the person's last
  // departure belongs to a previous membership (see the docstring).
  const previous = await manager
    .getRepository(GroupMembershipInterval)
    .createQueryBuilder('i')
    .select('MAX(i.leftAt)', 'lastLeftAt')
    .where('i.groupId = :groupId', { groupId })
    .andWhere('i.userId = :userId', { userId })
    .getRawOne<{ lastLeftAt: Date | string | null }>();
  const lastLeftAt = previous?.lastLeftAt ? new Date(previous.lastLeftAt) : null;
  const deviceQuery = manager
    .getRepository(DeviceGroupMembership)
    .createQueryBuilder('d')
    .select('MIN(d.createdAt)', 'firstDeviceAt')
    .where('d.groupId = :groupId', { groupId })
    .andWhere('d.userId = :userId', { userId });
  if (lastLeftAt) deviceQuery.andWhere('d.createdAt > :lastLeftAt', { lastLeftAt });
  const earliest = await deviceQuery.getRawOne<{ firstDeviceAt: Date | string | null }>();
  const firstDeviceAt = earliest?.firstDeviceAt ? new Date(earliest.firstDeviceAt) : null;
  const admittedAt =
    firstDeviceAt && firstDeviceAt.getTime() < joinedAt.getTime() ? firstDeviceAt : null;
  const opened = await manager
    .createQueryBuilder()
    .insert()
    .into(GroupMembershipInterval)
    .values({ groupId, userId, joinedAt, leftAt: null, admittedAt })
    .orIgnore()
    .returning(['id'])
    .execute();
  if (admittedAt && ((opened.raw as unknown[] | undefined) ?? []).length > 0) {
    logger.debug(
      `[GROUP_ENROL] group=${groupId.slice(0, 8)} user=${userId.slice(0, 8)} admitted ${joinedAt.getTime() - admittedAt.getTime()} ms before enrolment - arrival recorded on the interval`
    );
  }
}

/**
 * What {@link writePendingSeats} did: the seats written, or why none was. `not_admitted` only for a
 * caller that asked for an admitted seat (`requireAdmitted`): the roster row awaits a member's
 * admission. `roster_taken` and `not_creator` only for a `'creator'` enrolment, and nothing was
 * written: someone else is already on the roster, or the group's recorded creator (`Group.createdBy`)
 * is not this person - none recorded included.
 */
export type PendingSeatsOutcome =
  | 'written'
  | 'group_gone'
  | 'not_on_roster'
  | 'not_admitted'
  | 'roster_taken'
  | 'not_creator';

/**
 * Writes `pending` device memberships for `deviceIds` of `userId` in `groupId` - the seats a member
 * then fulfils with an Add and a Welcome - UNDER THE GROUP'S SEAT LOCK, against a re-read made
 * under it.
 *
 * A pending seat read off an unlocked roster could be written after a removal or a group's end
 * had already run, for a person no longer in it. Under the lock (shared: writers of seats never
 * wait for each other, an eviction takes it exclusive) the group row and the roster row are read
 * in the one order (`utils/seat-eviction.ts`), so a removal either ran before - and the roster
 * read finds no row - or waits, then deletes what this wrote.
 *
 * @param enrol how the roster row is written, in the same transaction ({@link ensureGroupMember}):
 *   `'awaiting_admission'` for an invite acceptance - a seat AWAITING A MEMBER'S ADMISSION, since no
 *   member chose this person, the link did (`GroupMember.awaitingAdmission`); `'creator'` for a
 *   group's creator enrolling itself into its empty roster (`MembersController.addGroupMember`),
 *   admitted - and ONLY for the group's recorded creator (`Group.createdBy`, else `not_creator`) while
 *   the roster is empty, both re-read here under the seat lock taken EXCLUSIVE:
 *   the route's own "empty roster" read is unlocked, so two callers who both read it empty were both
 *   enrolled admitted (review of #2585). Exclusive, two creators run one after the other, and the
 *   second finds the first's committed row and gets `roster_taken`. The caller's own row does not
 *   count: a creator's retry stays the no-op it was; false for a device registration, which writes seats only where its owner is ALREADY
 *   on the roster.
 * @param opts.requireAdmitted (with `enrol` false) the owner's roster row must also be ADMITTED - not
 *   awaiting a member: the member-add route, which writes the device seats of a person an accepted
 *   commit admitted and never admits anyone itself (`MembersController.addGroupMember`). Read under
 *   the same lock and row lock as the roster row, so a Decline (which takes the seat lock exclusive)
 *   is wholly before this read or waits for this transaction.
 * @param manager a NON-transactional manager - this opens the transaction itself.
 */
export async function writePendingSeats(
  manager: EntityManager,
  groupId: string,
  userId: string,
  deviceIds: readonly string[],
  enrol: false | 'awaiting_admission' | 'creator',
  opts: { requireAdmitted?: boolean } = {}
): Promise<PendingSeatsOutcome> {
  return manager.transaction(async (m) => {
    // A creator decides who the group's first member is: exclusive, so no second creator reads the
    // roster empty beside it. Every other writer only adds seats beside an existing one: shared.
    if (enrol === 'creator') await takeSeatLock(m, groupId);
    else await takeSharedSeatLock(m, groupId);
    const [group] = await m.getRepository(Group).find({
      where: { id: groupId },
      select: { id: true, deletedAt: true, createdBy: true, kind: true },
      lock: { mode: 'pessimistic_read' },
    });
    if (!group || group.deletedAt) return 'group_gone';
    if (enrol === 'creator') {
      // THE CREATOR ALONE, read here under the lock as the roster is. The creation bootstrap enrols
      // the group's recorded creator (`createdBy`) and nobody else; a group with no recorded creator
      // is bootstrapped by nobody. Compared in canonical form ({@link canonicalUserId}).
      if (!group.createdBy || group.createdBy !== canonicalUserId(userId)) {
        seatsLogger.warn(
          `[PENDING_SEATS] REFUSED not_creator group=${groupId} user=${cutUserId(userId)} ` +
            `creator=${group.createdBy ? cutUserId(group.createdBy) : 'none'} - nothing written`
        );
        return 'not_creator';
      }
      const other = await m.getRepository(GroupMember).findOne({
        where: { groupId, userId: Not(userId) },
        select: { id: true, userId: true },
      });
      if (other) {
        seatsLogger.warn(
          `[PENDING_SEATS] REFUSED roster_taken group=${groupId} user=${cutUserId(userId)} ` +
            `- enrolling as the creator, but ${cutUserId(other.userId)} is already on the roster; nothing written`
        );
        return 'roster_taken';
      }
    }
    if (enrol) {
      await ensureGroupMember(m, groupId, userId, {
        awaitingAdmission: enrol === 'awaiting_admission',
      });
    } else {
      const seat = await m.getRepository(GroupMember).findOne({
        where: { groupId, userId },
        lock: { mode: 'pessimistic_read' },
      });
      if (!seat) return 'not_on_roster';
      if (opts.requireAdmitted === true && seat.awaitingAdmission === true) return 'not_admitted';
    }
    // Each row only beside its device's key package, read `FOR SHARE` under the lock
    // ({@link heldKeyPackages}): a device of an account being erased gets none.
    const keyed = await heldKeyPackages(
      m,
      deviceIds.map((deviceId) => ({ userId, deviceId }))
    );
    const keyedIds = deviceIds.filter((deviceId) => keyed.has(`${userId}:${deviceId}`));
    if (keyedIds.length < deviceIds.length) {
      seatsLogger.warn(
        `[PENDING_SEATS] group=${groupId} user=${userId.slice(0, 8)} ` +
          `${deviceIds.length - keyedIds.length} device(s) NOT seated - no key package under the ` +
          `seat lock (the account or device is being erased)`
      );
    }
    // A SELF GROUP SEATS ONLY A DEVICE WHOSE BUILD KNOWS IT (`selfConversationUnawareDevices`): a seat
    // is what raises the Add and the Welcome, and an older build Welcomed into "Mes notes" reads it as
    // a group it may delete. Expected, not a fault - the device is seated once it updates and
    // re-registers - so said as a plain line.
    const unaware = new Set(
      (
        await selfConversationUnawareDevices(
          m,
          group,
          keyedIds.map((deviceId) => ({ userId, deviceId }))
        )
      ).map((d) => d.deviceId)
    );
    if (unaware.size > 0) {
      seatsLogger.log(
        `[PENDING_SEATS] group=${groupId} user=${cutUserId(userId)} ${unaware.size} device(s) NOT ` +
          `seated in a self group - their build does not state the "Mes notes" capability`
      );
    }
    const writable = keyedIds.filter((deviceId) => !unaware.has(deviceId));
    if (writable.length > 0) {
      await m
        .createQueryBuilder()
        .insert()
        .into(DeviceGroupMembership)
        .values(
          writable.map((deviceId) => ({ userId, deviceId, groupId, status: 'pending' as const }))
        )
        .orIgnore()
        .execute();
    }
    return 'written';
  });
}

/**
 * Who a departure takes out: a person (`userId`), narrowed to one device and/or one group. An
 * omitted field widens the scope to every device or every group of that person - never further.
 */
export interface DepartureScope {
  userId: string;
  deviceId?: string;
  groupId?: string;
}

/** `value` as an id, or a throw naming the field: never an empty, blank or absent one. */
function requireId(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`endDeviceMemberships: ${field} must be a non-empty id`);
  }
  return value;
}

/**
 * Ends the device memberships a departure names and deletes, in the SAME transaction, what is
 * still queued for those devices: the Welcomes always (`'welcomes'`), or the whole queue of that
 * scope when the departure takes everything (`'all'`: an eviction, a revoked device, an erased
 * account).
 *
 * THE ONE IMPLEMENTATION FOR EVERY PATH THAT ENDS A DEVICE'S MEMBERSHIP. A device pulls its queue
 * whatever the roster says (`fetchMessages`), so a Welcome left behind lets a device that is out
 * enter the epoch the Welcome was built for, and read what members seal there until a commit
 * removes its leaf - which a self-leave never makes. Each path deleted its own rows, and the
 * Welcome was the row none of them named.
 *
 * NOT for a membership put back to `pending` (a kick, `deactivateDeviceMembership`) or a pending
 * seat the cron purges while the person stays on the roster: a Welcome queued there IS the Add the
 * device is owed.
 *
 * @param manager pass the transaction's manager, so the rows and the queue go together.
 * @param rows `'not-active'` ends only rows that are not `active` (a member ending another user's
 *        pending invitation); the queue is deleted all the same, so a caller that refuses an
 *        active row it finds left behind throws and lets the transaction's rollback restore it.
 *        The statement order is unchanged either way.
 * @returns how many device rows and queued rows were deleted, for the caller's log line.
 */
export async function endDeviceMemberships(
  manager: EntityManager,
  scope: DepartureScope,
  queue: 'welcomes' | 'all',
  rows: 'any' | 'not-active' = 'any'
): Promise<{ memberships: number; queued: number }> {
  // A DELETE IS ONLY AS NARROW AS ITS FILTER, so every column the caller names must be a real id.
  // An absent `userId`, or a named `deviceId`/`groupId` that is empty, undefined or null, is a
  // caller's bug - refused here, before any statement exists, rather than handed to a builder that
  // might drop the column and delete other people's rows.
  const userId = requireId(scope.userId, 'userId');
  const deviceId = 'deviceId' in scope ? requireId(scope.deviceId, 'deviceId') : undefined;
  const groupId = 'groupId' in scope ? requireId(scope.groupId, 'groupId') : undefined;
  const narrowing = {
    ...(deviceId !== undefined ? { deviceId } : {}),
    ...(groupId !== undefined ? { groupId } : {}),
  };
  // The queue, then the device rows: the one delete order (`utils/seat-eviction.ts`).
  const queued = await manager.getRepository(QueuedMessage).delete({
    recipientId: userId,
    ...narrowing,
    ...(queue === 'welcomes' ? { isWelcome: true } : {}),
  });
  const memberships = await manager
    .getRepository(DeviceGroupMembership)
    .delete({ userId, ...narrowing, ...(rows === 'not-active' ? { status: Not('active') } : {}) });
  return { memberships: memberships.affected ?? 0, queued: queued.affected ?? 0 };
}

/**
 * Ends a user's membership of a group: deletes the `dm_group_members` row and closes the open
 * interval, in whatever transaction `manager` carries.
 *
 * The two writes are one fact - "this person is out from now" - so a caller passes a
 * transactional manager and they commit together. The live row keeps its hard-delete semantics
 * (every membership guard reads its absence); the interval is what remembers that it existed.
 *
 * @returns how many membership rows and open intervals were affected, for the caller's log line.
 *          `closed: 0` with `deleted: 1` is a member enrolled before migration 030 by a writer that
 *          was still running old code - the caller reports it.
 */
export async function endGroupMembership(
  manager: EntityManager,
  groupId: string,
  userId: string
): Promise<{ deleted: number; closed: number }> {
  // The ending is recorded while the roster row still says who was admitted (the endings feed).
  await recordSeatRemoval(manager, groupId, userId);
  const del = await manager.getRepository(GroupMember).delete({ groupId, userId });
  // THE GENERATION THIS REMOVAL MOVED THE GROUP TO (its caller bumped it first, under the seat lock):
  // the counter an Add built before this departure is ordered by (`Group.epochSeatGeneration`).
  const [row] = (await manager.query(`SELECT "seatGeneration" FROM dm_groups WHERE id = $1`, [
    groupId,
  ])) as Array<{ seatGeneration: number | string }>;
  const upd = await manager.getRepository(GroupMembershipInterval).update(
    { groupId, userId, leftAt: IsNull() },
    {
      leftAt: new Date(),
      leftAtSeatGeneration: row ? Number(row.seatGeneration) : null,
    }
  );
  return { deleted: del.affected ?? 0, closed: upd.affected ?? 0 };
}

/** What {@link withdrawAwaitingSeat} found, and did. */
export type AwaitingSeatWithdrawal =
  /** The seat still awaited a member: its roster row, device rows, Welcomes and interval are gone. */
  | 'withdrawn'
  /**
   * A member's Add answered first: the flag is lifted AND the server holds the trace of that Add
   * ({@link holdsAdmissionTrace}). Nothing was touched.
   */
  | 'already-admitted'
  /**
   * The seat never awaited a member and no Add of the person is on record: not an invitation-link
   * ask at all - a seat written before migration 038 (which defaults every row to `false`), or a
   * person whose leaves are all gone while their seat stands (a skipped key package, a revoked only
   * device swept, an evicted only leaf). Nothing was touched; a member's Decline of such a seat is
   * {@link declineSeat}'s, which needs the epoch the member read the tree at.
   */
  | 'not-awaiting'
  /** No roster row: answered or withdrawn before. */
  | 'gone';

/**
 * WITHDRAWS A SEAT THAT IS STILL AWAITING A MEMBER'S ADMISSION (`GroupMember.awaitingAdmission`):
 * a member's Decline, or the expiry of an ask nobody answered. Guarded on the flag, read `FOR UPDATE`
 * in `m`, which MUST hold the group's seat lock - so a member's Add (which lifts the flag in the
 * commit's transaction, under the same lock) is wholly before, and this answers `already-admitted`
 * and touches nothing, or wholly after, and finds no seat to Welcome into.
 *
 * NOT A REMOVAL. The person was never in: no exclusion interval is closed - the interval the link
 * opened is DELETED, so a later admission does not read a past stretch that never was - and no
 * commit is owed.
 *
 * A DECLINE IS A DEPARTURE THE COMMIT GATE MUST STILL SEE (review of #2419). It makes no commit, so
 * an Add a member built while the ask was open can land afterwards at the same epoch, and the gate's
 * enrolment would undo the Decline. So a `declined` withdrawal moves the group's seat generation
 * ({@link bumpSeatGeneration}) and records the generation it moved to in the person's
 * `dm_seat_evictions` row (`declinedAtSeatGeneration`), the counter `enrolAdmittedPeople` orders a
 * departure against the commit's base epoch by - never a clock. The deleted interval cannot carry
 * it: a closed one would read as a gap and withhold its span from every history answer.
 *
 * AN EXPIRY RECORDS NOTHING: it is no member's decision, only the absence of one, and a member's Add
 * built while the ask was open IS the answer it waited for - refusing that Add because a timer ran
 * would let a clock decide an admission.
 *
 * The one order of `utils/seat-eviction.ts`: the `dm_groups` row (the bump), the roster row and its
 * interval, the queued Welcomes, the device rows, `dm_seat_evictions` last.
 *
 * @returns the outcome, and the seat's id (`askId`, the identity every member's screen settles the
 *   ask by - `utils/join-ask-announce.ts`), or `null` when there was no seat.
 */
export async function withdrawAwaitingSeat(
  m: EntityManager,
  groupId: string,
  userId: string,
  cause: 'declined' | 'expired'
): Promise<{ outcome: AwaitingSeatWithdrawal; askId: string | null }> {
  const seat = await m.getRepository(GroupMember).findOne({
    where: { groupId, userId },
    select: { id: true, awaitingAdmission: true },
    lock: { mode: 'pessimistic_write' },
  });
  if (!seat) return { outcome: 'gone', askId: null };
  if (!seat.awaitingAdmission) {
    const admitted = await holdsAdmissionTrace(m, groupId, userId);
    return { outcome: admitted ? 'already-admitted' : 'not-awaiting', askId: seat.id };
  }
  if (cause === 'declined') await bumpSeatGeneration(m, groupId);
  await m.getRepository(GroupMember).delete({ groupId, userId });
  await m.getRepository(GroupMembershipInterval).delete({ groupId, userId, leftAt: IsNull() });
  await endDeviceMemberships(m, { userId, groupId }, 'welcomes');
  if (cause === 'declined') await recordDecline(m, groupId, userId);
  return { outcome: 'withdrawn', askId: seat.id };
}

/**
 * REMOVES `userId`'s seat from `groupId` as a member's removal does: the group's seat generation
 * moves first (so an Add decided before this departure enrols nobody after it), then the roster row
 * goes and its open interval is closed (an exclusion a later re-add holds against), the queued
 * Welcomes and the device rows go, and the eviction is recorded last - the one order of
 * `utils/seat-eviction.ts`. `m` MUST hold the group's seat lock.
 *
 * THE ONE IMPLEMENTATION for the removal route (`MembersController.removeGroupMember`) and for a
 * member's Decline of a seat that is not an invitation-link ask ({@link declineSeat}).
 *
 * @returns what each step touched, for the caller's log line.
 */
export async function removeSeat(
  m: EntityManager,
  groupId: string,
  userId: string
): Promise<{
  ended: { deleted: number; closed: number };
  devices: { memberships: number; queued: number };
  generation: number;
}> {
  await bumpSeatGeneration(m, groupId);
  const ended = await endGroupMembership(m, groupId, userId);
  const devices = await endDeviceMemberships(m, { userId, groupId }, 'welcomes');
  const generation = await recordSeatEviction(m, groupId, userId, false);
  return { ended, devices, generation };
}

/**
 * What a member's Decline did ({@link declineSeat}): every {@link AwaitingSeatWithdrawal}, plus the
 * two answers for a seat that is NOT an invitation-link ask -
 * - `removed`: the person held no leaf at the epoch the member read the tree at, which is still the
 *   group's epoch - their seat is removed as a removal removes it;
 * - `epoch-moved`: a commit landed since that reading, so the member's tree no longer says whether
 *   the person holds a leaf - nothing was touched, and the member's next reading decides.
 */
export type JoinDecline = AwaitingSeatWithdrawal | 'removed' | 'epoch-moved';

/**
 * A MEMBER'S DECLINE OF A PERSON WHO HOLDS NO LEAF, under the group's seat lock (`m` MUST hold it).
 *
 * An invitation-link ask (`awaitingAdmission`) is withdrawn by {@link withdrawAwaitingSeat}, as it
 * always was. A seat that is NOT an ask - a person whose leaves are all gone while their seat stands,
 * raised to the members as an ask since 2026-11-19 (owner, 2026-11-17: "a Decline REMOVES the seat")
 * - is REMOVED, but only on the member's proof that the person holds no leaf NOW: `treeEpoch`, the
 * epoch of the tree the member read them absent from. Every advance takes this same lock first
 * (`MessagingService.validateCommit`), so while the group's `activeEpoch` is still `treeEpoch` no
 * commit has given them a leaf since, and once the seat is gone none can: an external commit of
 * theirs is refused for want of a seat, and a member's Add decided before is ordered after this
 * departure by the seat generation. Any other epoch is `epoch-moved`, and nothing is touched - never
 * a removal of someone who may have just come back in. Without `treeEpoch` (a client older than
 * this) the answer is the withdrawal's, as before.
 *
 * The `dm_groups` row is locked first, before the roster row the withdrawal reads: the one order of
 * `utils/seat-eviction.ts`, so a group's end (which takes no seat lock) cannot deadlock with this.
 *
 * @returns the outcome, and the seat's id (the identity every member's screen settles the ask by),
 *   or `null` when there was no seat.
 */
export async function declineSeat(
  m: EntityManager,
  groupId: string,
  userId: string,
  treeEpoch: number | null
): Promise<{ outcome: JoinDecline; askId: string | null }> {
  const [group] = (await m.query(`SELECT "activeEpoch" FROM dm_groups WHERE id = $1 FOR UPDATE`, [
    groupId,
  ])) as Array<{ activeEpoch: number | string }>;
  const withdrawal = await withdrawAwaitingSeat(m, groupId, userId, 'declined');
  if (withdrawal.outcome !== 'not-awaiting' && withdrawal.outcome !== 'already-admitted') {
    return withdrawal;
  }
  if (treeEpoch === null) return withdrawal;
  if (!group || Number(group.activeEpoch) !== treeEpoch) {
    return { outcome: 'epoch-moved', askId: withdrawal.askId };
  }
  await removeSeat(m, groupId, userId);
  return { outcome: 'removed', askId: withdrawal.askId };
}

/**
 * Writes the generation a Decline moved `groupId` to into `userId`'s `dm_seat_evictions` row -
 * created if absent, the rest of the row left as it is. Under the seat lock (`m` must hold it),
 * after the bump. Deleted with the group and with the account, as the row is.
 */
async function recordDecline(m: EntityManager, groupId: string, userId: string): Promise<void> {
  await m.query(
    `INSERT INTO dm_seat_evictions ("groupId", "userId", "declinedAtSeatGeneration", "updatedAt")
     SELECT $1::uuid, $2::varchar, g."seatGeneration", now() FROM dm_groups g WHERE g.id = $1::uuid
     ON CONFLICT ("groupId", "userId") DO UPDATE
       SET "declinedAtSeatGeneration" = EXCLUDED."declinedAtSeatGeneration", "updatedAt" = now()`,
    [groupId, userId]
  );
}

/**
 * Whether the server holds the TRACE OF AN ADD of `userId` into `groupId`: a device row that is
 * `active` (its Welcome was processed), one carrying `admittedAtEpoch` (a commit's `admits`), or
 * a Welcome queued for them (an Add whose Welcome was sent apart, as an older member client does).
 * What tells a lifted flag from a flag that was never set - the one question a Decline cannot
 * answer from the roster row alone.
 */
async function holdsAdmissionTrace(
  m: EntityManager,
  groupId: string,
  userId: string
): Promise<boolean> {
  const admittedDevice = await m.getRepository(DeviceGroupMembership).findOne({
    where: [
      { groupId, userId, status: 'active' as const },
      { groupId, userId, admittedAtEpoch: Not(IsNull()) },
    ],
    select: { deviceId: true },
  });
  if (admittedDevice) return true;
  const welcome = await m.getRepository(QueuedMessage).findOne({
    where: { groupId, recipientId: userId, isWelcome: true },
    select: { id: true },
  });
  return welcome !== null;
}

/**
 * Where `userId` stands on `groupId`'s roster, as a CALLER: `admitted` (a member), `awaiting` (an
 * invitation link's seat no member has admitted yet - an ASK, which may answer nothing for the
 * group: not enrol, remove, invite, read its roster or vouch for a device), or `null` (no seat).
 *
 * THE ONE READ every caller-membership predicate of the controllers goes through, so none of them
 * can count an awaiting seat as a membership again: they did, and a person still waiting could enrol
 * an accomplice whose seat read as not awaiting and who then joined by external commit with no
 * member's Add (review of #2358, B1).
 */
export async function callerSeatStanding(
  repo: Pick<Repository<GroupMember>, 'findOne'>,
  groupId: string,
  userId: string
): Promise<SeatStanding | null> {
  const seat = await repo.findOne({
    where: { groupId, userId },
    select: { id: true, awaitingAdmission: true },
  });
  if (!seat) return null;
  return seat.awaitingAdmission ? 'awaiting' : 'admitted';
}

/** Where a person stands on a group's roster when they hold a seat: see {@link callerSeatStanding}. */
export type SeatStanding = 'admitted' | 'awaiting';

/**
 * {@link callerSeatStanding} for MANY groups at once, in one query: each group `userId` holds a seat
 * in, with its standing. A group absent from the map is one they hold no seat in. For a read that
 * spans groups (the history batch), so it asks the same question as the single read, not its own.
 */
export async function callerSeatStandings(
  repo: Pick<Repository<GroupMember>, 'find'>,
  groupIds: readonly string[],
  userId: string
): Promise<Map<string, SeatStanding>> {
  const standings = new Map<string, SeatStanding>();
  if (groupIds.length === 0) return standings;
  const seats = await repo.find({
    where: { userId, groupId: In([...groupIds]) },
    select: { groupId: true, awaitingAdmission: true },
  });
  for (const seat of seats) {
    standings.set(seat.groupId, seat.awaitingAdmission ? 'awaiting' : 'admitted');
  }
  return standings;
}

/**
 * THE `where` FRAGMENT OF AN ADMITTED SEAT, spread into every roster read that names WHO SHARES a
 * conversation - a fan-out (a call's ring), an audience (presence), a membership test written as a
 * filter. The same fact {@link callerSeatStanding} reads for one caller: a seat an invitation link
 * wrote, that no member has admitted yet, shares nothing of the group. One constant rather than a
 * filter per site, which is how four of them were missed (review of #2358, F1).
 */
export const ADMITTED_SEAT = { awaitingAdmission: false } as const;

/**
 * Whether a person's seat still awaits a member's admission: its roster flag is set AND none of
 * their devices is `active` in the group. An active device is in the tree - a Welcome admitted it -
 * so the person is a member whatever the flag says. THE ONE PREDICATE: the commit gate
 * (`seatAwaitsAdmission`) and the groups list (`getUserGroups`) both ask it, so a device with no
 * row is never told "awaiting" while another device of the same person is active (review of #2894).
 *
 * @param flagged the roster row's `awaitingAdmission`.
 * @param activeDevices how many of the person's device rows in the group are `active`.
 */
export function seatStillAwaits(flagged: boolean, activeDevices: number): boolean {
  return flagged && activeDevices === 0;
}

/**
 * The refusal of a seat still awaiting a member's admission: a 409 `awaiting_admission`, NEVER the
 * 403 of no seat at all - a client reads a 403 on a membership question as "I am not a member" and
 * retires the conversation (`NotAGroupMemberError`), while this person is a pending member who waits.
 */
export function awaitingAdmissionRefusal(): ConflictException {
  return new ConflictException({
    error: 'awaiting_admission',
    message: 'a member has not admitted this person yet',
  });
}

/**
 * One count for every refusal of a waiting seat, keyed by (route, group, user): a joiner's client
 * retries its reads while it waits, and the line is the same every time.
 */
const awaitingRefusalRepeats = new RepeatCounter();

/**
 * {@link awaitingAdmissionRefusal}, with its WARN line: printed at the 1st, 10th, 100th... refusal of
 * one person on one route of one group ({@link RepeatCounter}), with the ordinal, so a client waiting
 * for a member does not write the same line once per retry. Every refusal site goes through it.
 */
export function refuseAwaitingSeat(
  log: Pick<Logger, 'warn'>,
  route: string,
  groupId: string,
  userId: string,
  detail = ''
): ConflictException {
  const nth = awaitingRefusalRepeats.hit(`${route}|${groupId}|${userId}`);
  if (nth !== null) {
    log.warn(
      `[${route}] REFUSED group=${groupId} caller=${cutUserId(userId)}${detail} - the caller's seat awaits a member's admission (409 awaiting_admission, repeat=${nth}, said at 1, 10, 100...)`
    );
  }
  return awaitingAdmissionRefusal();
}

/** The three tables a caller's standing on a group of either kind is read from. */
export type GroupStandingRepos = {
  groups: Pick<Repository<Group>, 'findOne'>;
  seats: Pick<Repository<GroupMember>, 'findOne'>;
  devices: Pick<Repository<DeviceGroupMembership>, 'findOne'>;
};

/**
 * How a key-distribution group is answered: `device` reads its ACTIVE device row (membership of the
 * group for the MLS routes), `no-roster` answers `key_distribution` WITHOUT reading any row (the
 * roster-keyed gates: an active device there is an entitled community member, never a member of a
 * roster that does not exist, so it may not remove others, mint links or vouch).
 */
export type KeyGroupReading = 'device' | 'no-roster';

/**
 * Where a caller stands on a group the group-keyed controllers (members, invitations) gate: a roster
 * {@link SeatStanding}, none, or `key_distribution` - the group is a community's or salon's key
 * group, which has NO roster rows by construction and whose membership routes are the internal
 * `mls/distribution-groups` ones. Typed at the source so no gate reads it as a membership.
 */
export type GroupGateStanding = SeatStanding | 'key_distribution' | null;

/**
 * Where `userId` stands on `groupId`, asked of the table that records membership for the group's
 * KIND: a key-distribution group (`distributionWorkspaceId` or `distributionChannelId` set) is
 * recorded per DEVICE and never on the user roster, so it answers `admitted` from an ACTIVE device
 * row (`keyGroups: 'device'`, the default) or `key_distribution` (`'no-roster'`); every other
 * group answers {@link callerSeatStanding}.
 *
 * THE ONE KIND-AWARE READ: `MessagingService.memberOfGroupKind`, {@link assertCallerActsOnGroup} and
 * {@link standingOnGroupById} all go through it, so they cannot disagree about a key group.
 *
 * @param group the `dm_groups` row when the caller already read it, `null` when it is absent.
 */
export async function standingOnGroupOfKind(
  repos: Pick<GroupStandingRepos, 'seats' | 'devices'>,
  group: Pick<Group, 'distributionWorkspaceId' | 'distributionChannelId'> | null,
  groupId: string,
  userId: string,
  keyGroups?: 'device'
): Promise<SeatStanding | null>;
export async function standingOnGroupOfKind(
  repos: Pick<GroupStandingRepos, 'seats'>,
  group: Pick<Group, 'distributionWorkspaceId' | 'distributionChannelId'> | null,
  groupId: string,
  userId: string,
  keyGroups: 'no-roster'
): Promise<GroupGateStanding>;
export async function standingOnGroupOfKind(
  repos: Pick<GroupStandingRepos, 'seats'> & Partial<Pick<GroupStandingRepos, 'devices'>>,
  group: Pick<Group, 'distributionWorkspaceId' | 'distributionChannelId'> | null,
  groupId: string,
  userId: string,
  keyGroups: KeyGroupReading = 'device'
): Promise<GroupGateStanding> {
  if (isKeyDistributionGroup(group)) {
    if (keyGroups === 'no-roster') return 'key_distribution';
    // The overloads guarantee it: only the 'device' reading carries the device repository.
    if (!repos.devices) {
      throw new Error('standingOnGroupOfKind: the device reading needs the devices repository');
    }
    const device = await repos.devices.findOne({ where: { groupId, userId, status: 'active' } });
    return device ? 'admitted' : null;
  }
  return callerSeatStanding(repos.seats, groupId, userId);
}

/**
 * The standing of a caller that holds only the group's ID, for the ROSTER-KEYED gates (member add,
 * remove, roster read, invite link, vouch, kick): reads the row for its KIND, answers
 * `key_distribution` for a key group WITHOUT consulting its device rows (an active device there is
 * an entitled community member, never a member of a roster that does not exist, so it may not remove
 * others, mint links or vouch), and {@link callerSeatStanding} for every other group, exactly as
 * before. Callers refuse `key_distribution` as they refuse no seat.
 *
 * A tombstoned row is still read for its kind. An absent row is read as an ordinary group.
 *
 * @param knownGroup the `dm_groups` row when the caller already read it (`null` = absent), so one
 *        read serves both; `undefined` reads it here.
 */
export async function standingOnGroupById(
  repos: Pick<GroupStandingRepos, 'groups' | 'seats'>,
  groupId: string,
  userId: string,
  knownGroup?: Pick<Group, 'distributionWorkspaceId' | 'distributionChannelId'> | null
): Promise<GroupGateStanding> {
  const group =
    knownGroup !== undefined
      ? knownGroup
      : ((await repos.groups.findOne({
          where: { id: groupId },
          select: { id: true, distributionWorkspaceId: true, distributionChannelId: true },
        })) ?? null);
  const standing = await standingOnGroupOfKind(repos, group, groupId, userId, 'no-roster');
  logger.debug(
    `[STANDING] group=${groupId.slice(0, 8)} user=${cutUserId(userId)} standing=${standing ?? 'none'}`
  );
  return standing;
}

/** The columns of a `dm_groups` row that say which KIND of group it is. */
export type GroupKindRow = Pick<Group, 'id' | 'distributionWorkspaceId' | 'distributionChannelId'>;

/**
 * Whether `group` is a key-distribution group: its roster is a community's (or salon's), held by
 * social-service, and its whole lifecycle belongs to the internal `mls/distribution-groups` routes.
 */
export function isKeyDistributionGroup(
  group: Pick<Group, 'distributionWorkspaceId' | 'distributionChannelId'> | null
): boolean {
  return !!(group?.distributionWorkspaceId || group?.distributionChannelId);
}

/**
 * Whether `group` withholds what precedes a person's arrival ({@link withheldWindows}): a GROUP
 * conversation does, a 1:1 does not, and a key-distribution group is read as a 1:1 (its roster is
 * social-service's, and Graine decides what its past goes to). A missing row is read as a 1:1 - the
 * caller says so, since that answer withholds nothing before an arrival.
 *
 * ONE predicate for the two readers of a person's arrival: the exclusions route a history answer is
 * filtered on, and the server's own filter of the history stream (`MessagingService.getHistory`), so
 * the two can never disagree on which conversations the span applies to.
 */
export function withholdsArrivalSpan(
  group: Pick<Group, 'isGroup' | 'distributionWorkspaceId' | 'distributionChannelId'> | null
): boolean {
  return group?.isGroup === true && !isKeyDistributionGroup(group);
}

/**
 * DATES A LINK JOINER'S ARRIVAL AT THE MEMBER'S ADD THAT ADMITS THEM, in the transaction `m` of the
 * accepted commit that lifts their `awaitingAdmission` (`MessagingService.liftAwaitingAdmission`, the
 * one door that lifts it).
 *
 * **WHY.** A newcomer reads nothing from before their arrival, and the arrival is the ADD (user,
 * 2026-10-21: "added = arrived", as on WhatsApp). The invitation link writes the seat - the roster
 * row, its open interval and `pending` device rows - when the person ASKS (`acceptGroupInvite`),
 * which can be days before a member answers. {@link withheldWindows} reads the arrival from exactly
 * those: the interval's `joinedAt` and the earliest device row. Left as written, every history answer
 * and the history stream handed the person what was sent while they were waiting outside - the
 * person was never a member then (a Decline DELETES that interval for the same reason,
 * {@link withdrawAwaitingSeat}). So the lift moves both to the admission:
 *
 * - the open interval's `joinedAt` becomes this instant, and its `admittedAt` is cleared - the
 *   device rows it was copied from predate the admission too;
 * - the person's device rows in the group are dated the SAME instant, which is what
 *   {@link withheldWindows} reads them as: "a device row is written when a commit admits the device".
 *
 * **ONE VALUE FOR BOTH COLUMNS, NEVER `now()` FOR ONE OF THEM.** Both are `timestamp WITHOUT time
 * zone`: a JavaScript `Date` is stored as this process's local wall time, `now()` as the database
 * session's, and both are read back as this process's. Two sources made the arrival - the earlier of
 * the two - wrong by the offset between the two zones whenever they differ: measured an hour early
 * under `TZ=Europe/Paris` against a UTC database, an hour of the group's past handed to the newcomer
 * (review of #2800). One value also removes the transaction-start skew `now()` carried. The other
 * writer that still mixes the two clocks is {@link ensureGroupMember}; the boot check
 * `checkDatabaseClockAgreement` (`utils/clock-agreement.ts`) accuses any estate where they disagree.
 *
 * A former member asking again through a link keeps their closed intervals: the gap since their
 * departure now runs to this admission, so the time they spent waiting is withheld with it - the
 * 2026-10-14 rule.
 *
 * @param m the commit's transactional manager - the lift, this and the advance commit together.
 * @param userIds the people whose ask this commit answered (their flag was just lifted).
 * @returns how many intervals and device rows were re-dated, for the caller's log line.
 */
export async function dateArrivalAtAdmission(
  m: EntityManager,
  groupId: string,
  userIds: readonly string[]
): Promise<{ intervals: number; devices: number }> {
  if (userIds.length === 0) return { intervals: 0, devices: 0 };
  const people = [...userIds];
  const at = new Date();
  const intervals = await m
    .getRepository(GroupMembershipInterval)
    .update({ groupId, userId: In(people), leftAt: IsNull() }, { joinedAt: at, admittedAt: null });
  const devices = await m
    .createQueryBuilder()
    .update(DeviceGroupMembership)
    .set({ createdAt: at })
    .where('"groupId" = :groupId AND "userId" IN (:...people)', { groupId, people })
    .execute();
  return { intervals: intervals.affected ?? 0, devices: devices.affected ?? 0 };
}

/** One count per (route, group, caller) for the refusals of {@link assertCallerActsOnGroup}. */
const notAMemberRepeats = new RepeatCounter();

/**
 * THE AUTHORIZATION OF A ROUTE THAT ACTS ON ONE GROUP BY ITS ID: the caller must be an ADMITTED
 * member of it. Authentication (`HeaderAuthGuard`, or a PushSecret bound to a user and device) says
 * WHO is asking; this says whether that person may touch THIS group.
 *
 * - no seat - never a member, removed, departed, the group absent or tombstoned, or an id that is
 *   not a uuid (refused before any query) - is the 403
 *   `NOT_A_MEMBER`, the SAME answer for an unknown and a known group, so the route is no oracle of
 *   which ids exist. A tombstoned group is read as absent HERE, by its `deletedAt`, never trusted to
 *   have lost every seat: a seat a purge left behind is not a member of a conversation that ended.
 *   A client replaying an owed exit reads that 403 as "already done" (`pendingGroupExits`) and stops
 *   owing it.
 * - a seat still awaiting a member's admission is the 409 `awaiting_admission`
 *   ({@link refuseAwaitingSeat}), never a 403 its client would retire the conversation on.
 *
 * Every refusal logs, at 1, 10, 100... per (route, group, caller), so a retrying client is one line.
 *
 * @returns the group's row as read for the check - its kind included - so a route that also rules
 *          on the kind ({@link isKeyDistributionGroup}) does not read it a second time.
 */
export async function assertCallerActsOnGroup(
  repos: GroupStandingRepos,
  log: Pick<Logger, 'warn'>,
  route: string,
  groupId: string,
  callerUserId: string
): Promise<GroupKindRow & Pick<Group, 'isGroup'>> {
  // An id that cannot name a group IS an unknown group: the same 403, asked of no table - a uuid
  // column answers a string it refuses with a 500 (22P02), and that 500 named no one's fault.
  if (!isGroupUuid(groupId)) {
    throw refuseNotAMember(log, route, groupId, callerUserId, ' groupFound=false');
  }
  const group = await repos.groups.findOne({
    where: { id: groupId, deletedAt: IsNull() },
    // `isGroup` rides along for `mls/notify-reaction`, which declares the kind: one read, not two.
    select: { id: true, isGroup: true, distributionWorkspaceId: true, distributionChannelId: true },
  });
  const standing = group ? await standingOnGroupOfKind(repos, group, groupId, callerUserId) : null;
  if (group && standing === 'admitted') return group;
  if (standing === 'awaiting') throw refuseAwaitingSeat(log, route, groupId, callerUserId);
  throw refuseNotAMember(log, route, groupId, callerUserId, ` groupFound=${group !== null}`);
}

/**
 * THE GATE OF A ROUTE A SEAT AWAITING ADMISSION LEGITIMATELY CALLS - `mls/welcome-request`, whose
 * main caller is exactly that seat asking a member to let it in. So, unlike
 * {@link assertCallerActsOnGroup}, ANY seat passes, admitted or awaiting; what is refused is the
 * caller with none:
 *
 * - an id that is not a uuid, an absent or tombstoned group, or no roster row: the 403
 *   `NOT_A_MEMBER` ({@link refuseNotAMember}) - the same for an unknown and a known id;
 * - a key-distribution group, with the same 403: its roster is social-service's and it is never
 *   entered by a Welcome a member is asked for, so no row here can vouch for the caller.
 *
 * @returns the caller's standing, so the route can say what kind of ask it relays without a second
 *          read of the seat.
 */
export async function assertCallerHoldsSeat(
  repos: Pick<GroupStandingRepos, 'groups' | 'seats'>,
  log: Pick<Logger, 'warn'>,
  route: string,
  groupId: string,
  callerUserId: string,
  /** Handed the live group row read here, so a caller needing its `kind` reads it no second time. */
  onGroup?: (group: Pick<Group, 'kind'>) => void
): Promise<SeatStanding> {
  if (!isGroupUuid(groupId)) {
    throw refuseNotAMember(log, route, groupId, callerUserId, ' groupFound=false');
  }
  const group = await repos.groups.findOne({
    where: { id: groupId, deletedAt: IsNull() },
    select: { id: true, distributionWorkspaceId: true, distributionChannelId: true, kind: true },
  });
  if (!group) throw refuseNotAMember(log, route, groupId, callerUserId, ' groupFound=false');
  onGroup?.(group);
  if (isKeyDistributionGroup(group)) {
    throw refuseNotAMember(log, route, groupId, callerUserId, ' keyDistribution=true');
  }
  const standing = await callerSeatStanding(repos.seats, groupId, callerUserId);
  if (standing === null) {
    throw refuseNotAMember(log, route, groupId, callerUserId, ' groupFound=true');
  }
  return standing;
}

/**
 * The refusal of a caller who holds no seat in the group a route names: the 403 `NOT_A_MEMBER`, with
 * its WARN line at the 1st, 10th, 100th... refusal of one caller on one route of one group. THE ONE
 * SHAPE of that refusal - {@link assertCallerActsOnGroup}'s, and a salon's whose roster is
 * social-service's (`MessagingService.assertCallerReactsIn`) - so a client reads one answer.
 *
 * @param detail appended to the line as is: start it with a space.
 */
export function refuseNotAMember(
  log: Pick<Logger, 'warn'>,
  route: string,
  groupId: string,
  callerUserId: string,
  detail = ''
): ForbiddenException {
  const nth = notAMemberRepeats.hit(`${route}|${groupId}|${callerUserId}`);
  if (nth !== null) {
    log.warn(
      `[${route}] REFUSED group=${groupId} caller=${cutUserId(callerUserId)}${detail} - the caller holds no seat in this group (403 NOT_A_MEMBER, repeat=${nth}, said at 1, 10, 100...)`
    );
  }
  return new ForbiddenException(
    refusalBody(RefusalCode.NOT_A_MEMBER, 'Caller is not a member of this group')
  );
}

/** The key {@link expireUnansweredAsks} names a person's seat in a group by. */
export function seatKey(groupId: string, userId: string): string {
  return `${groupId}\0${userId}`;
}

/**
 * EXPIRES THE INVITATION-LINK ASKS NOBODY ANSWERED among the people whose `pending` device rows the
 * stale-pending purge found (`AppController.cleanupStalePendingInvitations`).
 *
 * Such a seat is never purged by its device rows alone: the joiner would then read no
 * `awaiting-admission`, meet the 409 its roster flag still earns at the base, and raise a fresh ask
 * on every cadence. It goes WHOLE, as a member's Decline takes it ({@link withdrawAwaitingSeat},
 * under the seat lock and guarded on the flag) - but only when none of the person's device rows in
 * the group is `active` or `pending` since `expiry`: an ask a device renewed is still live.
 *
 * Per seat, in a transaction of its own, so one failure costs that seat alone, logged.
 *
 * @returns the seats that await a member ({@link seatKey}) - every one of them, withdrawn or not,
 *   whose device rows the purge must therefore leave alone - what was done with each, and the asks
 *   that EXPIRED (group, person, seat id), for the caller to announce once each has committed.
 */
export async function expireUnansweredAsks(
  manager: EntityManager,
  stale: readonly { groupId: string; userId: string }[],
  expiry: Date
): Promise<{
  awaiting: Set<string>;
  outcomes: Record<string, number>;
  expired: Array<{ groupId: string; userId: string; askId: string }>;
}> {
  const people = [...new Map(stale.map((s) => [seatKey(s.groupId, s.userId), s])).values()];
  if (people.length === 0) return { awaiting: new Set(), outcomes: {}, expired: [] };
  const seats = await manager.getRepository(GroupMember).find({
    where: people.map((p) => ({ groupId: p.groupId, userId: p.userId, awaitingAdmission: true })),
    select: { groupId: true, userId: true },
  });
  const outcomes: Record<string, number> = {};
  const expired: Array<{ groupId: string; userId: string; askId: string }> = [];
  for (const seat of seats) {
    try {
      const { outcome, askId } = await withSeatLock(manager, seat.groupId, async (m) => {
        const live = await m
          .getRepository(DeviceGroupMembership)
          .createQueryBuilder('d')
          .where('d."groupId" = :groupId AND d."userId" = :userId', {
            groupId: seat.groupId,
            userId: seat.userId,
          })
          .andWhere(`(d.status = 'active' OR d."pendingSince" >= :expiry)`, { expiry })
          .getCount();
        return live > 0
          ? { outcome: 'still-live' as const, askId: null }
          : withdrawAwaitingSeat(m, seat.groupId, seat.userId, 'expired');
      });
      outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
      if (outcome === 'withdrawn' && askId !== null) {
        expired.push({ groupId: seat.groupId, userId: seat.userId, askId });
      }
    } catch (e) {
      logger.error(
        `[ASK_EXPIRY] group=${seat.groupId} user=${seat.userId.slice(0, 8)} not withdrawn: ${String(e)}`
      );
    }
  }
  return {
    awaiting: new Set(seats.map((s) => seatKey(s.groupId, s.userId))),
    outcomes,
    expired,
  };
}

/**
 * Opens the missing interval of roster members who have none open, from each roster row's own
 * `joinedAt` - what the migration's backfill does. A roster member outside every open interval
 * would otherwise read as out of the group from their last close onwards: every row since then
 * would be withheld from them, and every answerer would withhold it too.
 *
 * Two writers can leave that state: a container still on pre-030 code while the migration was
 * applied, and `ensureGroupMember` interrupted between its two statements on a caller with no
 * transaction (the invitation join). Both readers of intervals call this before computing a window,
 * so whichever reads first heals it.
 *
 * **THE ROSTER READ AND THE INSERT ARE ONE TRANSACTION, AND THE ROSTER ROWS ARE HELD `FOR SHARE`**
 * (final review of #1878). Read without a lock, a removal committing between the read and the
 * insert found no open interval to close, and the insert then left an OPEN interval with no roster
 * row: on the re-add, `ensureGroupMember`'s ignored conflict kept it, and no window covered the
 * removal - the very leak these intervals exist to close. Held, the removal's DELETE waits for this
 * transaction, then closes the interval it opened; a row already deleted is not read at all.
 *
 * ONLY WHAT WAS STORED IS RETURNED (`RETURNING`): a concurrent repair whose insert hit the
 * conflict opened nothing, so it neither logs a repair nor adds a row that does not exist.
 *
 * @param userIds people the caller read with no open interval; the roster decides which of them
 *                are members, read under the lock.
 * @returns the intervals actually opened, for the caller to add to what it already read and to log.
 */
export async function openMissingIntervals(
  manager: EntityManager,
  groupId: string,
  userIds: readonly string[]
): Promise<Array<{ userId: string; joinedAt: Date; leftAt: null }>> {
  if (userIds.length === 0) return [];
  return manager.transaction(async (tx) => {
    const roster = await tx
      .getRepository(GroupMember)
      .createQueryBuilder('m')
      .select('m.userId', 'userId')
      .addSelect('m.joinedAt', 'joinedAt')
      .where('m.groupId = :groupId', { groupId })
      .andWhere('m.userId IN (:...userIds)', { userIds: [...userIds] })
      .setLock('pessimistic_read')
      .getRawMany<{ userId: string; joinedAt: Date }>();
    if (roster.length === 0) return [];
    const inserted = await tx
      .createQueryBuilder()
      .insert()
      .into(GroupMembershipInterval)
      .values(
        roster.map((m) => ({ groupId, userId: m.userId, joinedAt: m.joinedAt, leftAt: null }))
      )
      .orIgnore()
      .returning(['userId', 'joinedAt'])
      .execute();
    const raw = (inserted.raw ?? []) as Array<{ userId: string; joinedAt: Date | string }>;
    return raw.map((r) => ({ userId: r.userId, joinedAt: new Date(r.joinedAt), leftAt: null }));
  });
}

/** One window, in server milliseconds, during which a person was NOT a member. `until: null` = still out. */
export type ExclusionWindow = { from: number; until: number | null };

/**
 * The windows during which a person was out of a group, read from their membership intervals.
 *
 * A window is the stretch between the END of one interval and the START of the next - and, when the
 * latest interval is closed, from its end onwards. **The time before the FIRST interval is never a
 * window HERE**: that span is a group-conversation rule, added by {@link withheldWindows}, and this
 * function also feeds the legacy `exclusions` field, whose readers take a union, and the server's own
 * stream filter in a 1:1 or a key group. A person with one open interval has no window at all, and that
 * is also what a brand-new device of a continuous member sees - intervals are per USER, never per
 * device, so a wipe or a new phone opens nothing.
 *
 * Pure, so the arithmetic is tested without a database.
 *
 * @param intervals one person's intervals in one group, in any order.
 */
export function exclusionWindows(
  intervals: ReadonlyArray<{ joinedAt: Date; leftAt: Date | null }>
): ExclusionWindow[] {
  const ordered = [...intervals].sort((a, b) => a.joinedAt.getTime() - b.joinedAt.getTime());
  const windows: ExclusionWindow[] = [];
  for (let i = 0; i < ordered.length; i++) {
    const left = ordered[i].leftAt;
    if (left === null) continue;
    const next = ordered[i + 1];
    windows.push({ from: left.getTime(), until: next ? next.joinedAt.getTime() : null });
  }
  return windows;
}

/**
 * Everything a person may NOT be handed from a group's history: the gaps of {@link exclusionWindows}
 * and, in a GROUP conversation, everything before their first arrival (user, 2026-10-21: a new member
 * reads nothing from before they were added, as on WhatsApp and Signal).
 *
 * **Not in a 1:1.** Nobody is ever added to one, and its recorded arrivals are not arrivals: on
 * production 2026-10-21, 51 of 472 1:1 members had a first interval starting more than 10 minutes
 * after the conversation was created. Applying the span there would take a member's own past away
 * from their next device.
 *
 * **The first arrival is the EARLIER of the first interval and the person's first device row in the
 * group - a DECISION, not a proof: added = arrived** (as on WhatsApp, where a member is in the group
 * from the moment someone adds them). A device row is written when a commit admits the device
 * (`ValidateCommitBody.admits`), and it can wait there for an invitee who is offline, so an invitee
 * receives from the history what was sent between the invitation and their first connection - the
 * frames of that span were queued to them live anyway. `registerDevice` also re-creates rows for a
 * member's new device, which can only be later than their first. Intervals alone are not enough: on
 * production 2026-10-21, 4 of the 24 members who joined a group conversation late held a device row up
 * to 268 hours before their recorded first interval, and their next device would have lost that span.
 *
 * **A device row is not durable, so the enrolment copies it onto the interval** (`admittedAt`,
 * migration 033, review of #2226): revoking a device deletes its rows, and a late-enrolled member's
 * first row was the only record of their arrival, so their next device lost the span. The first
 * arrival is therefore the earliest of every interval's `joinedAt` and `admittedAt` and of the
 * device rows still present - the rows still count for an invitee admitted and not yet enrolled.
 *
 * **Two clocks, bounded.** An interval is stamped by this process (`new Date()`), a device row by the
 * database (`CreateDateColumn`, the transaction's start; `admittedAt` is that instant, copied). The admitting transaction commits BEFORE
 * the commit that lets the device read anything is fanned out, so the database instant can only be
 * early, by at most that one transaction - which can hand the newcomer frames sealed at the epoch
 * before theirs, received in those milliseconds. Unifying the clocks needs a column and a migration
 * for a bound of one transaction; that trade was declined.
 *
 * A person with neither - nothing admitted, nothing enrolled - is withheld everything.
 *
 * **THE PERSON WHO ARRIVED WITH THE GROUP HAS NO SPAN** (2026-10-22). Nothing precedes the creation,
 * so their span is empty - but not harmless: a client reads an UNDATED copy against every window
 * EDGE with a one-hour skew margin (`historyEntitlement.ts`), so `[0, creation)` made the creator drop
 * every undated history entry of the group's first hour, for good (GRP-7). An arrival within
 * {@link CREATION_ARRIVAL_BOUND_MS} of `groupCreatedAt`, on either side, is the creation. Measured on
 * the local estate: the creator's interval 4 ms after the group row, the next member 13.5 s.
 *
 * Pure, so the arithmetic is tested without a database.
 *
 * @param intervals one person's intervals in one group, in any order; `admittedAt` as recorded.
 * @param beforeFirstArrival true for a group conversation, false for a 1:1.
 * @param firstDeviceAt when the person's earliest device row in the group was written, or `null`.
 * @param groupCreatedAt when the group row was written, or `null` when it is not known.
 */
export function withheldWindows(
  intervals: ReadonlyArray<{ joinedAt: Date; leftAt: Date | null; admittedAt?: Date | null }>,
  beforeFirstArrival: boolean,
  firstDeviceAt: Date | null,
  groupCreatedAt: Date | null = null
): ExclusionWindow[] {
  const gaps = exclusionWindows(intervals);
  if (!beforeFirstArrival) return gaps;
  const arrivals = [
    ...intervals.map((i) => stretchStart(i)),
    ...(firstDeviceAt ? [firstDeviceAt.getTime()] : []),
  ];
  if (arrivals.length === 0) return [{ from: 0, until: null }];
  const firstArrival = Math.min(...arrivals);
  if (
    groupCreatedAt !== null &&
    Math.abs(firstArrival - groupCreatedAt.getTime()) <= CREATION_ARRIVAL_BOUND_MS
  ) {
    return gaps;
  }
  return [{ from: 0, until: firstArrival }, ...gaps];
}

/**
 * When a stretch of membership began, in server milliseconds: its recorded admission when one
 * preceded the enrolment, else the enrolment. The start of the person's presence, never the end of
 * a gap - {@link exclusionWindows} reads `joinedAt` alone.
 */
export function stretchStart(interval: { joinedAt: Date; admittedAt?: Date | null }): number {
  const joined = interval.joinedAt.getTime();
  return interval.admittedAt ? Math.min(joined, interval.admittedAt.getTime()) : joined;
}

/**
 * How close to the group row's instant a first arrival must be to BE the creation. The creator's
 * interval is written by the same request as the group row, on another clock (this process against
 * the database's): 4 ms apart on the local estate. A member added by the next commit arrives seconds
 * later (13.5 s measured), so one second separates the two with room on both sides.
 */
export const CREATION_ARRIVAL_BOUND_MS = 1000;

/**
 * Whether the server instant `at` falls inside one of `windows` - start included, end excluded, the
 * same rule the client applies (`historyEntitlement.ts`), so the two can never disagree on a border.
 */
export function insideExclusion(at: number, windows: readonly ExclusionWindow[]): boolean {
  return windows.some((w) => at >= w.from && (w.until === null || at < w.until));
}

/**
 * The history-stream rows a reader may have, given the reader's OWN exclusion windows in that group:
 * a row whose server time falls inside one is DROPPED - no id, no marker, nothing.
 *
 * **WHY THE SERVER, AND WHY HERE.** A Remove whose MLS commit never landed leaves the removed person's
 * leaf, and every frame sent while they were out is sealed at an epoch their old state can still
 * open. Live delivery and the queue never reach them (their device rows are gone), so the one road
 * back is this stream, walked after a re-add. The server knows both the window and the row's time,
 * so it withholds the ciphertext itself - a control that holds whatever the reader's build. In a
 * group conversation the windows also hold the span before the reader's arrival
 * ({@link withheldWindows}): a newcomer is served no ciphertext of the group's past, so its absence
 * rests on this server and not on the newcomer's restraint.
 *
 * **DROPPED, NEVER MARKED.** A marked row (`{ id, withheld }`, the first shape) stalled every store
 * build shipped before it for good: the old walk decodes `content` unconditionally, the decode
 * threw on `undefined`, the cursor was never saved and every later replay threw on the same row
 * (third review of #1878). A dropped row is one no build can trip on. The page stays FULL, because
 * the reader filling it keeps reading past what it drops (`readHistoryStreamPage`) - an empty page
 * is the end of the walk to every build. A row whose time cannot be read is dropped whenever a
 * window exists, as the client's rule withholds an undatable message.
 *
 * @returns the rows kept, and how many were dropped (for the caller's log line).
 */
export function withholdExcludedHistoryRows(
  rows: Record<string, unknown>[],
  windows: readonly ExclusionWindow[]
): { rows: Record<string, unknown>[]; withheld: number } {
  if (windows.length === 0) return { rows, withheld: 0 };
  const kept = rows.filter((row) => {
    const at = typeof row['timestamp'] === 'string' ? Date.parse(row['timestamp']) : Number.NaN;
    return Number.isFinite(at) && !insideExclusion(at, windows);
  });
  return { rows: kept, withheld: rows.length - kept.length };
}

/**
 * The Redis hash naming the devices of people removed from `groupId` whose REMOVE commit has not
 * been queued to them yet: field `userId:deviceId`, value the user id of whoever removed them (for
 * the log line only - nothing is decided on it).
 *
 * **A REMOVAL IS RECORDED BEFORE ITS COMMIT, AND THE COMMIT MUST STILL REACH THE REMOVED PERSON.**
 * `removeGroupMember` deletes the device rows, closes the interval and deletes the roster row - so
 * no application frame reaches them from that instant - and the commit fan-out resolves recipients
 * from those very device rows. Without this hash the removed devices never received the commit
 * that removes them and kept the epoch's keys until a refused send told them.
 *
 * **KEYED TO THE COMMIT'S DECLARED INTENT, NOT TO "THE REMOVER'S NEXT COMMIT".** A commit says whom
 * it removes (`ValidateCommitBody.removes`), and only an entry it names is queued and consumed - so
 * two removals in parallel each reach their own person, and whoever commits the removal (the
 * remover, or any holder collecting a stray leaf after a global admin removed somebody without
 * committing) delivers it. An entry ends on STATE, never on a clock: consumed by the commit naming
 * it, or cleared when that device is in the tree again (admitted by a commit, or committing itself),
 * or with the group. An entry no commit will ever name - its removal committed by an older build,
 * which declares nothing - stays until one of those, one small field per device.
 *
 * A HINT, NOT THE RECORD: the removal itself is the Postgres rows, written first. Losing this hash
 * (Redis persists to a volume since 2026-08-12, so only a lost volume loses it) costs the removed
 * device the commit, which is the refused-send discovery it had anyway; it never re-admits anybody.
 */
export function partingKey(groupId: string): string {
  return `group:parting:${groupId}`;
}
