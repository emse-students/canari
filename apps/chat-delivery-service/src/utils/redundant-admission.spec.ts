/// <reference types="jest" />

import type { EntityManager } from 'typeorm';
import { redundantAdmissions } from './redundant-admission';
import { DeviceGroupMembership } from '../entities/device-group-membership.entity';

const DEVICE = { userId: 'user-a', deviceId: 'dev-web' };

const judge = (seat: Record<string, unknown>, selfJoinOpen = true) => {
  const m = {
    getRepository: (entity: unknown) => ({
      find: jest.fn(async () => (entity === DeviceGroupMembership ? [seat] : [])),
    }),
  } as unknown as EntityManager;
  return redundantAdmissions(m, 'group-1', [DEVICE], { selfJoinOpen });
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
    const claimedAt = new Date();
    await expect(judge(pending({ selfJoinClaimedAt: claimedAt }))).resolves.toEqual([
      { ...DEVICE, cause: 'self_joining', claimedAt },
    ]);
  });

  it('honours it once the door is switched off: the claim binds nothing', async () => {
    await expect(judge(pending({ selfJoinClaimedAt: new Date() }), false)).resolves.toEqual([]);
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
