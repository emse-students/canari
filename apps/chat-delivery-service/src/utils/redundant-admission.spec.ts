/// <reference types="jest" />

import type { EntityManager } from 'typeorm';
import { redundantAdmissions } from './redundant-admission';
import { DeviceGroupMembership } from '../entities/device-group-membership.entity';

const DEVICE = { userId: 'user-a', deviceId: 'dev-web' };

const judge = (seat: Record<string, unknown>) => {
  const m = {
    getRepository: (entity: unknown) => ({
      find: jest.fn(async () => (entity === DeviceGroupMembership ? [seat] : [])),
    }),
  } as unknown as EntityManager;
  return redundantAdmissions(m, 'group-1', [DEVICE]);
};

const pending = (over: Record<string, unknown>) => ({
  ...DEVICE,
  status: 'pending',
  kickedAt: null,
  admittedAtEpoch: null,
  selfJoinClaimedAt: null,
  ...over,
});

describe('redundantAdmissions: a device joining by itself (D1)', () => {
  it('refuses an Add of a seat claimed by its own self-join', async () => {
    await expect(judge(pending({ selfJoinClaimedAt: new Date() }))).resolves.toEqual([
      { ...DEVICE, cause: 'self_joining' },
    ]);
  });

  it('honours the Add of an unclaimed pending seat', async () => {
    await expect(judge(pending({}))).resolves.toEqual([]);
  });

  it('honours the Add a kicked seat is owed, whatever it claimed before', async () => {
    await expect(
      judge(pending({ kickedAt: new Date(), selfJoinClaimedAt: new Date() }))
    ).resolves.toEqual([]);
  });
});
