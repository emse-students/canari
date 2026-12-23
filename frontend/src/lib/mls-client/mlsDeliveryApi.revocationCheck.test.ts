import { describe, expect, it, vi } from 'vitest';
import { SessionExpiredError } from '$lib/stores/auth';
import { MlsDeliveryApi } from './mlsDeliveryApi';
import { testServiceEnvironment } from '$lib/mls-client/mlsServiceEnvironment.testkit';

/**
 * A REVOCATION CHECK ON AN ENDED SESSION SENDS NOTHING AND SAYS SO AT INFO (web readings of
 * 2026-12-04). The token is refused before any request leaves, so there is no failed answer to
 * warn about: the auth layer signs the user out, and the check reads "not revoked" for that reason
 * only. A transport failure is still a warning, because there the question really went unanswered.
 */
function api(getToken: () => Promise<string>) {
  const fetchFn = vi.fn();
  const client = new MlsDeliveryApi({
    environment: testServiceEnvironment(),
    historyUrl: 'https://example.test',
    getToken,
    fetchImpl: fetchFn as unknown as typeof fetch,
  });
  return { client, fetchFn };
}

describe('isDeviceRevoked on a dead session', () => {
  it('asks nothing, answers not revoked and warns of nothing', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { client, fetchFn } = api(async () => {
      throw new SessionExpiredError();
    });
    expect(await client.revocationVerdict('u1', 'd1')).toBe('not-asked');
    expect(await client.isDeviceRevoked('u1', 'd1')).toBe(false);
    expect(fetchFn).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledWith(expect.stringContaining('revocation check not asked'));
    expect(warn).not.toHaveBeenCalled();
  });

  it('still warns when the server was simply unreachable', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const unreachable = new MlsDeliveryApi({
      environment: testServiceEnvironment(),
      historyUrl: 'https://example.test',
      getToken: async () => 'token',
      fetchImpl: (async () => {
        throw new TypeError('Failed to fetch');
      }) as unknown as typeof fetch,
    });
    expect(await unreachable.revocationVerdict('u1', 'd1')).toBe('not-revoked');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('revocation check unreachable'));
  });
});
