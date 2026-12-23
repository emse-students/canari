import { describe, it, expect, vi, beforeEach } from 'vitest';

const apiFetch = vi.fn();
vi.mock('$lib/utils/apiFetch', () => ({ apiFetch: (...a: unknown[]) => apiFetch(...a) }));
vi.mock('$lib/utils/apiUrl', () => ({ socialUrl: () => 'https://x.test' }));

import { listPinnableSpaces, listSpacePins } from './api';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'x-canari-origin': 'gateway' },
  });

beforeEach(() => apiFetch.mockReset());

describe('listSpacePins', () => {
  it('reads GET /api/posts/space-pins/:spaceId and hands back the entries in order', async () => {
    const entries = [
      { postId: 'p1', pinnedAt: '2026-12-01T10:00:00.000Z', state: 'shown' },
      { postId: 'p2', pinnedAt: '2026-12-02T10:00:00.000Z', state: 'pending' },
    ];
    apiFetch.mockResolvedValue(json(200, entries));
    expect(await listSpacePins('space-1')).toEqual(entries);
    expect(apiFetch.mock.calls[0][0]).toBe('https://x.test/api/posts/space-pins/space-1');
  });

  it('throws on a refusal (a caller who may not pin there)', async () => {
    apiFetch.mockResolvedValue(json(403, { code: 'space_pin_forbidden', message: 'no' }));
    await expect(listSpacePins('space-1')).rejects.toBeTruthy();
  });
});

describe('listPinnableSpaces', () => {
  it('reads GET /api/posts/space-pins/spaces', async () => {
    const spaces = [{ id: 's1', formation: 'ISMIN', campus: 'GARDANNE' }];
    apiFetch.mockResolvedValue(json(200, spaces));
    expect(await listPinnableSpaces()).toEqual(spaces);
    expect(apiFetch.mock.calls[0][0]).toBe('https://x.test/api/posts/space-pins/spaces');
  });
});
