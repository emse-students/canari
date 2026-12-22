import { afterEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('$lib/utils/apiFetch', () => api);
vi.mock('$lib/utils/apiUrl', () => ({ coreUrl: () => 'https://core.test' }));

import { fetchServiceHealth, isServiceHealth } from './serviceHealth';

afterEach(() => vi.clearAllMocks());

describe('fetchServiceHealth', () => {
  it('returns the rows in display order', async () => {
    api.apiFetch.mockResolvedValue(
      new Response(
        JSON.stringify({
          services: [
            { id: 'media', ok: true, ms: 4 },
            { id: 'core', ok: false, ms: null },
          ],
        })
      )
    );
    expect((await fetchServiceHealth())?.map((r) => r.id)).toEqual(['core', 'media']);
    expect(api.apiFetch).toHaveBeenCalledWith('https://core.test/api/users/admin/service-health');
  });

  it('is null (not measured) on a refusal, a transport failure and a wrong shape', async () => {
    api.apiFetch.mockResolvedValueOnce(new Response('{}', { status: 503 }));
    expect(await fetchServiceHealth()).toBeNull();
    api.apiFetch.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    expect(await fetchServiceHealth()).toBeNull();
    api.apiFetch.mockResolvedValueOnce(new Response('{"services":[{"id":"nope"}]}'));
    expect(await fetchServiceHealth()).toBeNull();
  });

  it('refuses a row naming an unknown service', () => {
    expect(isServiceHealth({ services: [{ id: 'x', ok: true, ms: 1 }] })).toBe(false);
  });
});
