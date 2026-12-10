// @vitest-environment happy-dom
import { purgeMediaCachesOfAccount } from './accountMediaCachePurge';
import { ACCOUNT_KEY } from './accountLocalKeys';

let tauri = false;
vi.mock('$lib/utils/openExternal', () => ({ isTauriRuntime: () => tauri }));
const clearMediaCache = vi.fn(async () => {});
vi.mock('$lib/utils/deviceStorage', () => ({ clearMediaCache: () => clearMediaCache() }));
const dropIdleMediaBlobUrls = vi.fn();
vi.mock('$lib/utils/mediaBlobCache', () => ({
  dropIdleMediaBlobUrls: () => dropIdleMediaBlobUrls(),
}));
const otherAccountOnInstall = vi.fn(async (_u: string, _t: string) => false);
// The storage reader is the REAL one: the fail-closed behaviour is what these tests pin.
vi.mock('$lib/utils/installAccounts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/installAccounts')>()),
  otherAccountOnInstall: (u: string, t: string) => otherAccountOnInstall(u, t),
}));

beforeEach(() => {
  tauri = false;
  localStorage.clear();
  clearMediaCache.mockClear();
  dropIdleMediaBlobUrls.mockClear();
  otherAccountOnInstall.mockClear();
  vi.restoreAllMocks();
});

describe('purgeMediaCachesOfAccount', () => {
  it('empties the caches and the idle blob URLs when the account is alone on a web install', async () => {
    localStorage.setItem(ACCOUNT_KEY.deviceId('alice'), 'd1');
    expect(await purgeMediaCachesOfAccount('alice', '[T]')).toBe(true);
    expect(clearMediaCache).toHaveBeenCalledTimes(1);
    expect(dropIdleMediaBlobUrls).toHaveBeenCalledTimes(1);
  });

  it('keeps the caches when another account recorded a device id here', async () => {
    localStorage.setItem(ACCOUNT_KEY.deviceId('alice'), 'd1');
    localStorage.setItem(ACCOUNT_KEY.deviceId('bob'), 'd2');
    expect(await purgeMediaCachesOfAccount('alice', '[T]')).toBe(false);
    expect(clearMediaCache).not.toHaveBeenCalled();
    expect(dropIdleMediaBlobUrls).not.toHaveBeenCalled();
  });

  it('keeps the caches when a second account signed in WITHOUT a recorded device id', async () => {
    localStorage.setItem(ACCOUNT_KEY.deviceId('alice'), 'd1');
    localStorage.setItem(ACCOUNT_KEY.pinProven('bob'), '1');
    expect(await purgeMediaCachesOfAccount('alice', '[T]')).toBe(false);
    expect(clearMediaCache).not.toHaveBeenCalled();
  });

  it('keeps the caches, and warns, when the store cannot be read (fail closed)', async () => {
    localStorage.setItem(ACCOUNT_KEY.deviceId('alice'), 'd1');
    vi.spyOn(localStorage, 'key').mockImplementation(() => {
      throw new Error('storage unreadable');
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await purgeMediaCachesOfAccount('alice', '[T]')).toBe(false);
    expect(clearMediaCache).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
  });

  it('asks the native side on a native install, and keeps the caches when another account is there', async () => {
    tauri = true;
    otherAccountOnInstall.mockResolvedValueOnce(true);
    expect(await purgeMediaCachesOfAccount('alice', '[T]')).toBe(false);
    expect(clearMediaCache).not.toHaveBeenCalled();
    expect(await purgeMediaCachesOfAccount('alice', '[T]')).toBe(true);
    expect(clearMediaCache).toHaveBeenCalledTimes(1);
  });

  it('lets a failing delete reach the caller so the wipe reports the step', async () => {
    clearMediaCache.mockRejectedValueOnce(new Error('denied'));
    await expect(purgeMediaCachesOfAccount('alice', '[T]')).rejects.toThrow('denied');
  });
});
