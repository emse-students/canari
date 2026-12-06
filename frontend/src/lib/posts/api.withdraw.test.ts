/**
 * What the queue's two withdrawals send and how they read the answer: a comment moderation already
 * removed answers 410, which is "nothing left to take back" (what the member asked for), never a
 * failure that would keep the line on the screen for ever; an edit's answer carries `landed`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';

const fetched = vi.hoisted(() => ({
  res: null as Response | null,
  calls: [] as Array<{ url: string; init: RequestInit }>,
}));
vi.mock('$lib/utils/apiFetch', () => ({
  apiFetch: vi.fn(async (url: string, init: RequestInit) => {
    fetched.calls.push({ url, init });
    return fetched.res;
  }),
}));

import { withdrawComment, withdrawEdit } from './api';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

describe('withdrawComment', () => {
  beforeEach(() => {
    fetched.calls = [];
  });

  it('posts the media to the comment route and returns its answer', async () => {
    fetched.res = json({ ok: true, deleted: true });
    await expect(withdrawComment('p1', 'c1', ['m1'])).resolves.toEqual({ ok: true, deleted: true });
    expect(fetched.calls[0].url).toBe('/api/posts/p1/comments/c1/withdraw');
    expect(JSON.parse(String(fetched.calls[0].init.body))).toEqual({ mediaIds: ['m1'] });
  });

  it('S3: a 410 (moderation removed it) reads as taken back, not as a failure', async () => {
    fetched.res = json({ statusCode: 410, message: 'This comment was removed by moderation' }, 410);
    await expect(withdrawComment('p1', 'c1', [])).resolves.toEqual({ ok: true, deleted: false });
  });

  it('any other refusal still throws', async () => {
    fetched.res = json({ statusCode: 409, message: 'not yours' }, 409);
    await expect(withdrawComment('p1', 'c1', [])).rejects.toBeInstanceOf(ApiRefusalError);
  });
});

describe('withdrawEdit', () => {
  it('posts to the edit route by the edit id and returns whether it landed, with the post', async () => {
    fetched.calls = [];
    fetched.res = json({ ok: true, landed: true, post: { id: 'p1' } });
    await expect(withdrawEdit('p1', 'e1', ['m1'])).resolves.toEqual({
      ok: true,
      landed: true,
      post: { id: 'p1' },
    });
    expect(fetched.calls[0].url).toBe('/api/posts/p1/edits/e1/withdraw');
    expect(JSON.parse(String(fetched.calls[0].init.body))).toEqual({ mediaIds: ['m1'] });
  });
});
