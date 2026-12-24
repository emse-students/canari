/// <reference types="jest" />

import { RENOTIFY_MAX_DEVICES, pickRenotifyTargets, renotifyClaimKey } from './stale-add-renotify';

const dev = (userId: string, deviceId: string) => ({ userId, deviceId });

describe('pickRenotifyTargets', () => {
  const refuser = dev('uStale', 'dStale');
  const requester = dev('uNew', 'dNew');

  it('excludes the refusing device, the requester and every device with a commit still queued', () => {
    const roster = [
      refuser,
      requester,
      dev('uA', 'dA'),
      dev('uB', 'dB'),
      dev('UC', 'dC'), // case differs from the queue row below
    ];
    const pick = pickRenotifyTargets(roster, refuser, requester, new Set(['ub:dB', 'uc:dC']));
    expect(pick.targets).toEqual([dev('uA', 'dA')]);
    expect(pick).toMatchObject({ excludedRefuser: 1, excludedRequester: 1, excludedStale: 2 });
  });

  it("keeps the refuser's OTHER device of the same account (only the failing device is excluded)", () => {
    const pick = pickRenotifyTargets(
      [refuser, dev('uStale', 'dOther')],
      refuser,
      requester,
      new Set()
    );
    expect(pick.targets).toEqual([dev('uStale', 'dOther')]);
  });

  it('bounds the fan-out deterministically and counts what it left out', () => {
    const roster = Array.from({ length: RENOTIFY_MAX_DEVICES + 3 }, (_, i) =>
      dev('u' + String(i).padStart(2, '0'), 'd')
    );
    const pick = pickRenotifyTargets([...roster].reverse(), refuser, requester, new Set());
    expect(pick.targets).toHaveLength(RENOTIFY_MAX_DEVICES);
    expect(pick.targets[0]).toEqual(roster[0]);
    expect(pick.overCap).toBe(3);
  });

  it('keys the claim by group and requester', () => {
    expect(renotifyClaimKey('g', 'u:d')).toBe('welcome_renotify:g:u:d');
  });
});
