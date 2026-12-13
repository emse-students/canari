/**
 * THE CLIENT ASKS FOR REPLAYS ONLY WHEN THE SERVER SWITCH READS ON (owner, 2026-11-09): `withReplays`
 * is on the wire exactly then, on the lists and on a post read by id; a list that cannot draw one
 * passes `false`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mode = vi.hoisted(() => ({ value: 'off' as 'off' | 'on', settled: true }));
const refresh = vi.hoisted(() => vi.fn(async () => undefined));
const calls = vi.hoisted(() => ({ urls: [] as string[] }));
vi.mock('$lib/stores/appVersionCheck.svelte', () => ({
  isVersionVerdictSettled: () => mode.settled,
  refreshAppVersionCheck: refresh,
  serverLiveReplaysMode: () => mode.value,
  serverRankedFeeds: () => false,
}));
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
  mode.value = 'off';
  mode.settled = true;
  refresh.mockClear();
});

describe('withReplays', () => {
  it('is in the query only when asked', () => {
    expect(buildListPostsSearchParams({ withReplays: true })).toBe('?withReplays=true');
    expect(buildListPostsSearchParams({ withReplays: false })).toBe('');
    expect(buildListPostsSearchParams({})).toBe('');
  });
  it('listPosts never asks with the switch off', async () => {
    await listPosts({ kind: 'reel' });
    expect(calls.urls[0]).not.toContain('withReplays');
  });
  it('listPosts asks with the switch on, unless the caller says it cannot draw one', async () => {
    mode.value = 'on';
    await listPosts({ kind: 'reel' });
    await listPosts({ withReplays: false });
    expect(calls.urls[0]).toContain('withReplays=true');
    expect(calls.urls[1]).not.toContain('withReplays');
  });
  it('getPost asks only with the switch on', async () => {
    await getPost('p1').catch(() => {});
    mode.value = 'on';
    await getPost('p2').catch(() => {});
    expect(calls.urls[0]).not.toContain('withReplays');
    expect(calls.urls[1]).toContain('withReplays=true');
  });

  describe('on a COLD load, before /api/version has answered', () => {
    // The first read used to leave with the default `off` and omit a person's replay posts until an
    // in-app navigation re-read them (found on dev 1.10.1-alpha.5).
    beforeEach(() => {
      mode.settled = false;
      refresh.mockImplementation(async () => {
        mode.settled = true;
        mode.value = 'on';
        return undefined;
      });
    });
    it('a profile list waits for the answer, then asks for replays', async () => {
      await listPublishedBy({ kind: 'person', id: 'u1' } as never, null);
      expect(refresh).toHaveBeenCalledTimes(1);
      expect(calls.urls[0]).toContain('withReplays=true');
    });
    it('the feed and a post read wait too', async () => {
      await listPosts({ kind: 'reel' });
      mode.settled = false;
      await getPost('p1').catch(() => {});
      expect(refresh).toHaveBeenCalledTimes(2);
      expect(calls.urls[0]).toContain('withReplays=true');
      expect(calls.urls[1]).toContain('withReplays=true');
    });
    it('an answer that settles on off asks without replays, and a settled check is not awaited again', async () => {
      refresh.mockImplementation(async () => {
        mode.settled = true;
        return undefined;
      });
      await listPublishedBy({ kind: 'person', id: 'u1' } as never, null);
      await listPublishedBy({ kind: 'person', id: 'u1' } as never, null);
      expect(refresh).toHaveBeenCalledTimes(1);
      expect(calls.urls.every((u) => !u.includes('withReplays'))).toBe(true);
    });
  });
});
