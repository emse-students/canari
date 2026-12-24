/// <reference types="jest" />

import { RENOTIFY_MAX_DEVICES, pickRenotifyTargets, renotifyClaimKey } from './stale-add-renotify';

const dev = (userId: string, deviceId: string) => ({ userId, deviceId });
const wakeOf = (...ds: { userId: string; deviceId: string }[]) =>
  new Set(ds.map((d) => `${d.userId.trim().toLowerCase()}:${d.deviceId}`));

describe('pickRenotifyTargets', () => {
  const refuser = dev('uStale', 'dStale');
  const requester = dev('uNew', 'dNew');

  it('excludes the refusing device, the requester, devices known behind and devices with no Android token', () => {
    const roster = [
      refuser,
      requester,
      dev('uA', 'dA'),
      dev('uB', 'dB'),
      dev('UC', 'dC'), // case differs from the queue row below
      dev('uWeb', 'dWeb'),
    ];
    const pick = pickRenotifyTargets(
      roster,
      refuser,
      requester,
      new Set(['ub:dB', 'uc:dC']),
      wakeOf(refuser, requester, dev('uA', 'dA'), dev('uB', 'dB'), dev('UC', 'dC'))
    );
    expect(pick.targets).toEqual([dev('uA', 'dA')]);
    expect(pick).toMatchObject({
      excludedRefuser: 1,
      excludedRequester: 1,
      excludedStale: 2,
      excludedNoToken: 1,
    });
  });

  it("keeps the refuser's OTHER device of the same account (only the failing device is excluded)", () => {
    const sibling = dev('uStale', 'dOther');
    const pick = pickRenotifyTargets(
      [refuser, sibling],
      refuser,
      requester,
      new Set(),
      wakeOf(sibling)
    );
    expect(pick.targets).toEqual([sibling]);
  });

  it('caps AFTER the wakeable filter: seats with no Android token do not eat the cap', () => {
    const noToken = Array.from({ length: 5 }, (_, i) => dev('a' + i, 'd'));
    const android = Array.from({ length: RENOTIFY_MAX_DEVICES + 3 }, (_, i) =>
      dev('z' + String(i).padStart(2, '0'), 'd')
    );
    const pick = pickRenotifyTargets(
      [...noToken, ...android].reverse(),
      refuser,
      requester,
      new Set(),
      wakeOf(...android)
    );
    expect(pick.targets).toHaveLength(RENOTIFY_MAX_DEVICES);
    expect(pick.targets.every((t) => t.userId.startsWith('z'))).toBe(true);
    expect(pick.targets[0]).toEqual(android[0]);
    expect(pick.excludedNoToken).toBe(5);
    expect(pick.overCap).toBe(3);
  });

  it('keys the claim by group and requester', () => {
    expect(renotifyClaimKey('g', 'u:d')).toBe('welcome_renotify:g:u:d');
  });
});
