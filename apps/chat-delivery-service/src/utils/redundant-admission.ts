import type { EntityManager } from 'typeorm';
import { In } from 'typeorm';
import { DeviceGroupMembership } from '../entities/device-group-membership.entity';
import { QueuedMessage } from '../entities/queued-message.entity';
import type { DeviceRef } from './self-conversation';

/**
 * Why an Add of a device would be REDUNDANT - the device's seat already holds the answer to the ask
 * the Add answers:
 *
 * - `active`: the device reported it joined (`activateDeviceMembership`, the one writer of
 *   `active`), so its leaf is in the tree and it holds it. Nothing a member's Add gives it is
 *   missing; a device that lost its state since re-enters by its OWN commit on its own seat
 *   (`mls-availability-no-holder.md`, the doors table), never by a member replacing its leaf.
 * - `welcome_queued`: a commit admitted the device (`admittedAtEpoch`, not kicked since) and that
 *   admission's Welcome is still in the device's own mailbox, unacknowledged. The device takes it
 *   from there; a second Add would replace the leaf the first one wrote, and hand it a Welcome
 *   that supersedes the one it is about to process.
 * - `self_joining`: the server told the device to let itself in (`selfJoinClaimedAt`), and it is
 *   building its own external commit. A member's Add would be the second door of the same epoch.
 */
export type RedundancyCause = 'active' | 'welcome_queued' | 'self_joining';

/** One device a commit would admit whose seat already holds its answer ({@link RedundancyCause}). */
export interface RedundantAdmission extends DeviceRef {
  cause: RedundancyCause;
  /** `self_joining` only: when the seat was claimed, for the refusal's line. Never answered. */
  claimedAt?: Date;
}

/**
 * The devices among `devices` that an Add into `groupId` would admit REDUNDANTLY - read from the
 * durable seat and the device's own mailbox, never from the ask that brought the Add here.
 *
 * THE ONE JUDGE. `m` is the commit's transaction, holding the group's seat lock: every writer of
 * `active` takes it (`promoteReportedSeat`, `writeClaimedSeat`), so the seat read here is the one the
 * advance commits against, and the gate's verdict is the proof. The gate judges only the devices the
 * commit DECLARES it admits, plus the inline Welcome's target. The ask route answers a live ask from
 * the seat by its own, stricter reading (`askAlreadyAnswered`: a queued Welcome first, whatever the
 * seat says), as advice; a copy of an ask that goes stale after it is still refused here.
 *
 * WHAT IS NOT REDUNDANT, and why each is honoured:
 *
 * - no seat, or a `pending` seat no commit admitted (`admittedAtEpoch` null): the ordinary Add;
 * - a KICKED seat: a removed leaf a member owes an Add;
 * - an admitted `pending` seat with NO Welcome queued: the admission's Welcome was consumed without
 *   a join (the device acknowledges a Welcome it could not install, then asks again), or it was
 *   never stored (the adder died between its commit and its Welcome). Either way the device holds
 *   nothing from that admission, and the re-Add is the genuine "my Welcome was lost" answer. A
 *   device that DID install it reports `active` before it acknowledges the Welcome
 *   (`setupMessageHandler`), so a consumed Welcome with a `pending` seat is never a joined device on
 *   a current client.
 *
 * Read in two queries for any number of devices: the seats, then the Welcome rows of only the
 * admitted pending ones.
 */
export async function redundantAdmissions(
  m: EntityManager,
  groupId: string,
  devices: readonly DeviceRef[],
  { selfJoinOpen }: { selfJoinOpen: boolean }
): Promise<RedundantAdmission[]> {
  if (devices.length === 0) return [];
  const seats = await m.getRepository(DeviceGroupMembership).find({
    where: devices.map((d) => ({ userId: d.userId, deviceId: d.deviceId, groupId })),
    select: {
      userId: true,
      deviceId: true,
      status: true,
      kickedAt: true,
      admittedAtEpoch: true,
      selfJoinClaimedAt: true,
    },
  });
  const key = (d: DeviceRef) => `${d.userId}:${d.deviceId}`;
  const redundant = new Map<string, RedundantAdmission>();
  const admittedPending: DeviceGroupMembership[] = [];
  for (const s of seats) {
    if (s.status === 'active') {
      redundant.set(key(s), { userId: s.userId, deviceId: s.deviceId, cause: 'active' });
    } else if (!s.kickedAt && s.admittedAtEpoch !== null && s.admittedAtEpoch !== undefined) {
      admittedPending.push(s);
    } else if (selfJoinOpen && !s.kickedAt && s.selfJoinClaimedAt) {
      // ONLY WHILE THE DOOR IS OPEN: switched off, no device is joining by itself any more.
      redundant.set(key(s), {
        userId: s.userId,
        deviceId: s.deviceId,
        cause: 'self_joining',
        claimedAt: s.selfJoinClaimedAt,
      });
    }
  }
  if (admittedPending.length > 0) {
    const queued = await m.getRepository(QueuedMessage).find({
      where: {
        groupId,
        isWelcome: true,
        deviceId: In(admittedPending.map((s) => s.deviceId)),
      },
      select: { recipientId: true, deviceId: true },
    });
    const welcomed = new Set(queued.map((q) => `${q.recipientId}:${q.deviceId}`));
    for (const s of admittedPending) {
      if (welcomed.has(key(s))) {
        redundant.set(key(s), { userId: s.userId, deviceId: s.deviceId, cause: 'welcome_queued' });
      }
    }
  }
  // In the order the commit declared them, each once.
  const seen = new Set<string>();
  return devices.flatMap((d) => {
    const r = redundant.get(key(d));
    if (!r || seen.has(key(d))) return [];
    seen.add(key(d));
    return [r];
  });
}
