import { describe, it, expect, vi, beforeEach } from 'vitest';

const apiFetch = vi.fn();
vi.mock('$lib/utils/apiFetch', () => ({ apiFetch: (...a: unknown[]) => apiFetch(...a) }));
vi.mock('$lib/utils/apiUrl', () => ({ socialUrl: () => 'https://x.test' }));

import { getPostsByIds, POSTS_BY_IDS_MAX, resetPostsByIdsRouteMemory } from './api';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'x-canari-origin': 'gateway' },
  });

beforeEach(() => {
  apiFetch.mockReset();
  resetPostsByIdsRouteMemory();
});

describe('getPostsByIds', () => {
  it('sends N ids in ONE POST and hands back each answer', async () => {
    apiFetch.mockImplementation((_u: string, init: { body: string }) => {
      const { ids } = JSON.parse(init.body) as { ids: string[] };
      return Promise.resolve(
        json(200, { results: Object.fromEntries(ids.map((i) => [i, { post: { id: i } }])) })
      );
    });
    const out = await getPostsByIds([id(1), id(2), id(3), id(1)]);
    expect(apiFetch).toHaveBeenCalledTimes(1);
    expect(apiFetch.mock.calls[0][0]).toBe('https://x.test/api/posts/by-ids');
    expect(Object.keys(out ?? {})).toHaveLength(3);
  });

  it('chunks to the cap the server refuses over', async () => {
    apiFetch.mockImplementation(() => Promise.resolve(json(200, { results: {} })));
    await getPostsByIds(Array.from({ length: POSTS_BY_IDS_MAX + 1 }, (_, i) => id(i)));
    expect(apiFetch).toHaveBeenCalledTimes(2);
  });

  it('answers null on a 404 and never asks again this session (an older server)', async () => {
    apiFetch.mockResolvedValue(json(404, { message: 'Cannot POST' }));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await getPostsByIds([id(1), id(2)])).toBeNull();
    expect(await getPostsByIds([id(1), id(2)])).toBeNull();
    expect(apiFetch).toHaveBeenCalledTimes(1);
  });

  it('throws on a 5xx rather than answering null', async () => {
    apiFetch.mockResolvedValue(json(503, { message: 'down' }));
    await expect(getPostsByIds([id(1), id(2)])).rejects.toMatchObject({ status: 503 });
  });
});
