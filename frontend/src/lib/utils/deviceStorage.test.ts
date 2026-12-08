// @vitest-environment happy-dom
import { setLocale } from '$lib/paraglide/runtime';
import { formatFileSize } from './fileSize';
import { getDeviceStorageUsage, clearMediaCache, formatStorageBytes } from './deviceStorage';
import { CIPHER_CACHE_NAME, LEDGER_CACHE_NAME } from './mediaCacheLedger';
import { CACHE_NAME as ASSOCIATION_LOGO_CACHE_NAME } from './associationLogoCache';

/** The retired avatar bucket. Present here to assert this panel does NOT count it any more. */
const RETIRED_AVATAR_CACHE_NAME = 'canari-user-avatars-v1';

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => invoke(...args) }));

type TauriWindow = Window & { __TAURI_INTERNALS__?: unknown };

function pretendTauri() {
  (window as TauriWindow).__TAURI_INTERNALS__ = {};
}

/** A minimal fake Cache Storage: each bucket holds a fixed set of byte sizes. */
function installFakeCaches(sizesByBucket: Record<string, number[]>) {
  const cachesByName = new Map<string, ReturnType<typeof makeFakeCache>>();

  function makeFakeCache(sizes: number[]) {
    const entries = sizes.map((size, i) => ({
      request: new Request(`https://example.test/${i}`),
      size,
    }));
    return {
      async keys() {
        return entries.map((e) => e.request);
      },
      async match(request: Request) {
        const entry = entries.find((e) => e.request.url === request.url);
        if (!entry) return undefined;
        return new Response(new Uint8Array(entry.size), {
          headers: { 'content-length': String(entry.size) },
        });
      },
    };
  }

  const fakeCaches = {
    async open(name: string) {
      if (!cachesByName.has(name)) {
        cachesByName.set(name, makeFakeCache(sizesByBucket[name] ?? []));
      }
      return cachesByName.get(name);
    },
    async delete(name: string) {
      return cachesByName.delete(name);
    },
  };

  (globalThis as { caches?: unknown }).caches = fakeCaches;
  return fakeCaches;
}

describe('deviceStorage', () => {
  beforeEach(() => {
    invoke.mockReset();
    delete (window as TauriWindow).__TAURI_INTERNALS__;
    delete (globalThis as { caches?: unknown }).caches;
    Object.defineProperty(navigator, 'storage', {
      configurable: true,
      value: undefined,
    });
  });

  describe('getDeviceStorageUsage', () => {
    it('sums Content-Length across the media and logo buckets, ignoring the retired avatar one', async () => {
      installFakeCaches({
        [CIPHER_CACHE_NAME]: [1000, 2000],
        [ASSOCIATION_LOGO_CACHE_NAME]: [500],
        // Deleted at start-up by `purgeRetiredAvatarCache`, so counting it here would report bytes
        // this panel cannot clear and that are about to disappear on their own.
        [RETIRED_AVATAR_CACHE_NAME]: [777],
      });

      const usage = await getDeviceStorageUsage();

      expect(usage.mediaCacheBytes).toBe(3500);
    });

    it('reads the native breakdown via the Tauri command, keeping mls.bin separate', async () => {
      installFakeCaches({ [CIPHER_CACHE_NAME]: [100] });
      pretendTauri();
      invoke.mockResolvedValue({
        messages_bytes: 40_000,
        encryption_state_bytes: 2_000,
        other_bytes: 500,
      });

      const usage = await getDeviceStorageUsage();

      expect(invoke).toHaveBeenCalledWith('get_local_storage_usage');
      expect(usage.mediaCacheBytes).toBe(100);
      expect(usage.messagesBytes).toBe(40_500);
      expect(usage.encryptionStateBytes).toBe(2_000);
      expect(usage.totalBytes).toBe(100 + 40_500 + 2_000);
    });

    it('falls back to the cache-only total when the native command fails, rather than throwing', async () => {
      installFakeCaches({ [CIPHER_CACHE_NAME]: [100] });
      pretendTauri();
      invoke.mockRejectedValue(new Error('no such command'));

      const usage = await getDeviceStorageUsage();

      expect(usage.mediaCacheBytes).toBe(100);
      expect(usage.encryptionStateBytes).toBeNull();
      expect(usage.totalBytes).toBe(100);
    });

    it('on the web, derives messages from the origin estimate minus the measured cache', async () => {
      installFakeCaches({ [CIPHER_CACHE_NAME]: [1000] });
      Object.defineProperty(navigator, 'storage', {
        configurable: true,
        value: { estimate: async () => ({ usage: 5000 }) },
      });

      const usage = await getDeviceStorageUsage();

      expect(usage.mediaCacheBytes).toBe(1000);
      expect(usage.messagesBytes).toBe(4000);
      expect(usage.encryptionStateBytes).toBeNull();
      expect(usage.totalBytes).toBe(5000);
    });

    it('never reports a negative "everything else" when the two web measurements race', async () => {
      // The cache and the origin estimate are read a moment apart; a cache write in between
      // can make the cache look bigger than the origin total that was captured first.
      installFakeCaches({ [CIPHER_CACHE_NAME]: [9000] });
      Object.defineProperty(navigator, 'storage', {
        configurable: true,
        value: { estimate: async () => ({ usage: 100 }) },
      });

      const usage = await getDeviceStorageUsage();

      expect(usage.messagesBytes).toBe(0);
    });
  });

  describe('clearMediaCache', () => {
    it('deletes exactly the media and logo buckets and the ledger beside them, never anything else', async () => {
      const fakeCaches = installFakeCaches({
        [CIPHER_CACHE_NAME]: [1],
        [ASSOCIATION_LOGO_CACHE_NAME]: [1],
      });
      const deleteSpy = vi.spyOn(fakeCaches, 'delete');

      await clearMediaCache();

      expect(deleteSpy).toHaveBeenCalledWith(CIPHER_CACHE_NAME);
      expect(deleteSpy).toHaveBeenCalledWith(ASSOCIATION_LOGO_CACHE_NAME);
      expect(deleteSpy).toHaveBeenCalledWith(LEDGER_CACHE_NAME);
      expect(deleteSpy).toHaveBeenCalledTimes(3);
    });
  });

  describe('formatStorageBytes', () => {
    afterEach(() => setLocale('fr', { reload: false }));

    it.each([
      [0, '0 o'],
      [512, '512 o'],
      [1536, '1,5 Ko'],
      [5 * 1024 * 1024, '5 Mo'],
      [2 * 1024 * 1024 * 1024, '2 Go'],
    ])('formats %i bytes as %s in French', (bytes, expected) => {
      setLocale('fr', { reload: false });
      expect(formatStorageBytes(bytes)).toBe(expected);
    });

    it('speaks the same unit as every other size in English (MB, never Mo)', () => {
      setLocale('en', { reload: false });
      expect(formatStorageBytes(5 * 1024 * 1024)).toBe('5 MB');
      expect(formatStorageBytes(5 * 1024 * 1024)).toBe(formatFileSize(5 * 1024 * 1024));
    });
  });
});
