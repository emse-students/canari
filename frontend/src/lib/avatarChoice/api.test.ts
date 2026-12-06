// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('$lib/utils/Log', () => ({ Log: { d: () => {}, w: () => {}, i: () => {} } }));
vi.mock('$lib/utils/apiFetch', () => ({ apiFetch: vi.fn() }));
vi.mock('$lib/utils/apiUrl', () => ({ coreUrl: () => 'https://core.test' }));
const { reloadOwnAvatarInBrowser } = await import('./api');

afterEach(() => vi.unstubAllGlobals());

describe('reloadOwnAvatarInBrowser', () => {
  it('asks the avatar URL with cache "reload", so a cached 404 cannot hide the new photo', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await reloadOwnAvatarInBrowser('member-1');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain('/api/users/member-1/avatar');
    expect(init.cache).toBe('reload');
  });

  it('never throws: a failed reload leaves the header as it was', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')));
    await expect(reloadOwnAvatarInBrowser('member-1')).resolves.toBeUndefined();
  });

  it('a 404 is an answer, not a failure', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 404 })));
    await expect(reloadOwnAvatarInBrowser('member-1')).resolves.toBeUndefined();
  });
});
