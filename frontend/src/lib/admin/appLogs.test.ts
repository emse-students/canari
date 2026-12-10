import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.fn<(url: string) => Promise<Response>>();
vi.mock('$lib/utils/apiFetch', () => ({ apiFetch: (u: string) => apiFetch(u) }));
vi.mock('$lib/utils/apiUrl', () => ({ coreUrl: () => 'https://core.test' }));

import { fetchAppLogText, listAppLogs, receivedLogFileName } from './appLogs';

beforeEach(() => apiFetch.mockReset());

describe('the received logs', () => {
  it('lists from the admin route', async () => {
    apiFetch.mockResolvedValue(new Response('[]'));
    await expect(listAppLogs()).resolves.toEqual([]);
    expect(apiFetch).toHaveBeenCalledWith('https://core.test/api/users/admin/app-logs');
  });

  it('types a refusal by its status', async () => {
    apiFetch.mockResolvedValue(new Response('{}', { status: 403 }));
    await expect(fetchAppLogText('abc')).rejects.toMatchObject({ status: 403 });
  });

  it('names the saved file without the member', () => {
    expect(
      receivedLogFileName({
        id: '12345678-aaaa',
        userId: 'someone',
        appVersion: '1.10.0',
        platform: 'web',
        sizeBytes: 1,
        receivedAt: '2026-12-09T10:00:00.000Z',
      })
    ).toBe('canari-log-1.10.0-web-20261209-12345678.txt');
  });
});
