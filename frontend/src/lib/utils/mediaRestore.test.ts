// @vitest-environment happy-dom
/**
 * The re-upload of a media the server's retention took, from this device's own ciphertext copy.
 * The cases that matter: exactly one upload under the SAME id when a copy exists, none without one,
 * and every refusal or failure logged and swallowed.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { appendLogMock } = vi.hoisted(() => ({ appendLogMock: vi.fn() }));
vi.mock('$lib/utils/sessionLog', () => ({ appendLog: appendLogMock }));

import { restoreFromLocalCopies } from './mediaRestore';
import { cipherCacheKey } from './mediaCacheLedger';

const BASE = 'https://delivery.example.com';
const ID = '11111111-1111-4111-8111-111111111111';
const fetchMock = vi.fn();
const getToken = () => Promise.resolve('tok');

/** A Cache API holding `copies` (mediaId -> bytes). */
function stubCaches(copies: Record<string, number>): void {
  vi.stubGlobal('caches', {
    open: async () => ({
      match: async (key: string) => {
        const id = Object.keys(copies).find((c) => key === cipherCacheKey(BASE, c));
        return id ? new Response(new Uint8Array(copies[id]).buffer) : undefined;
      },
    }),
  });
}

beforeEach(() => {
  fetchMock.mockReset();
  appendLogMock.mockReset();
  fetchMock.mockResolvedValue(new Response(JSON.stringify({ restored: true }), { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
});

describe('restoreFromLocalCopies', () => {
  it('uploads the local copy ONCE, under the same id, and logs the restore', async () => {
    stubCaches({ [ID]: 64 });

    const out = await restoreFromLocalCopies([ID], BASE, getToken);

    expect(out).toEqual({ [ID]: 'restored' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(`${BASE}/api/media/restore/${ID}`);
    expect(fetchMock.mock.calls[0][1].method).toBe('POST');
    expect(appendLogMock.mock.calls.flat().join('\n')).toContain('restored from the local copy');
  });

  it('uploads nothing for an id this device holds no copy of', async () => {
    stubCaches({});
    const out = await restoreFromLocalCopies([ID], BASE, getToken);
    expect(out).toEqual({ [ID]: 'no-copy' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not upload a copy larger than one request', async () => {
    stubCaches({ [ID]: 8 * 1024 * 1024 + 1 });
    const out = await restoreFromLocalCopies([ID], BASE, getToken);
    expect(out).toEqual({ [ID]: 'too-large' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('logs and leaves gone a refusal of the server', async () => {
    stubCaches({ [ID]: 64 });
    fetchMock.mockResolvedValue(new Response('', { status: 403 }));
    const out = await restoreFromLocalCopies([ID], BASE, getToken);
    expect(out).toEqual({ [ID]: 'refused' });
    expect(appendLogMock.mock.calls.flat().join('\n')).toContain('refused by the server (403)');
  });

  it('logs a failed upload and never throws', async () => {
    stubCaches({ [ID]: 64 });
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(restoreFromLocalCopies([ID], BASE, getToken)).resolves.toEqual({ [ID]: 'failed' });
    expect(appendLogMock.mock.calls.flat().join('\n')).toContain('the re-upload failed');
  });

  it('reports an object the server already holds as already', async () => {
    stubCaches({ [ID]: 64 });
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ restored: false }), { status: 200 }));
    await expect(restoreFromLocalCopies([ID], BASE, getToken)).resolves.toEqual({
      [ID]: 'already',
    });
  });
});
