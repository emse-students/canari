// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const sealed = vi.hoisted(() => ({ rows: new Map<string, unknown>() }));
vi.mock('$lib/stores/user', () => ({ getSavedUserId: () => 'me' }));
vi.mock('$lib/db', () => ({
  getStorage: async (userId: string) => ({
    saveFeedPage: async (key: string, payload: unknown) => {
      sealed.rows.set(`${userId}/${key}`, JSON.parse(JSON.stringify(payload)));
    },
    getFeedPage: async (key: string) => sealed.rows.get(`${userId}/${key}`) ?? null,
    deleteFeedPage: async (key: string) => (sealed.rows.delete(`${userId}/${key}`) ? 1 : 0),
  }),
}));

import { bindLocalCopies } from '$lib/localCopies/localCopyStore.svelte';
import { endPeerNames } from '$lib/utils/users/peerNameDirectory';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { createLastAnswerCache, isTransportFailure } from './lastAnswerCache';

const ME = { userId: 'me', deviceKeyB64: 'KEY' };
const settle = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
};
const make = (slot: string, max = 2) =>
  createLastAnswerCache<string>({
    slot,
    max,
    parse: (v) => (typeof v === 'string' ? v : null),
  });

async function restart() {
  bindLocalCopies({ userId: 'other', deviceKeyB64: 'K2' });
  await settle();
  bindLocalCopies(ME);
  await settle();
}

describe('createLastAnswerCache', () => {
  beforeEach(async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    localStorage.clear();
    sealed.rows.clear();
    bindLocalCopies(null);
    bindLocalCopies(ME);
    await settle();
  });

  it('serves a remembered answer after a cold start, sealed and never in localStorage', async () => {
    const cache = make('copy:t1');
    await cache.remember('k', 'secret-answer');
    await settle();
    expect(JSON.stringify({ ...localStorage })).not.toContain('secret-answer');
    await restart();
    expect(await cache.recall('k')).toBe('secret-answer');
  });

  it('keeps the newest keys only', async () => {
    const cache = make('copy:t2', 2);
    await cache.remember('a', '1');
    await cache.remember('b', '2');
    await cache.remember('c', '3');
    await settle();
    await restart();
    expect(await cache.recall('a')).toBeNull();
    expect(await cache.recall('c')).toBe('3');
  });

  it('serves nothing while no key is in hand', async () => {
    const cache = make('copy:t3');
    await cache.remember('k', 'v');
    bindLocalCopies(null);
    expect(await cache.recall('k')).toBeNull();
  });

  it('is gone with the account: a sign-out empties it', async () => {
    const cache = make('copy:t4');
    await cache.remember('k', 'mine');
    await settle();
    endPeerNames('test');
    bindLocalCopies(null);
    bindLocalCopies(ME);
    await settle();
    expect(await cache.recall('k')).toBeNull();
  });

  it('forgets a key', async () => {
    const cache = make('copy:t5');
    await cache.remember('k', 'v');
    cache.forget('k');
    expect(await cache.recall('k')).toBeNull();
  });
});

describe('isTransportFailure', () => {
  it('treats an answered refusal as an answer and a missing answer as transport', () => {
    expect(isTransportFailure(new TypeError('Failed to fetch'))).toBe(true);
    expect(isTransportFailure(new ApiRefusalError(403, null, 'no'))).toBe(false);
    expect(isTransportFailure(new ApiRefusalError(401, null, 'no'))).toBe(false);
    expect(isTransportFailure(new ApiRefusalError(503, null, 'down'))).toBe(true);
  });
});
