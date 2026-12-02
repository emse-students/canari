import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** Every `follow-statuses` call: the read the feed's rows now make unnecessary. */
const calls = vi.hoisted(() => [] as string[][]);
vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api')>()),
  getFollowStatuses: (ids: string[]) => {
    calls.push([...ids]);
    return Promise.resolve({});
  },
}));
vi.mock('$lib/users/blocks', () => ({
  listBlockedUsers: () => Promise.resolve([]),
  onBlocksChanged: () => () => {},
}));

import { setCurrentUserId } from '$lib/stores/userState.svelte';
import {
  ensureBlocksLoaded,
  ensurePersonStatus,
  personChipState,
  resetFollowState,
} from './followState.svelte';
import { noteServedFollows } from './servedFollows';

const turn = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * A feed page states where the reader stands with its authors (`authorFollow`), and the chips take
 * it instead of asking `me/follow-statuses` a round trip after the posts (weak-network audit, C2).
 * Counted in requests on a fake network, never in a clock.
 */
describe('follow chips fed by the feed page', () => {
  beforeEach(async () => {
    setCurrentUserId('me');
    ensureBlocksLoaded();
    await turn();
  });
  afterEach(() => {
    calls.length = 0;
    resetFollowState();
    setCurrentUserId(null);
  });

  it('draws every stated author with ZERO status requests', async () => {
    noteServedFollows(
      [
        { authorId: 'ann', authorFollow: 'accepted' },
        { authorId: 'bob', authorFollow: 'pending' },
        { authorId: 'cat', authorFollow: 'none' },
      ],
      'me'
    );
    for (const id of ['ann', 'bob', 'cat']) ensurePersonStatus(id);
    await turn();

    expect(calls).toEqual([]);
    expect(personChipState('ann')).toBe('accepted');
    expect(personChipState('bob')).toBe('pending');
    expect(personChipState('cat')).toBeNull();
  });

  it('asks as before for an author the page did not state (an older server, an unknown value)', async () => {
    noteServedFollows(
      [
        { authorId: 'ann', authorFollow: 'accepted' },
        { authorId: 'dan', authorFollow: 'something-newer' },
        { authorId: 'eve' },
      ],
      'me'
    );
    for (const id of ['ann', 'dan', 'eve']) ensurePersonStatus(id);
    await turn();

    expect(calls).toEqual([['dan', 'eve']]);
    expect(personChipState('ann')).toBe('accepted');
  });

  it('an answer noted for another reader is never taken (an account switch mid-request)', async () => {
    noteServedFollows([{ authorId: 'ann', authorFollow: 'accepted' }], 'someone-else');
    ensurePersonStatus('ann');
    await turn();

    expect(calls).toEqual([['ann']]);
  });

  it('a reset forgets what a page stated', async () => {
    noteServedFollows([{ authorId: 'ann', authorFollow: 'accepted' }], 'me');
    resetFollowState();
    ensurePersonStatus('ann');
    await turn();

    expect(calls).toEqual([['ann']]);
  });

  it('is taken once: the ledger owns the fact afterwards', async () => {
    noteServedFollows([{ authorId: 'ann', authorFollow: 'accepted' }], 'me');
    ensurePersonStatus('ann');
    noteServedFollows([{ authorId: 'ann', authorFollow: 'none' }], 'me');
    ensurePersonStatus('ann');
    await turn();

    expect(calls).toEqual([]);
    expect(personChipState('ann')).toBe('accepted');
  });
});
