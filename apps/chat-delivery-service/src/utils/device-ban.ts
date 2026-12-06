import * as crypto from 'crypto';
import type { DataSource } from 'typeorm';
import type { MessagingService } from '../services/messaging.service';
import { upsertRevocation } from './revocation';
import type { RevocationReason } from '../entities/revoked-device.entity';

/** What {@link banAndPurgeDevice} did, for the caller's one log line and answer. */
export interface DeviceBanOutcome {
  purge: Awaited<ReturnType<MessagingService['purgeDeviceFootprintRows']>>['purge'];
  /** The cause the ban row holds now: an owner's active ban is never downgraded. */
  recordedReason: RevocationReason;
  /** Whether a live socket of the device was told at once (`device_revoked`). */
  signalled: boolean;
  /** Whether a known group's drop failed - left to the hourly GC walk, which retires the row. */
  routesOwed: boolean;
}

/**
 * THE ONE SEQUENCE THAT ENDS A DEVICE ON THIS SERVICE, shared by the owner's device delete
 * (`DELETE /api/mls/devices/:userId/:deviceId`) and a passing-computer session's end
 * (`DELETE /api/internal/mls/devices/users/:userId/:deviceId/visitor-end`, docs/wiki/visitor-sign-in.md),
 * so the two can never disagree on what "ended" leaves behind.
 *
 * In order, and the order is the mechanism:
 * 1. the per-device rows go in one transaction (memberships, key packages, one-time packages, queued
 *    rows), RECORDING the key groups the device held - its rows were the binding the revoked-leaves
 *    question reads, so the members' clients can still name its leaf to remove it - and the
 *    `device_routes_owed` row for its Redis routes is written in that same transaction;
 * 2. the id is banned (`revoked_device`), the cause merged in ONE statement ({@link upsertRevocation});
 *    an active ban is what the roster answers as `revoked`, and what `removeStrayLeaves` and the key
 *    groups' roster pass remove the leaf on - the tree half no server can do;
 * 3. its Redis routes go (`dropOwedRoutes`, in the groups the rows named, no scan) - AFTER the ban,
 *    so a Redis that fails here can never leave the device unbanned. The owed row stays either way,
 *    and the hourly GC's full walk drops what is left and retires it: nothing depends on this caller
 *    asking again, so nothing is thrown (`routesOwed` says it) - a throw here skipped the owner's
 *    session end that follows in the device delete, for a step a durable row already guarantees;
 * 4. a live socket of the device is told (`device_revoked`), whatever Redis did.
 *
 * Idempotent: a second call purges nothing more and re-stamps the ban's date.
 */
export async function banAndPurgeDevice(
  deps: {
    messagingService: Pick<
      MessagingService,
      'purgeDeviceFootprintRows' | 'dropOwedRoutes' | 'notifyDeviceRevoked'
    >;
    dataSource: Pick<DataSource, 'query'>;
  },
  userId: string,
  deviceId: string,
  reason: RevocationReason
): Promise<DeviceBanOutcome> {
  const { purge, owed } = await deps.messagingService.purgeDeviceFootprintRows(userId, deviceId, {
    recordKeyGroupsHeld: true,
  });
  const recordedReason = await upsertRevocation(
    deps.dataSource,
    userId,
    deviceId,
    reason,
    crypto.randomUUID()
  );
  // Accused in `dropOwedRoutes` when it fails; the row stays for the GC walk either way.
  const { failed } = await deps.messagingService.dropOwedRoutes([owed]);
  const signalled = await deps.messagingService.notifyDeviceRevoked(userId, deviceId);
  return { purge, recordedReason, signalled, routesOwed: failed > 0 };
}
