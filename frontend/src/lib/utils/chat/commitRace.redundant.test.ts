import { describe, expect, it, vi } from 'vitest';
import { CommitRefusedError } from '$lib/mls-client/CommitRefusedError';
import type { IMlsService } from '$lib/mls-client/IMlsService';
import { addDevicesRebuildingOnRace } from './commitRace';

/**
 * A BULK ADD REFUSED FOR DEVICES WHOSE SEAT ALREADY HOLDS ITS ANSWER (`admit_redundant`) is rebuilt
 * WITHOUT them - each pass drops at least one device, the same proof of progress as `admit_refused`
 * - and none left is nothing owed, never a refusal that ends the gesture (nit 2 of the review of
 * #4392).
 */
const G = 'g1234567-0000-4000-8000-000000000001';
const kp = new Uint8Array([1]);
const A = { userId: 'ua', deviceId: 'da', keyPackage: kp };
const B = { userId: 'ub', deviceId: 'db', keyPackage: kp };

function mls(addMembersBulk: IMlsService['addMembersBulk']): IMlsService {
  return {
    runUnderMlsLock: <T>(fn: () => Promise<T>) => fn(),
    // A tree holding none of the candidates: decided locally, no confirmation asked.
    getGroupMemberIdentities: vi.fn().mockResolvedValue(['self:me']),
    getEpoch: vi.fn().mockReturnValue(4),
    addMembersBulk,
  } as unknown as IMlsService;
}

const redundant = (...devices: Array<{ userId: string; deviceId: string }>) =>
  new CommitRefusedError('admit_redundant', 4, 4, null, null, devices);

describe('addDevicesRebuildingOnRace - admit_redundant', () => {
  it('rebuilds the Add without the devices the refusal names', async () => {
    const bulk = vi
      .fn()
      .mockRejectedValueOnce(redundant({ userId: 'ua', deviceId: 'da' }))
      .mockResolvedValueOnce({ addedDeviceIds: ['db'], skipped: [] });

    const result = await addDevicesRebuildingOnRace(mls(bulk), G, 'self', [A, B], () => {});

    expect(result).toMatchObject({ kind: 'added', addedDeviceIds: ['db'] });
    expect(bulk).toHaveBeenCalledTimes(2);
    expect(bulk.mock.calls[1][1]).toEqual([B]);
  });

  it('answers already-in-tree when every device is answered by its seat - no Add', async () => {
    const bulk = vi
      .fn()
      .mockRejectedValueOnce(
        redundant({ userId: 'ua', deviceId: 'da' }, { userId: 'ub', deviceId: 'db' })
      );

    const result = await addDevicesRebuildingOnRace(mls(bulk), G, 'self', [A, B], () => {});

    expect(result).toEqual({ kind: 'already-in-tree', notAdmitted: [] });
    expect(bulk).toHaveBeenCalledTimes(1);
  });

  it('a refusal naming no device the Add offered leaves as thrown - it proves nothing', async () => {
    const refusal = redundant({ userId: 'uz', deviceId: 'dz' });
    const bulk = vi.fn().mockRejectedValueOnce(refusal);

    await expect(addDevicesRebuildingOnRace(mls(bulk), G, 'self', [A, B], () => {})).rejects.toBe(
      refusal
    );
  });
});
