import { afterEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('$lib/utils/apiFetch', () => api);
vi.mock('$lib/utils/apiUrl', () => ({ coreUrl: () => 'https://core.test' }));

import { fetchAccountTotals, isAccountTotals } from './accountTotals';

afterEach(() => vi.clearAllMocks());

const answer = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));

describe('the account totals', () => {
  it('reads the documented answer from core-service', async () => {
    const body = {
      total: 12,
      monthly: [{ month: '2026-12', created: 3 }],
      byCampus: [{ campus: 'gardanne', accounts: 12 }],
    };
    api.apiFetch.mockReturnValue(answer(body));
    expect(await fetchAccountTotals()).toEqual(body);
    expect(api.apiFetch).toHaveBeenCalledWith('https://core.test/api/users/admin/account-totals');
  });

  it('is NOT MEASURED (null), never a zero, when the service refuses or answers another shape', async () => {
    api.apiFetch.mockReturnValue(answer({}, 503));
    expect(await fetchAccountTotals()).toBeNull();
    api.apiFetch.mockReturnValue(answer({ total: 1, monthly: [] }));
    expect(await fetchAccountTotals()).toBeNull();
    api.apiFetch.mockReturnValue(answer({ days: [] }));
    expect(await fetchAccountTotals()).toBeNull();
    api.apiFetch.mockRejectedValue(new Error('offline'));
    expect(await fetchAccountTotals()).toBeNull();
  });

  it('checks the shape, month by month', () => {
    expect(isAccountTotals({ total: 1, monthly: [{ month: '2026-12', created: '3' }] })).toBe(
      false
    );
    expect(isAccountTotals({ total: 1, monthly: [], byCampus: [] })).toBe(true);
  });
});
