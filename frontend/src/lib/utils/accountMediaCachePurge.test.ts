// @vitest-environment happy-dom
import { purgeMediaCachesOfAccount } from './accountMediaCachePurge';

let tauri = false;
vi.mock('$lib/utils/openExternal', () => ({ isTauriRuntime: () => tauri }));
const clearMediaCache = vi.fn(async () => {});
vi.mock('$lib/utils/deviceStorage', () => ({ clearMediaCache: () => clearMediaCache() }));
const otherAccountOnInstall = vi.fn(async (_u: string, _t: string) => false);
let recorded: Array<[string, string]> = [];
vi.mock('$lib/utils/installAccounts', () => ({
  otherAccountOnInstall: (u: string, t: string) => otherAccountOnInstall(u, t),
  recordedDeviceIds: () => recorded,
}));

beforeEach(() => {
  tauri = false;
  recorded = [];
  clearMediaCache.mockClear();
  otherAccountOnInstall.mockClear();
});

describe('purgeMediaCachesOfAccount', () => {
  it('empties the caches when the account is alone on a web install', async () => {
    recorded = [['alice', 'd1']];
    expect(await purgeMediaCachesOfAccount('alice', '[T]')).toBe(true);
    expect(clearMediaCache).toHaveBeenCalledTimes(1);
  });

  it('keeps the caches when another account is recorded on the web install', async () => {
    recorded = [
      ['alice', 'd1'],
      ['bob', 'd2'],
    ];
    expect(await purgeMediaCachesOfAccount('alice', '[T]')).toBe(false);
    expect(clearMediaCache).not.toHaveBeenCalled();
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
