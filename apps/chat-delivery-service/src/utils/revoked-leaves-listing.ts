import { In, type Repository } from 'typeorm';
import type { DeviceGroupMembership } from '../entities/device-group-membership.entity';
import type { RevokedDevice } from '../entities/revoked-device.entity';
import type { RevokedDeviceGroup } from '../entities/revoked-device-group.entity';
import { activeRevocationWhere } from './revocation';
import { asciiLowercase, canonicalDeviceKey } from './sanitize';

/** The repositories {@link readRevokedLeavesListing} reads. */
export interface RevokedLeavesListingDeps {
  deviceGroupRepo: Pick<Repository<DeviceGroupMembership>, 'find'>;
  revokedDeviceGroupRepo: Pick<Repository<RevokedDeviceGroup>, 'find'>;
  revokedDeviceRepo: Pick<Repository<RevokedDevice>, 'find'>;
}

/** What `GET .../revoked-leaves` answers: the revoked devices among the group's rows, and the rows. */
export interface RevokedLeavesListing {
  revoked: { userId: string; deviceId: string }[];
  held: string[];
}

/**
 * The revoked devices among a group's OWN device rows, and the device keys those rows cover.
 *
 * ONE READER FOR TWO DOORS: the member route (`GET mls/groups/:groupId/revoked-leaves`, gated on the
 * caller holding a seat) and the internal bulk route (`POST internal/mls/revoked-leaves-lists`, gated
 * on the internal secret after social-service asserted community membership). Both answer the same
 * thing, so the two can never drift - see `members.controller.ts` for what the answer means.
 *
 * Each read stops one row past `max`: enough to know the bound is crossed, never the whole table.
 *
 * @returns the listing, or `null` when the group holds MORE than `max` rows - refused, never
 *   truncated, since an answer missing its tail would read as "not revoked".
 */
export async function readRevokedLeavesListing(
  deps: RevokedLeavesListingDeps,
  groupId: string,
  max: number
): Promise<RevokedLeavesListing | null> {
  const [deviceRows, revokedHeldRows] = await Promise.all([
    deps.deviceGroupRepo.find({
      where: { groupId, status: 'active' as const },
      select: { userId: true, deviceId: true },
      take: max + 1,
    }),
    deps.revokedDeviceGroupRepo.find({
      where: { groupId },
      select: { userId: true, deviceId: true },
      take: max + 1,
    }),
  ]);
  if (deviceRows.length + revokedHeldRows.length > max) return null;

  const held = [...new Set(deviceRows.map((r) => canonicalDeviceKey(r.userId, r.deviceId)))];
  const candidates = [...deviceRows, ...revokedHeldRows];
  const candidateKeys = new Set(candidates.map((r) => canonicalDeviceKey(r.userId, r.deviceId)));

  let rows: Pick<RevokedDevice, 'userId' | 'deviceId'>[] = [];
  if (candidates.length > 0) {
    const users = [...new Set(candidates.flatMap((r) => [r.userId, asciiLowercase(r.userId)]))];
    const devices = [...new Set(candidates.map((r) => r.deviceId))];
    rows = await deps.revokedDeviceRepo.find({
      // Users x devices over-approximates the pairs; the exact pair is checked just below.
      where: activeRevocationWhere({ userId: In(users), deviceId: In(devices) }),
      select: { userId: true, deviceId: true },
    });
  }
  const named = new Set<string>();
  const revoked: { userId: string; deviceId: string }[] = [];
  for (const r of rows) {
    const key = canonicalDeviceKey(r.userId, r.deviceId);
    if (!candidateKeys.has(key) || named.has(key)) continue;
    named.add(key);
    revoked.push({ userId: asciiLowercase(r.userId), deviceId: r.deviceId });
  }
  return { revoked, held };
}
