// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CIPHER_CACHE_NAME,
  LEDGER_CACHE_NAME,
  cipherCacheKey,
  dropMediaCacheLedgerMemory,
  enforceMediaCacheCap,
  forgetCipher,
  recordCipherWritten,
  recordServerConfirmed,
} from './mediaCacheLedger';
import { writeMediaCacheCap } from './mediaCacheCap';
import { appendLog } from './sessionLog';

vi.mock('./sessionLog', () => ({ appendLog: vi.fn() }));

const MB = 1024 * 1024;
const BASE = 'https://media.test';
const DAY = 24 * 60 * 60 * 1000;
const abs = (key: string) => new URL(key, 'http://localhost/').href;

type Buckets = Map<string, Map<string, Response>>;

/** A Cache Storage with named buckets of Responses, keyed by absolute URL like the real one. */
function installCaches(): Buckets {
  const buckets: Buckets = new Map();
  const bucket = (name: string) => {
    let b = buckets.get(name);
    if (!b) buckets.set(name, (b = new Map()));
    const held = b;
    return {
      keys: async () => [...held.keys()].map((url) => new Request(url)),
      match: async (k: string | Request) =>
        held.get(typeof k === 'string' ? abs(k) : k.url)?.clone(),
      put: async (k: string, r: Response) => {
        held.set(abs(k), r);
      },
      delete: async (k: string) => held.delete(abs(k)),
    };
  };
  vi.stubGlobal('caches', { open: async (name: string) => bucket(name), delete: vi.fn() });
  return buckets;
}

/** A response that DECLARES its weight: a tiny body, so the cases do not allocate megabytes. */
const weighing = (bytes: number) =>
  new Response('x', { headers: { 'content-length': String(bytes) } });

/** Stores a ciphertext of `mb` megabytes the way a download does, ledger record included. */
async function download(buckets: Buckets, mediaId: string, mb: number, at: number) {
  const key = cipherCacheKey(BASE, mediaId);
  const bytes = mb * MB;
  const cipher = buckets.get(CIPHER_CACHE_NAME) ?? new Map<string, Response>();
  buckets.set(CIPHER_CACHE_NAME, cipher);
  cipher.set(abs(key), weighing(bytes));
  await recordCipherWritten(key, bytes, at);
}

describe('the media cache ledger and its cap', () => {
  beforeEach(() => {
    localStorage.clear();
    dropMediaCacheLedgerMemory();
  });

  it('keeps the cache under 250 MB by evicting the least recently used confirmed copies', async () => {
    const buckets = installCaches();
    writeMediaCacheCap(250 * MB);
    const now = Date.now();
    await download(buckets, 'old', 100, now - 5 * DAY);
    await download(buckets, 'middle', 100, now - 3 * DAY);
    await download(buckets, 'new', 100, now - 1 * DAY);
    await enforceMediaCacheCap(now);

    const held = [...buckets.get(CIPHER_CACHE_NAME)!.keys()].map((k) => decodeURIComponent(k));
    expect(held.some((k) => k.endsWith('/old'))).toBe(false);
    expect(held.filter((k) => /\/(middle|new)$/.test(k))).toHaveLength(2);
    // The evicted copy's record left with it.
    expect(buckets.get(LEDGER_CACHE_NAME)!.size).toBe(2);
  });

  /**
   * ONE LINE PER CHANGE OF STATE, NOT PER DOWNLOAD (owner web log `1.8.3`: 110 identical lines, a
   * device whose possibly-sole copies alone outweigh the cap, each download evicted by the next pass).
   */
  it('says the cap state when it changes, never once per eviction', async () => {
    const buckets = installCaches();
    writeMediaCacheCap(250 * MB);
    const legacy = cipherCacheKey(BASE, 'legacy');
    buckets.set(CIPHER_CACHE_NAME, new Map([[abs(legacy), weighing(300 * MB)]]));
    vi.mocked(appendLog).mockClear();
    const now = Date.now();
    for (let i = 0; i < 5; i++) {
      await download(buckets, `fresh-${i}`, 10, now + i);
      await enforceMediaCacheCap(now + i);
    }
    const capLines = () =>
      vi.mocked(appendLog).mock.calls.filter(([line]) => String(line).startsWith('[MEDIA_CAP]'));
    expect(capLines()).toHaveLength(1);
    expect(capLines()[0][0]).toContain('over the cap, 1 kept as possibly sole');

    // The sole copy confirmed and evicted: back under the cap, said once, with the evictions counted.
    await recordServerConfirmed(BASE, ['legacy'], null, now + 10);
    await enforceMediaCacheCap(now + 10);
    expect(capLines()).toHaveLength(2);
    expect(capLines()[1][0]).toMatch(/under the cap - \d+ cached media evicted/);
  });

  it('keeps a copy it never saw the server confirm, and weighs it once', async () => {
    const buckets = installCaches();
    writeMediaCacheCap(250 * MB);
    const key = cipherCacheKey(BASE, 'legacy');
    buckets.set(CIPHER_CACHE_NAME, new Map([[abs(key), weighing(300 * MB)]]));
    await enforceMediaCacheCap(Date.now());
    expect(buckets.get(CIPHER_CACHE_NAME)!.size).toBe(1);
    const record = [...buckets.get(LEDGER_CACHE_NAME)!.values()][0];
    expect(record.headers.get('x-canari-bytes')).toBe(String(300 * MB));
    expect(record.headers.get('x-canari-confirmed')).toBe('0');

    // The server's acknowledged touch confirms it; only then may the cap take it.
    await recordServerConfirmed(BASE, ['legacy'], null, Date.now());
    await enforceMediaCacheCap(Date.now());
    expect(buckets.get(CIPHER_CACHE_NAME)!.size).toBe(0);
  });

  it('holds a copy to the window the server named, and records it beside the confirmation', async () => {
    const buckets = installCaches();
    writeMediaCacheCap(250 * MB);
    const key = cipherCacheKey(BASE, 'short');
    buckets.set(CIPHER_CACHE_NAME, new Map([[abs(key), weighing(300 * MB)]]));
    await enforceMediaCacheCap(Date.now());

    // Confirmed 20 days ago under a 10-day window: inside the 30-day constant, outside the window.
    const DAY = 24 * 60 * 60 * 1000;
    await recordServerConfirmed(BASE, ['short'], { short: 10 * DAY }, Date.now() - 20 * DAY);
    const record = [...buckets.get(LEDGER_CACHE_NAME)!.values()][0];
    expect(record.headers.get('x-canari-window')).toBe(String(10 * DAY));
    await enforceMediaCacheCap(Date.now());
    expect(buckets.get(CIPHER_CACHE_NAME)!.size).toBe(1);

    // A window the server named as "no sweep takes it" makes the same age evictable.
    await recordServerConfirmed(BASE, ['short'], { short: null }, Date.now() - 20 * DAY);
    expect([...buckets.get(LEDGER_CACHE_NAME)!.values()][0].headers.get('x-canari-window')).toBe(
      'none'
    );
    await enforceMediaCacheCap(Date.now());
    expect(buckets.get(CIPHER_CACHE_NAME)!.size).toBe(0);
  });

  it('withdraws the confirmation of an id a server that names windows leaves out: a sole copy, kept', async () => {
    const buckets = installCaches();
    writeMediaCacheCap(250 * MB);
    const key = cipherCacheKey(BASE, 'purged');
    buckets.set(CIPHER_CACHE_NAME, new Map([[abs(key), weighing(300 * MB)]]));
    await enforceMediaCacheCap(Date.now());
    await recordServerConfirmed(BASE, ['purged'], null, Date.now());
    // The server now answers windows, and names none for this object: it holds nothing for it.
    await recordServerConfirmed(BASE, ['purged'], { other: null }, Date.now());
    expect([...buckets.get(LEDGER_CACHE_NAME)!.values()][0].headers.get('x-canari-confirmed')).toBe(
      '0'
    );
    await enforceMediaCacheCap(Date.now());
    expect(buckets.get(CIPHER_CACHE_NAME)!.size).toBe(1);
  });

  it('does nothing when the member chose unlimited', async () => {
    const buckets = installCaches();
    writeMediaCacheCap(null);
    const now = Date.now();
    await download(buckets, 'a', 300, now);
    await download(buckets, 'b', 300, now);
    await enforceMediaCacheCap(now);
    expect(buckets.get(CIPHER_CACHE_NAME)!.size).toBe(2);
  });

  it('forgetting a ciphertext drops its record', async () => {
    const buckets = installCaches();
    writeMediaCacheCap(null);
    await download(buckets, 'a', 1, Date.now());
    expect(buckets.get(LEDGER_CACHE_NAME)!.size).toBe(1);
    await forgetCipher(cipherCacheKey(BASE, 'a'));
    expect(buckets.get(LEDGER_CACHE_NAME)!.size).toBe(0);
  });
});
