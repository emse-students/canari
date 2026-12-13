/**
 * A LIVE FEED PAGE HANDS WHAT IT SAYS OF THE READER'S FOLLOWS TO THE LEDGER'S HAND-OFF, FOR THE
 * READER IT WAS ASKED FOR (weak-network audit, C2). An answer landing after an account switch is
 * another reader's, and a post read by id is not a feed page.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const body = vi.hoisted(() => ({ rows: [] as unknown[] }));
vi.mock('$lib/stores/appVersionCheck.svelte', () => ({
  isVersionVerdictSettled: () => true,
  serverLiveReplaysMode: () => 'off',
  serverRankedFeeds: () => false,
}));
vi.mock('$lib/utils/apiFetch', () => ({
  apiFetch: vi.fn(
    async () =>
      new Response(JSON.stringify(body.rows), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
  ),
}));

import { setCurrentUserId } from '$lib/stores/userState.svelte';
import { clearServedFollows, takeServedFollow } from '$lib/follows/servedFollows';
import { listPosts } from './api';

afterEach(() => {
  clearServedFollows();
  setCurrentUserId(null);
});

describe('listPosts hands the stated follows over', () => {
  it('for the reader the page was asked for', async () => {
    setCurrentUserId('me');
    body.rows = [
      { id: 'p1', authorId: 'ann', authorFollow: 'pending' },
      { id: 'p2', authorId: 'bob', authorFollow: 'none' },
      { id: 'p3', authorId: 'old-server' },
    ];
    await listPosts({ feed: 'foryou' });

    expect(takeServedFollow('ann', 'me')).toBe('pending');
    expect(takeServedFollow('bob', 'me')).toBeNull();
    expect(takeServedFollow('old-server', 'me')).toBeUndefined();
  });

  it('never for a reader who signed in while it was on the wire', async () => {
    setCurrentUserId('me');
    body.rows = [{ id: 'p1', authorId: 'ann', authorFollow: 'accepted' }];
    const asked = listPosts({ feed: 'foryou' });
    setCurrentUserId('someone-else');
    await asked;

    expect(takeServedFollow('ann', 'someone-else')).toBeUndefined();
  });
});
