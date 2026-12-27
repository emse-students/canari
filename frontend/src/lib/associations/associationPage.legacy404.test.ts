import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A 404 on `GET associations/slug/:slug/page` is an unknown slug OR an estate older than the route
 * (legacy-compatibility.md). The client does not fall back to the four old reads; it ACCUSES with a
 * `[LEGACY]` line before the error surfaces as "not found", and every other failure stays silent here.
 */
const request = vi.fn();
const warn = vi.hoisted(() => vi.fn());

vi.mock('$lib/utils/apiFetch', () => ({ apiFetch: (...a: unknown[]) => request(...a) }));
vi.mock('$lib/stores/auth', () => ({ getToken: () => 'tok' }));
vi.mock('$lib/utils/apiUrl', () => ({ coreUrl: (p: string) => p, socialUrl: () => '' }));
vi.mock('$lib/utils/fileDownload', () => ({ downloadDecryptedFile: vi.fn() }));
vi.mock('$lib/utils/Log', () => ({ Log: { d: vi.fn(), i: vi.fn(), w: warn } }));
vi.mock('$lib/stores/connectivity.svelte', () => ({
  connectivity: { onReconnect: () => () => {} },
}));

import { getAssociationPageBySlug } from './api';

const answer = (status: number, body = '') => new Response(body, { status });

beforeEach(() => {
  request.mockReset();
  warn.mockClear();
});

describe('getAssociationPageBySlug', () => {
  it('logs a [LEGACY] line on a 404 and still throws, with no second read', async () => {
    request.mockResolvedValue(answer(404, 'Not Found'));
    await expect(getAssociationPageBySlug('bde')).rejects.toMatchObject({ status: 404 });
    expect(request).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][1])).toContain('[LEGACY]');
  });

  it('says nothing about a 500: that is not the route missing', async () => {
    request.mockResolvedValue(answer(500, 'boom'));
    await expect(getAssociationPageBySlug('bde')).rejects.toMatchObject({ status: 500 });
    expect(warn).not.toHaveBeenCalled();
  });

  it('answers the page on a 200', async () => {
    request.mockResolvedValue(answer(200, JSON.stringify({ association: { id: 'a1' } })));
    await expect(getAssociationPageBySlug('bde')).resolves.toMatchObject({
      association: { id: 'a1' },
    });
    expect(request.mock.calls[0][0]).toBe('/api/associations/slug/bde/page');
  });
});
