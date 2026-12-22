import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountSuspendedError } from '$lib/stores/authErrors';

const apiFetch = vi.hoisted(() => vi.fn());
vi.mock('$lib/utils/apiFetch', () => ({ apiFetch }));
vi.mock('$lib/utils/apiUrl', () => ({ coreUrl: () => 'https://core.test' }));

const { probeSuspensionOnce, rearmSuspensionProbe } = await import('./suspensionProbe');

beforeEach(() => {
  apiFetch.mockReset();
  rearmSuspensionProbe();
});

describe('probeSuspensionOnce', () => {
  it('makes ONE authenticated read per outage, however many rungs fail', async () => {
    apiFetch.mockResolvedValue(new Response('{}'));

    await probeSuspensionOnce(() => {});
    await probeSuspensionOnce(() => {});
    await probeSuspensionOnce(() => {});

    expect(apiFetch).toHaveBeenCalledTimes(1);
    expect(String(apiFetch.mock.calls[0][0])).toContain('https://core.test/api/');
  });

  it('asks again after a socket opened (a new outage)', async () => {
    apiFetch.mockResolvedValue(new Response('{}'));
    await probeSuspensionOnce(() => {});
    rearmSuspensionProbe();
    await probeSuspensionOnce(() => {});
    expect(apiFetch).toHaveBeenCalledTimes(2);
  });

  it('says nothing more when the seam already noted the suspension, and logs any other failure', async () => {
    const log = vi.fn();
    apiFetch.mockRejectedValueOnce(new AccountSuspendedError());
    await probeSuspensionOnce(log);
    expect(log).toHaveBeenCalledTimes(1);

    rearmSuspensionProbe();
    apiFetch.mockRejectedValueOnce(new Error('boom'));
    await probeSuspensionOnce(log);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('no verdict'));
  });
});
