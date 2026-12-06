import * as crypto from 'crypto';
import type { DataSource } from 'typeorm';
import type { MessagingService } from '../services/messaging.service';
import { upsertRevocation } from './revocation';
import type { RevocationReason } from '../entities/revoked-device.entity';

/** What {@link banAndPurgeDevice} did, for the caller's one log line and answer. */
export interface DeviceBanOutcome {
  purge: Awaited<ReturnType<MessagingService['purgeDeviceFootprintRows']>>;
  /** The cause the ban row holds now: an owner's active ban is never downgraded. */
  recordedReason: RevocationReason;
  /** Whether a live socket of the device was told at once (`device_revoked`). */
  signalled: boolean;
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
 *    question reads, so the members' clients can still name its leaf to remove it;
 * 2. the id is banned (`revoked_device`), the cause merged in ONE statement ({@link upsertRevocation});
 *    an active ban is what the roster answers as `revoked`, and what `removeStrayLeaves` and the key
 *    groups' roster pass remove the leaf on - the tree half no server can do;
 * 3. its Redis routes go (`dropUnseatedRoutes`) - AFTER the ban, so a Redis that fails here can
 *    never leave the device unbanned: both durable halves are written before the one that can fail
 *    on another store. A failed drop is accused per group there;
 * 4. a live socket of the device is told (`device_revoked`) - EVEN WHEN 3 FAILED: the device is
 *    banned whatever Redis did, and only then is the drop's failure thrown, so the caller answers it.
 *
 * Idempotent: a second call purges nothing more, re-stamps the ban's date, and drops any route the
 * first left - found off Redis, not off the rows the first call deleted.
 */
export async function banAndPurgeDevice(
  deps: {
    messagingService: Pick<
      MessagingService,
      'purgeDeviceFootprintRows' | 'dropUnseatedRoutes' | 'notifyDeviceRevoked'
    >;
    dataSource: Pick<DataSource, 'query'>;
  },
  userId: string,
  deviceId: string,
  reason: RevocationReason
): Promise<DeviceBanOutcome> {
  const purge = await deps.messagingService.purgeDeviceFootprintRows(userId, deviceId, {
    recordKeyGroupsHeld: true,
  });
  const recordedReason = await upsertRevocation(
    deps.dataSource,
    userId,
    deviceId,
    reason,
    crypto.randomUUID()
  );
  let routeFailure: { error: unknown } | undefined;
  try {
    await deps.messagingService.dropUnseatedRoutes(userId, deviceId);
  } catch (error) {
    // Accused per group where it failed; held until the device is told, then thrown.
    routeFailure = { error };
  }
  const signalled = await deps.messagingService.notifyDeviceRevoked(userId, deviceId);
  if (routeFailure) throw routeFailure.error;
  return { purge, recordedReason, signalled };
}
