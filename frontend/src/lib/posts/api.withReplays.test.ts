/**
 * THE CLIENT ASKS FOR REPLAYS WHENEVER LIVES ARE COMPILED IN: the server's platform switch for replays
 * was removed (they are always on), so `withReplays` is on the wire on the lists and on a post read by
 * id unless the caller says it cannot draw one.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls = vi.hoisted(() => ({ urls: [] as string[] }));
vi.mock('$lib/utils/apiFetch', () => ({
  apiFetch: vi.fn(async (url: string) => {
    calls.urls.push(url);
    return new Response(
      JSON.stringify(url.includes('published-by') ? { posts: [], nextCursor: null } : []),
      {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }
    );
  }),
}));

import { buildListPostsSearchParams, getPost, listPosts, listPublishedBy } from './api';

beforeEach(() => {
  calls.urls = [];
});

describe('withReplays', () => {
  it('is in the query only when asked', () => {
    expect(buildListPostsSearchParams({ withReplays: true })).toBe('?withReplays=true');
    expect(buildListPostsSearchParams({ withReplays: false })).toBe('');
    expect(buildListPostsSearchParams({})).toBe('');
  });
  it('listPosts asks by default, unless the caller says it cannot draw one', async () => {
    await listPosts({ kind: 'reel' });
    await listPosts({ withReplays: false });
    expect(calls.urls[0]).toContain('withReplays=true');
    expect(calls.urls[1]).not.toContain('withReplays');
  });
  it('getPost and a profile list ask too, with no wait on /api/version', async () => {
    await getPost('p1').catch(() => {});
    await listPublishedBy({ kind: 'person', id: 'u1' } as never, null);
    expect(calls.urls[0]).toContain('withReplays=true');
    expect(calls.urls[1]).toContain('withReplays=true');
  });
});
